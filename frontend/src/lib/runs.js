// What a run MEANS to the people around it. Pure functions over the data GET /state returns.
// The server is the authority on every rule; this file only turns its numbers into plain words:
// "where is this run, who is it waiting for, and what should happen next".

const LABEL = { BLANKET: 'blanket', JACKET: 'jacket' };
export const itemWord = (type, qty = 2) => `${LABEL[type] ?? 'item'}${qty === 1 ? '' : 's'}`;

// Which collection centres hold this item right now, as plain words: "North Hub", "North Hub and South Hub",
// "A, B and C". Stock rows come from the server (/state), so the names are the ones the coordinator sees.
export function centresWith(stock, itemType) {
  const names = (stock ?? []).filter((s) => s.itemType === itemType && s.available > 0).map((s) => s.pointName ?? s.pointId);
  if (names.length === 0) return 'no collection centre';
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// Who counts which side of a handover. This mirrors the API (docs/API.md); the server derives it from the token.
const SIDE = {
  PICKUP: { coordinator: 'giver', volunteer: 'receiver' },
  DELIVERY: { volunteer: 'giver', shelter: 'receiver' },
  RETURN: { volunteer: 'giver', coordinator: 'receiver' },
};
export const sideOf = (role, type) => SIDE[type]?.[role] ?? null;
export const KIND = { PICKUP: 'pickup', DELIVERY: 'delivery', RETURN: 'return' };

export const isClosed = (run) => run.state === 'CLOSED' || run.state === 'CANCELLED';
export const handoversOf = (handovers, runId) => handovers.filter((h) => h.runId === runId).sort((a, b) => a.no - b.no);

// Which handover would the next count belong to? Null when nothing is left to hand over.
export function handoverPlan(run, handovers) {
  if (isClosed(run)) return null;
  if (run.openHandoverNo != null) {
    const h = handovers.find((x) => x.runId === run.id && x.no === run.openHandoverNo);
    if (h) return { no: h.no, type: h.type, needId: h.needId ?? null, open: true, handover: h };
  }
  if (run.reserved > 0) return { no: run.nextHandoverNo, type: 'PICKUP', needId: null, open: false, handover: null };
  if (run.carried > 0) {
    return run.destination === 'COLLECTION'
      ? { no: run.nextHandoverNo, type: 'RETURN', needId: null, open: false, handover: null }
      : { no: run.nextHandoverNo, type: 'DELIVERY', needId: run.destination, open: false, handover: null };
  }
  return null;
}

// What the destination shelter still wants from THIS run, given its current request and everything else on the way.
// need.incoming counts what every run heading there still holds (reserved + carried), so we take this run's share out.
// Returns null when the run is not heading to a shelter. `surplus` is carried stock the shelter no longer wants.
export function deliveryPlanFor(run, needs) {
  if (run.destination === 'COLLECTION') return null;
  const need = needs.find((n) => n.id === run.destination);
  if (!need) return null;
  const others = Math.max(need.incoming - run.reserved - run.carried, 0);
  const wants = Math.max(need.requested - need.delivered - others, 0);
  const deliver = Math.min(run.carried, wants);
  return { need, wants, deliver, surplus: run.carried - deliver };
}

export function destinationName(run, needs) {
  if (run.destination === 'COLLECTION') return `${run.sourcePointName} (return)`;
  return needs.find((n) => n.id === run.destination)?.shelterName ?? run.destination;
}

// The party named by a side of a handover.
function party(role, run, needs, handover) {
  if (role === 'coordinator') return `the coordinator at ${run.sourcePointName}`;
  if (role === 'volunteer') return run.volunteerName;
  const need = needs.find((n) => n.id === (handover?.needId ?? run.destination));
  return need?.shelterName ?? 'the shelter';
}
const GIVER_ROLE = { PICKUP: 'coordinator', DELIVERY: 'volunteer', RETURN: 'volunteer' };
const RECEIVER_ROLE = { PICKUP: 'volunteer', DELIVERY: 'shelter', RETURN: 'coordinator' };

// ---- Two independent counts, in words ----
// Who is on a side of a handover, by name. `side` is 'giver' or 'receiver'.
export function partyName(side, h, run, needs) {
  const role = side === 'giver' ? GIVER_ROLE[h.type] : RECEIVER_ROLE[h.type];
  return role === 'coordinator' ? `The coordinator (${run.sourcePointName})` : party(role, run, needs, h);
}
const HANDOVER_NAME = { PICKUP: 'pickup', DELIVERY: 'delivery', RETURN: 'return' };
const LEDGER_BUCKET = { PICKUP: 'reserved', DELIVERY: 'carried', RETURN: 'carried' };
const isCount = (report) => Boolean(report) && Number.isInteger(report.qty); // a hidden report has qty null

// Both numbers, but ONLY when both sides have reported. Until then this returns null, so a lone count can never be
// shown here even if a caller passed one in (the server hides it as well).
// A dispute is either "the two counts differ" or "both agree but the run does not hold that many".
export function disputeSummary(h, run, needs, viewerRole) {
  if (!h || h.status !== 'DISPUTED' || !isCount(h.giverReport) || !isCount(h.receiverReport)) return null;
  const word = itemWord(run.itemType, 2);
  const mySide = sideOf(viewerRole, h.type);
  const rows = ['giver', 'receiver'].map((side) => {
    const report = side === 'giver' ? h.giverReport : h.receiverReport;
    return { side, who: partyName(side, h, run, needs), qty: report.qty, you: mySide === side, did: side === 'giver' ? 'handed over' : 'received' };
  });
  const diff = Math.abs(rows[0].qty - rows[1].qty);
  const held = run[LEDGER_BUCKET[h.type]];
  const exceeds = diff === 0; // equal counts can only be disputed because the ledger holds fewer
  return {
    kind: HANDOVER_NAME[h.type], rows, diff, word, exceeds, held,
    why: exceeds
      ? `Both sides counted ${rows[0].qty}, but the ledger shows only ${held} ${word} for this ${HANDOVER_NAME[h.type]}.`
      : `The counts are ${diff} ${diff === 1 ? itemWord(run.itemType, 1) : word} apart.`,
    nothingMoved: `No stock has moved. It moves only when both sides report the same number.`,
    canRecount: Boolean(mySide),
    recountBy: rows.map((r) => r.who),
  };
}

// The plain-language line for a handover in the timeline. Never shows a number that is not yet public.
function handoverEvent(h, run, needs) {
  const label = { PICKUP: 'Pickup', DELIVERY: 'Delivery', RETURN: 'Return' }[h.type];
  const to = h.type === 'DELIVERY' ? ` to ${needs.find((n) => n.id === h.needId)?.shelterName ?? 'shelter'}` : '';
  const name = (side) => partyName(side, h, run, needs);
  if (h.status === 'CONFIRMED') {
    const replaced = (h.history ?? []).map((x) => `${name(x.side)} ${x.qty}`);
    return {
      key: h.id, state: 'done', title: `${label}${to} confirmed: ${h.confirmedQty}`,
      detail: replaced.length ? `Both counts matched after a recount. Replaced: ${replaced.join(', ')}.` : 'Both counts matched.',
    };
  }
  if (h.status === 'DISPUTED') {
    const d = disputeSummary(h, run, needs, null);
    return {
      key: h.id, state: 'block', title: `${label}${to}: counts differ`,
      detail: d ? `${d.rows[0].who} counted ${d.rows[0].qty}, ${d.rows[1].who} counted ${d.rows[1].qty}. ${d.exceeds ? d.why + ' ' : ''}Nothing has moved; waiting for a recount.` : 'Nothing has moved; waiting for a recount.',
    };
  }
  const done = h.giverReport ? 'giver' : 'receiver';
  const other = done === 'giver' ? 'receiver' : 'giver';
  return { key: h.id, state: 'wait', title: `${label}${to}: waiting for the second count`, detail: `${name(done)} has counted. Waiting for ${name(other).replace(/^The /, 'the ')}.` };
}

export function blockersFor(run) {
  const word = itemWord(run.itemType);
  const out = [];
  if (run.carried > 0) out.push(`${run.carried} ${word} still with ${run.volunteerName}.`);
  if (run.reserved > 0) out.push(`${run.reserved} ${word} still reserved at ${run.sourcePointName}, not yet picked up.`);
  if (run.openHandoverNo != null) out.push(`Handover ${run.openHandoverNo} is still open.`);
  return out;
}

// tone: go (can move on), wait (waiting for someone), exception (a changed plan or surplus someone must act on),
// block (a dispute), done.
// owner: the role whose turn it is. This is what the screens use to say "your move" or "waiting for ...".
export function describeRun(run, { needs, handovers }) {
  const word = itemWord(run.itemType);
  if (isClosed(run)) return { stage: 'closed', tone: 'done', owner: null, headline: 'Closed', detail: 'Every item is accounted for.', blockers: [] };

  const blockers = blockersFor(run);
  const plan = handoverPlan(run, handovers);

  if (run.ackedVersion < run.instructionVersion) {
    return {
      stage: 'unacknowledged',
      tone: 'exception',
      owner: 'volunteer',
      headline: `Plan changed: waiting for ${run.volunteerName} to confirm`,
      detail: `Instructions are now version ${run.instructionVersion}; ${run.volunteerName} last confirmed version ${run.ackedVersion}. New instruction: ${describeRun({ ...run, ackedVersion: run.instructionVersion }, { needs, handovers }).headline}.`,
      blockers,
    };
  }

  if (plan?.open) {
    const h = plan.handover;
    if (h.status === 'DISPUTED') {
      return {
        stage: 'disputed',
        tone: 'block',
        owner: 'both',
        headline: h.giverReport?.qty != null && h.giverReport.qty === h.receiverReport?.qty ? `The ${KIND[h.type]} count does not fit the ledger` : `The two ${KIND[h.type]} counts differ`,
        detail: 'Nothing moves until both sides report the same number. Either side can recount and report again.',
        blockers,
      };
    }
    const missing = h.giverReport ? 'receiver' : 'giver';
    const role = missing === 'giver' ? GIVER_ROLE[h.type] : RECEIVER_ROLE[h.type];
    const who = party(role, run, needs, h);
    return {
      stage: 'handover',
      tone: 'wait',
      owner: role,
      headline: `Waiting for ${who} to count the ${KIND[h.type]}`,
      detail: `The ${missing === 'giver' ? 'receiver' : 'giver'} has already reported. Stock moves only when both counts match.`,
      blockers,
    };
  }

  if (run.reserved > 0) {
    return { stage: 'pickup', tone: 'go', owner: 'volunteer', headline: `Collect ${run.reserved} ${word} from ${run.sourcePointName}`, detail: `For ${destinationName(run, needs)}.`, blockers };
  }
  if (run.carried > 0) {
    const toCollection = run.destination === 'COLLECTION';
    const dp = deliveryPlanFor(run, needs);
    if (dp && dp.surplus > 0) {
      const shelter = dp.need.shelterName;
      if (dp.deliver === 0) {
        return {
          stage: 'surplus', tone: 'exception', owner: 'coordinator', surplus: dp.surplus, shelter,
          headline: `${dp.surplus} ${word} need a new destination`,
          detail: `${shelter} no longer needs them. A coordinator can redirect them to another shelter or order a return; ${run.volunteerName} keeps them until then.`,
          blockers,
        };
      }
      return {
        stage: 'delivery', tone: 'exception', owner: 'volunteer', surplus: dp.surplus, deliver: dp.deliver, shelter,
        headline: `Deliver ${dp.deliver} ${word} to ${shelter}`,
        detail: `${run.volunteerName} carries ${run.carried}, but ${shelter} now needs only ${dp.wants}. The other ${dp.surplus} stay with ${run.volunteerName} until a coordinator decides where they go.`,
        blockers,
      };
    }
    return {
      stage: toCollection ? 'return' : 'delivery',
      tone: 'go',
      owner: 'volunteer',
      headline: toCollection ? `Bring ${run.carried} ${word} back to ${run.sourcePointName}` : `Deliver ${run.carried} ${word} to ${destinationName(run, needs)}`,
      detail: toCollection ? 'A coordinator ordered a return.' : 'Count what you hand over; the shelter counts what it receives.',
      blockers,
    };
  }
  return { stage: 'ready', tone: 'go', owner: 'coordinator', headline: 'Everything is accounted for', detail: 'The coordinator can close this delivery.', blockers };
}

// The same instruction, written TO the volunteer, when the shelter wants less than they carry.
// Every number comes from the live description (carried, the shelter's current request, other runs heading there),
// so it stays right after a partial delivery or another change. Returns null when there is no surplus to explain.
export function volunteerWords(desc, run) {
  if (!(desc?.surplus > 0)) return null;
  const left = desc.surplus;
  const word = itemWord(run.itemType, left);
  const until = 'until the coordinator issues a redirect or return instruction';
  if (desc.stage === 'surplus') {
    // Nothing is wanted any more: there is no delivery to make, only holding.
    return { headline: `Keep ${left} ${word} with you`, detail: `${desc.shelter} no longer needs them. Keep them with you ${until}.` };
  }
  return { headline: desc.headline, detail: `Keep the remaining ${left} ${word} with you ${until}.` };
}

// Why a claim was refused, in words a volunteer can act on. `before` is the request as the volunteer saw it when they
// pressed Claim; `after` is the request as the server describes it now (null if it cannot be found).
// The server's rule is unchanged; this only explains it. The cause is read from what changed, never guessed:
//   - the shelter's own number went down            -> "lowered its request"
//   - otherwise less is open than the volunteer saw  -> another volunteer claimed it
export function explainClaimRefusal(error, before, after) {
  const shelter = before.shelterName;
  const word = itemWord(before.itemType);
  const nothing = 'Nothing was reserved for you.';
  if (error?.code === 'NEED_TOO_LOW') {
    const left = Math.max(after?.openNeed ?? 0, 0);
    const canClaim = left > 0 ? ` ${shelter} still needs ${left}, so you can claim up to ${left}.` : ` ${shelter} needs no more ${word} right now.`;
    if (after && after.requested < before.requested) {
      return { title: 'The request changed.', body: `${shelter} lowered its request to ${after.requested} ${word} while you were claiming. ${nothing}${canClaim}` };
    }
    const whole = left === 0 ? 'all of' : 'part of';
    return { title: 'Someone else got there first.', body: `Another volunteer has already claimed ${whole} the ${word} ${shelter} needed. ${nothing}${canClaim}` };
  }
  const reason = String(error?.message ?? 'The claim could not be made.').replace(/\s+$/, '');
  return { title: 'Your claim was not made.', body: `${reason}${/[.!?]$/.test(reason) ? '' : '.'} ${nothing}` };
}

// A delivery needs the coordinator's eye when it is stuck or finished.
export const needsAttention = (desc, role) => desc.tone === 'block' || desc.tone === 'exception' || desc.stage === 'ready' || desc.owner === role || desc.owner === 'both';

// The story of a run as a short timeline, from handovers (the only things that actually moved stock).
export function timelineOf(run, handovers, needs) {
  const events = [
    { key: 'claimed', title: `Claimed ${run.claimed} ${itemWord(run.itemType, run.claimed)}`, detail: `${run.volunteerName} · ${run.sourcePointName}`, state: 'done' },
  ];
  for (const h of handoversOf(handovers, run.id)) {
    events.push(handoverEvent(h, run, needs));
  }
  if (run.instructionVersion > 1) {
    events.push({ key: 'plan', title: `Plan changed (version ${run.instructionVersion})`, detail: run.ackedVersion >= run.instructionVersion ? `${run.volunteerName} confirmed.` : `${run.volunteerName} has not confirmed yet.`, state: run.ackedVersion >= run.instructionVersion ? 'done' : 'exception' });
  }
  if (isClosed(run)) events.push({ key: 'closed', title: 'Closed', detail: 'Every item accounted for.', state: 'done' });
  return events;
}

// What the segmented bar shows. Order matters: finished first, trouble last.
export const SEGMENTS = [
  ['delivered', 'Delivered', 'go'],
  ['returned', 'Returned', 'steel'],
  ['released', 'Released to stock', 'light'],
  ['reserved', 'Waiting at the centre', 'outline'],
  ['carried', 'With the volunteer', 'transit'],
];
