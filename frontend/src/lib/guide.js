// The guided demo, as data.
//
// A step is: who does what (real API calls, built from the server's own state), which workspaces to read afterwards,
// and a list of CHECKS computed from what the server then says. Nothing here fakes a result:
//   - a request is built from a fresh GET /state of the person who makes it, and goes through the same outbox,
//     idempotency keys and retries as the rest of the app (see guideRunner.js);
//   - a step counts as done only when every check passes against the server's answer. If one fails, the guide stops
//     and shows which one, with the number the server actually gave.
// The story is the seeded demo world (backend/src/store/seed.js): Shelter A first asks for 20 blankets and later lowers
// that to 8, and Shelter B has room for the 12 left over.
import * as cmd from './commands.js';
import { placementFor, recommend } from './redistribute.js';
import { describeRun, disputeSummary, handoverPlan, itemWord, volunteerWords } from './runs.js';

export const WS = { COORD: 'coordinator', S1: 'shelter/S1', S2: 'shelter/S2', V1: 'volunteer/V1', V2: 'volunteer/V2' };
export const WS_LIST = Object.values(WS);

// The numbers of the story. They are the script, so they live in one place.
export const STORY = { ask: 20, lowered: 8, ashaFirstCount: 10, agreedCount: 8, need: 'N1', point: 'P1' };
STORY.left = STORY.ask - STORY.lowered;

export class GuideError extends Error {
  constructor(message, { retryable = true } = {}) {
    super(message);
    this.name = 'GuideError';
    this.retryable = retryable;
  }
}

// ---- Small readers over a role's GET /state ----
export const runOf = (state) => state?.runs?.[0] ?? null; // the story has exactly one run
export const needOf = (state, id) => state?.needs?.find((n) => n.id === id) ?? null;
export const handoverOf = (state, type, needId) => state?.handovers?.find((h) => h.type === type && (needId == null || h.needId === needId)) ?? null;
const pointLine = (state, pointId) => state?.stock?.find((s) => s.pointId === pointId && s.itemType === 'BLANKET') ?? null;

export function blanketTotals(state) {
  const lines = (state?.stock ?? []).filter((s) => s.itemType === 'BLANKET');
  const sum = (field) => lines.reduce((total, s) => total + (s[field] ?? 0), 0);
  return { received: sum('received'), available: sum('available'), reserved: sum('reserved'), carried: sum('carried'), delivered: sum('delivered') };
}
const accounted = (t) => t.available + t.reserved + t.carried + t.delivered;

const check = (ok, text, got = '') => ({ ok: Boolean(ok), text, got });
const clock = (iso) => (iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '?');
const noRun = [check(false, 'There is a delivery to look at', 'The server returned no delivery.')];
const hidden = (report) => Boolean(report) && report.qty == null;
const seen = (report) => (report && report.qty != null ? report.qty : null);
const stockLine = (t) => `${t.available} on the shelf, ${t.reserved} reserved, ${t.carried} with volunteers, ${t.delivered} delivered (${t.received} received)`;

// ---- Actions: what one person does in a step ----
// build(ctx) returns { request, label, kind?, ref?, meta? }. ctx.read(ws) gives that workspace's FRESH state.
const act = (actor, build, extra = {}) => ({ actor, build, ...extra });

const claimN1 = (qty) => async () => ({ request: cmd.claim({ needId: STORY.need, sourcePointId: STORY.point, qty }), label: `Claim ${qty} blankets for Shelter A` });

// A handover count, made from the counter's OWN view (so the plan version they report against is their own).
// `actor` and `needId` may be functions of the context, for a step whose people depend on an earlier outcome.
const count = (actor, qty, { type, needId, expect } = {}) =>
  act(
    actor,
    async (ctx) => {
      const ws = resolve(actor, ctx);
      const state = await ctx.read(ws);
      const run = runOf(state);
      const plan = run && handoverPlan(run, state.handovers);
      if (!plan) throw new GuideError('There is nothing to count for this delivery right now.');
      const wanted = resolve(needId, ctx);
      if ((type && plan.type !== type) || (wanted && plan.needId !== wanted)) {
        throw new GuideError(`Expected a ${type ?? 'handover'}${wanted ? ` for ${wanted}` : ''}, but the server's next handover is a ${plan.type}${plan.needId ? ` for ${plan.needId}` : ''}.`, { retryable: false });
      }
      return { request: cmd.reportCount(run, plan, qty), label: cmd.reportLabel(plan, qty, run.itemType), kind: 'report', ref: { runId: run.id, no: plan.no } };
    },
    expect ? { expect } : {},
  );

const closeRun = (expect) =>
  act(
    WS.COORD,
    async (ctx) => {
      const run = runOf(await ctx.read(WS.COORD));
      if (!run) throw new GuideError('There is no delivery to close.');
      return { request: cmd.close(run), label: 'Close the delivery' };
    },
    expect ? { expect } : {},
  );

const destinationOf = (memo) => memo.destination ?? null;
const shelterWsOf = (memo) => (memo.destinationShelterId ? `shelter/${memo.destinationShelterId}` : WS.S2);

// ---- The story ----
// `show` says which workspaces to put on screen after the step, and which parts of each (board, stock, run).
export const STEPS = [
  {
    id: 'setup',
    title: 'A private demo is ready',
    button: 'Start',
    who: [],
    story: 'This is a fresh, fictional ledger on the live server: two centres, two shelters, two volunteers. Shelter A has asked for 20 blankets.',
    lesson: null,
    actions: [],
    reads: [WS.COORD, WS.V2],
    show: [{ ws: WS.COORD, parts: ['board', 'stock'] }],
    remember: (w) => ({ ravisSeen: needOf(w[WS.V2], STORY.need), startTotal: blanketTotals(w[WS.COORD]).received }),
    verify(w) {
      const coord = w[WS.COORD];
      const totals = blanketTotals(coord);
      const n1 = needOf(coord, STORY.need);
      return [
        check(totals.received > 0 && accounted(totals) === totals.received, 'Blankets are in stock, and every one is accounted for', stockLine(totals)),
        check(coord?.runs?.length === 0, 'No delivery exists yet', `${coord?.runs?.length ?? '?'} deliveries`),
        check(n1?.requested === STORY.ask && n1.openNeed === STORY.ask, `Shelter A asks for ${STORY.ask} blankets, all still open`, n1 ? `requested ${n1.requested}, open ${n1.openNeed}` : 'request not found'),
        check(needOf(w[WS.V2], STORY.need)?.openNeed === STORY.ask, 'Ravi sees the same open request', `Ravi sees ${needOf(w[WS.V2], STORY.need)?.openNeed ?? '?'} open`),
      ];
    },
  },
  {
    id: 'claim',
    title: 'Asha claims 20 blankets',
    button: 'Asha claims 20 blankets',
    who: ['Asha'],
    story: 'Asha takes the whole request. The ledger reserves 20 blankets at North Hub for her. Nothing has been picked up yet.',
    lesson: 'A claim reserves stock. It does not move it.',
    actions: [act(WS.V1, claimN1(STORY.ask))],
    reads: [WS.V1, WS.COORD],
    show: [{ ws: WS.V1, parts: ['run'] }, { ws: WS.COORD, parts: ['board', 'stock'] }],
    verify(w) {
      const run = runOf(w[WS.COORD]);
      const p1 = pointLine(w[WS.COORD], STORY.point);
      const n1 = needOf(w[WS.COORD], STORY.need);
      return [
        check(w[WS.COORD]?.runs?.length === 1, 'Exactly one delivery exists', `${w[WS.COORD]?.runs?.length ?? '?'} deliveries`),
        check(run && run.claimed === STORY.ask && run.reserved === STORY.ask && run.volunteerName === 'Asha', `Asha holds a claim of ${STORY.ask}, all reserved`, run ? `claimed ${run.claimed}, reserved ${run.reserved}` : 'no delivery'),
        check(n1?.openNeed === 0 && n1.incoming === STORY.ask, "Shelter A's request is fully covered", n1 ? `open ${n1.openNeed}, on the way ${n1.incoming}` : 'request not found'),
        check(p1 && p1.reserved === STORY.ask && p1.carried === 0, 'At North Hub the blankets are reserved, not gone', p1 ? `reserved ${p1.reserved}, with volunteers ${p1.carried}` : 'no stock line'),
      ];
    },
  },
  {
    id: 'refused',
    title: 'Ravi tries to claim the same blankets',
    button: 'Ravi tries the same request',
    who: ['Ravi'],
    story: 'Ravi opened the request before Asha claimed it, so he still sees 20 open. He presses Claim. The ledger checks again at the moment he presses.',
    lesson: 'Two volunteers can never hold the same blankets. The loser gets a reason, and nothing is reserved for them.',
    actions: [act(WS.V2, claimN1(STORY.ask), { expect: { refusal: 'NEED_TOO_LOW' } })],
    reads: [WS.V2, WS.COORD],
    show: [{ ws: WS.V2, parts: ['refusal'] }, { ws: WS.COORD, parts: ['stock'] }],
    verify(w, memo, outcomes) {
      const out = outcomes[0];
      const run = runOf(w[WS.COORD]);
      return [
        check(out?.status === 'refused' && out.code === 'NEED_TOO_LOW', "The server refused Ravi's claim", out ? `${out.httpStatus ?? ''} ${out.code ?? out.status}`.trim() : 'no answer recorded'),
        check(w[WS.COORD]?.runs?.length === 1, 'No second delivery was created', `${w[WS.COORD]?.runs?.length ?? '?'} deliveries`),
        check(run?.reserved === STORY.ask, "Asha's reservation is untouched", `reserved ${run?.reserved ?? '?'}`),
        check(needOf(w[WS.V2], STORY.need)?.openNeed === 0, 'Ravi now sees nothing open for Shelter A', `open ${needOf(w[WS.V2], STORY.need)?.openNeed ?? '?'}`),
      ];
    },
  },
  {
    id: 'pickup1',
    title: 'The coordinator counts the pickup',
    button: 'The coordinator counts 20 out',
    who: ['Coordinator'],
    story: 'At North Hub the coordinator counts the blankets going out: 20. Asha has not counted yet.',
    lesson: 'Each side counts alone. Asha can see that a count exists, never the number, until she has counted too.',
    actions: [count(WS.COORD, STORY.ask, { type: 'PICKUP' })],
    reads: [WS.COORD, WS.V1],
    show: [{ ws: WS.COORD, parts: ['run'] }, { ws: WS.V1, parts: ['run'] }],
    verify(w) {
      const mine = handoverOf(w[WS.COORD], 'PICKUP');
      const theirs = handoverOf(w[WS.V1], 'PICKUP');
      const p1 = pointLine(w[WS.COORD], STORY.point);
      return [
        check(mine?.status === 'WAITING' && seen(mine.giverReport) === STORY.ask, 'The coordinator sees their own count', mine ? `${mine.status}, own count ${seen(mine.giverReport) ?? 'hidden'}` : 'no pickup yet'),
        check(theirs && hidden(theirs.giverReport) && theirs.receiverReport == null, "Asha's screen knows a count exists but not what it is", theirs ? `shown to Asha: ${hidden(theirs.giverReport) ? 'hidden' : String(seen(theirs.giverReport))}` : 'no pickup yet'),
        check(p1 && p1.reserved === STORY.ask && p1.carried === 0, 'No stock has moved', p1 ? `reserved ${p1.reserved}, with volunteers ${p1.carried}` : 'no stock line'),
      ];
    },
  },
  {
    id: 'pickup2',
    title: 'Asha counts what she collects',
    button: 'Asha counts 20 in',
    who: ['Asha'],
    story: 'Asha counts the blankets going into her bag: 20. Both counts now match.',
    lesson: 'Stock moves only when two independent counts agree. This is the only way it ever moves.',
    actions: [count(WS.V1, STORY.ask, { type: 'PICKUP' })],
    reads: [WS.V1, WS.COORD],
    show: [{ ws: WS.V1, parts: ['run'] }, { ws: WS.COORD, parts: ['stock'] }],
    verify(w) {
      const h = handoverOf(w[WS.COORD], 'PICKUP');
      const run = runOf(w[WS.COORD]);
      const p1 = pointLine(w[WS.COORD], STORY.point);
      return [
        check(h?.status === 'CONFIRMED' && h.confirmedQty === STORY.ask, 'The pickup is confirmed at 20', h ? `${h.status}, confirmed ${h.confirmedQty ?? 'none'}` : 'no pickup'),
        check(run && run.reserved === 0 && run.carried === STORY.ask, 'Asha now carries 20', run ? `reserved ${run.reserved}, carried ${run.carried}` : 'no delivery'),
        check(p1 && p1.reserved === 0 && p1.carried === STORY.ask, 'North Hub shows them as out with a volunteer', p1 ? `reserved ${p1.reserved}, with volunteers ${p1.carried}, on the shelf ${p1.available}` : 'no stock line'),
        check(run?.balance?.balanced, 'The delivery balances', run?.balance?.text ?? ''),
      ];
    },
  },
  {
    id: 'lower',
    title: 'Shelter A lowers its request to 8',
    button: 'Shelter A lowers its request to 8',
    who: ['Shelter A'],
    story: 'While Asha is on the road, Shelter A tells the ledger it now needs only 8. The plan changed under her.',
    lesson: 'A change of plan moves no stock. It versions the instructions, and Asha must confirm them.',
    actions: [
      act(WS.S1, async (ctx) => {
        const need = needOf(await ctx.read(WS.S1), STORY.need);
        if (!need) throw new GuideError("Shelter A's request could not be found.");
        return { request: cmd.changeNeed(need, STORY.lowered), label: `Change a request to ${STORY.lowered}` };
      }),
    ],
    reads: [WS.S1, WS.V1],
    show: [{ ws: WS.S1, parts: ['board'] }, { ws: WS.V1, parts: ['run'] }],
    verify(w) {
      const run = runOf(w[WS.V1]);
      return [
        check(needOf(w[WS.S1], STORY.need)?.requested === STORY.lowered, `Shelter A now asks for ${STORY.lowered}`, `requested ${needOf(w[WS.S1], STORY.need)?.requested ?? '?'}`),
        check(run && run.instructionVersion > run.ackedVersion, "Asha's instructions are a new version she has not confirmed", run ? `instructions v${run.instructionVersion}, she confirmed v${run.ackedVersion}` : 'no delivery'),
        check(run?.carried === STORY.ask, 'She still carries all 20: no stock moved', `carried ${run?.carried ?? '?'}`),
      ];
    },
  },
  {
    id: 'ack',
    title: 'Asha confirms the new plan',
    button: 'Asha taps "Got it"',
    who: ['Asha'],
    story: 'Asha reads the new instructions and confirms. Her screen says what to deliver and what to keep.',
    lesson: 'Until she confirms, her counts would be marked as made on an old plan.',
    actions: [
      act(WS.V1, async (ctx) => {
        const run = runOf(await ctx.read(WS.V1));
        if (!run) throw new GuideError('There is no delivery to confirm.');
        return { request: cmd.acknowledge(run), label: 'Confirm the new plan' };
      }),
    ],
    reads: [WS.V1],
    show: [{ ws: WS.V1, parts: ['run'] }],
    verify(w) {
      const st = w[WS.V1];
      const run = runOf(st);
      const desc = run && describeRun(run, { needs: st.needs, handovers: st.handovers });
      const words = desc && volunteerWords(desc, run);
      return [
        check(run && run.ackedVersion === run.instructionVersion, 'Asha has confirmed the current instructions', run ? `v${run.ackedVersion} of v${run.instructionVersion}` : 'no delivery'),
        check(desc?.stage === 'delivery' && desc.deliver === STORY.lowered, `She is told to deliver ${STORY.lowered}`, words?.headline ?? desc?.headline ?? ''),
        check(desc?.surplus === STORY.left, `…and to keep the other ${STORY.left} until a coordinator decides`, words?.detail ?? ''),
      ];
    },
  },
  {
    id: 'offline',
    title: 'Asha loses signal and counts anyway',
    button: 'Asha loses signal, then counts 10',
    who: ['Asha'],
    simulated: true,
    story: 'Simulated: the guide stops Asha\'s phone from sending, as if she had no signal. She counts 10 at the shelter door. Her count is saved on the device.',
    lesson: 'A count made offline is not lost and not yet true. The server has not heard it.',
    actions: [{ sim: 'offline' }, count(WS.V1, STORY.ashaFirstCount, { type: 'DELIVERY', needId: STORY.need, expect: 'queued' })],
    reads: [WS.V1],
    show: [{ ws: WS.V1, parts: ['run', 'sync'] }],
    verify(w, memo, outcomes, env) {
      const entry = env.entry(outcomes[1]?.entryId);
      return [
        check(outcomes[1]?.status === 'queued', 'The count was saved on the device, not sent', outcomes[1]?.status ?? 'no outcome'),
        check(entry?.state === 'queued' && entry.body?.qty === STORY.ashaFirstCount, 'It waits in the outbox with its count and the time she counted', entry ? `${entry.body?.qty} counted at ${clock(entry.body?.reportedAt)}` : 'no outbox entry'),
        check(entry?.body?.seenVersion != null, 'It remembers the instruction version she counted against', entry ? `plan v${entry.body?.seenVersion}` : ''),
        check(handoverOf(w[WS.V1], 'DELIVERY') == null, 'The server has heard nothing: no delivery handover exists', `${(w[WS.V1]?.handovers ?? []).filter((h) => h.type === 'DELIVERY').length} delivery handovers`),
      ];
    },
  },
  {
    id: 'online',
    title: 'Signal returns and the count is sent',
    button: 'Signal returns',
    who: ['Asha'],
    simulated: true,
    story: 'The connection comes back. Asha\'s phone sends the saved count by itself, exactly once, with the same request it saved.',
    lesson: 'The count carries the time she made it, and sending it twice could not count it twice.',
    actions: [{ sim: 'online' }],
    reads: [WS.V1, WS.S1],
    show: [{ ws: WS.V1, parts: ['run', 'sync'] }, { ws: WS.S1, parts: ['run'] }],
    verify(w, memo, outcomes, env) {
      const entry = env.entry(outcomes[0]?.entryId);
      const mine = handoverOf(w[WS.V1], 'DELIVERY', STORY.need);
      const theirs = handoverOf(w[WS.S1], 'DELIVERY', STORY.need);
      const delivered = (w[WS.V1]?.handovers ?? []).filter((h) => h.type === 'DELIVERY');
      return [
        check(!entry || entry.state === 'synced', 'The outbox says the count was sent and recorded', entry ? entry.state : 'entry already cleared'),
        check(mine?.status === 'WAITING' && seen(mine.giverReport) === STORY.ashaFirstCount, 'The server recorded Asha\'s 10, and she can see it', mine ? `${mine.status}, her count ${seen(mine.giverReport) ?? 'hidden'}` : 'no delivery handover'),
        check(theirs && hidden(theirs.giverReport), "Shelter A can see that a count exists, not what it is", theirs ? `shown to Shelter A: ${hidden(theirs.giverReport) ? 'hidden' : String(seen(theirs.giverReport))}` : 'no delivery handover'),
        check(delivered.length === 1, 'It was recorded once', `${delivered.length} delivery handover${delivered.length === 1 ? '' : 's'}`),
      ];
    },
  },
  {
    id: 'shelterCount',
    title: 'Shelter A counts 8 and the counts disagree',
    button: 'Shelter A counts 8',
    who: ['Shelter A'],
    story: 'Shelter A counts what it actually received: 8. Asha said 10. Now both numbers are on the table.',
    lesson: 'A difference is a dispute, not a rounding error. Nothing moves while it stands.',
    actions: [count(WS.S1, STORY.lowered, { type: 'DELIVERY', needId: STORY.need })],
    reads: [WS.V1, WS.S1, WS.COORD],
    show: [{ ws: WS.V1, parts: ['run'] }, { ws: WS.S1, parts: ['run'] }, { ws: WS.COORD, parts: ['stock'] }],
    verify(w, memo) {
      const hv = handoverOf(w[WS.COORD], 'DELIVERY', STORY.need);
      const run = runOf(w[WS.COORD]);
      const totals = blanketTotals(w[WS.COORD]);
      const bothSee = (ws) => {
        const h = handoverOf(w[ws], 'DELIVERY', STORY.need);
        return seen(h?.giverReport) === STORY.ashaFirstCount && seen(h?.receiverReport) === STORY.lowered;
      };
      return [
        check(hv?.status === 'DISPUTED', 'The delivery is disputed', hv?.status ?? 'no handover'),
        check(bothSee(WS.V1) && bothSee(WS.S1), 'Both sides now see both counts: 10 and 8', `Asha sees ${seen(handoverOf(w[WS.V1], 'DELIVERY', STORY.need)?.giverReport)} and ${seen(handoverOf(w[WS.V1], 'DELIVERY', STORY.need)?.receiverReport)}`),
        check(run?.carried === STORY.ask && run.delivered === 0 && needOf(w[WS.COORD], STORY.need)?.delivered === 0, 'Inventory is unchanged: Asha still carries 20, Shelter A has 0', run ? `carried ${run.carried}, delivered ${run.delivered}` : 'no delivery'),
        check(totals.received === memo.startTotal && accounted(totals) === totals.received, 'Every blanket is still accounted for', stockLine(totals)),
      ];
    },
  },
  {
    id: 'recount',
    title: 'Asha recounts: 8',
    button: 'Asha recounts and reports 8',
    who: ['Asha'],
    story: 'Asha counts again and finds 8. She corrects her report. The old 10 is kept in the record.',
    lesson: 'A correction replaces a count but never erases it. When the two agree, the handover confirms.',
    actions: [count(WS.V1, STORY.agreedCount, { type: 'DELIVERY', needId: STORY.need })],
    reads: [WS.V1, WS.S1, WS.COORD],
    show: [{ ws: WS.V1, parts: ['run'] }, { ws: WS.S1, parts: ['run'] }],
    verify(w) {
      const h = handoverOf(w[WS.COORD], 'DELIVERY', STORY.need);
      const run = runOf(w[WS.COORD]);
      const p1 = pointLine(w[WS.COORD], STORY.point);
      return [
        check(h?.status === 'CONFIRMED' && h.confirmedQty === STORY.agreedCount, `The delivery is confirmed at ${STORY.agreedCount}`, h ? `${h.status}, confirmed ${h.confirmedQty ?? 'none'}` : 'no handover'),
        check((h?.history ?? []).some((x) => x.qty === STORY.ashaFirstCount), 'The replaced count of 10 is still in the history', `${(h?.history ?? []).length} earlier count(s) kept`),
        check(run?.delivered === STORY.lowered && run.carried === STORY.left, `Shelter A has 8 and Asha still holds ${STORY.left}`, run ? `delivered ${run.delivered}, carried ${run.carried}` : 'no delivery'),
        check(needOf(w[WS.COORD], STORY.need)?.delivered === STORY.lowered, "Shelter A's request shows 8 delivered", `delivered ${needOf(w[WS.COORD], STORY.need)?.delivered ?? '?'}`),
        check(p1 && p1.delivered === STORY.lowered && p1.carried === STORY.left, 'North Hub books 8 as delivered and 12 as still out', p1 ? `delivered ${p1.delivered}, with volunteers ${p1.carried}` : 'no stock line'),
      ];
    },
  },
  {
    id: 'closeRefused',
    title: 'The ledger refuses to close',
    button: 'The coordinator tries to close it',
    who: ['Coordinator'],
    story: 'The coordinator sees 8 delivered and tries to close the delivery. 12 blankets are still in Asha\'s bag.',
    lesson: 'A delivery cannot close while any item is unaccounted for. This is the point of the whole system.',
    actions: [closeRun({ refusal: 'NOT_ACCOUNTED' })],
    reads: [WS.COORD],
    show: [{ ws: WS.COORD, parts: ['refusal', 'run'] }],
    verify(w, memo, outcomes) {
      const out = outcomes[0];
      const run = runOf(w[WS.COORD]);
      return [
        check(out?.status === 'refused' && out.code === 'NOT_ACCOUNTED', 'The server refused to close', out ? `${out.httpStatus ?? ''} ${out.code ?? out.status}`.trim() : 'no answer recorded'),
        check(new RegExp(String(STORY.left)).test(out?.message ?? ''), `It says why: ${STORY.left} blankets are still with Asha`, out?.message ?? ''),
        check(run && run.state !== 'CLOSED' && run.carried === STORY.left, 'The delivery is still open', run ? `${run.state}, carried ${run.carried}` : 'no delivery'),
      ];
    },
  },
  {
    id: 'advice',
    title: 'The ledger suggests where the 12 should go',
    button: 'Show where the 12 could go',
    who: ['Coordinator'],
    story: 'Nobody wants the 12 at Shelter A any more. The coordinator asks the ledger for advice. It reads the live requests and ranks the shelters that could take all 12.',
    lesson: 'This is advice, not a reservation. The coordinator approves, and the server checks again.',
    actions: [],
    reads: [WS.COORD],
    show: [{ ws: WS.COORD, parts: ['advice'] }],
    verify(w) {
      const st = w[WS.COORD];
      const run = runOf(st);
      if (!run) return noRun;
      const desc = describeRun(run, { needs: st.needs, handovers: st.handovers });
      const placement = placementFor(run, desc);
      const result = placement && recommend({ run, qty: placement.qty, needs: st.needs, handovers: st.handovers });
      const top = result?.candidates?.[0];
      return [
        check(placement?.mode === 'now' && placement.qty === STORY.left, `${STORY.left} blankets need a new home`, placement ? `${placement.qty} (${placement.mode})` : 'nothing to place'),
        check(Boolean(top), 'At least one shelter can take all of them', top ? `top suggestion: ${top.shelterName}, needs ${top.openNeed}${top.distanceKm != null ? `, ${top.distanceKm} km` : ''}` : 'no shelter has room: the demo would have to use the return route instead'),
      ];
    },
  },
  {
    id: 'redirect',
    title: 'The coordinator approves the redirect',
    button: 'The coordinator approves the top suggestion',
    who: ['Coordinator'],
    story: 'The coordinator approves the top suggestion. The server re-checks the shelter\'s need and the delivery inside one transaction, then updates the instructions.',
    lesson: 'Redirecting moves no stock either. It only changes where Asha is heading. Asha must confirm it.',
    actions: [
      act(WS.COORD, async (ctx) => {
        const st = await ctx.read(WS.COORD);
        const run = runOf(st);
        if (!run) throw new GuideError('There is no delivery to redirect.');
        const desc = describeRun(run, { needs: st.needs, handovers: st.handovers });
        const placement = placementFor(run, desc);
        const top = placement && recommend({ run, qty: placement.qty, needs: st.needs, handovers: st.handovers }).candidates[0];
        if (!top) throw new GuideError('No shelter can take all of them right now, so there is nothing to approve. The return route is not part of this story.', { retryable: false });
        return { request: cmd.redirect(run, top.needId), label: `Redirect ${run.carried} blankets to ${top.shelterName}`, meta: { destination: top.needId, shelterId: top.shelterId, shelterName: top.shelterName } };
      }),
    ],
    reads: [WS.COORD, WS.V1],
    show: [{ ws: WS.COORD, parts: ['run'] }, { ws: WS.V1, parts: ['run'] }],
    remember: (w, outcomes) => ({ destination: outcomes[0]?.meta?.destination ?? null, destinationShelterId: outcomes[0]?.meta?.shelterId ?? null, destinationName: outcomes[0]?.meta?.shelterName ?? null }),
    verify(w, memo, outcomes) {
      const run = runOf(w[WS.COORD]);
      const asha = runOf(w[WS.V1]);
      const totals = blanketTotals(w[WS.COORD]);
      const dest = outcomes[0]?.meta?.destination;
      return [
        check(dest && run?.destination === dest, `The delivery now heads to ${outcomes[0]?.meta?.shelterName ?? 'the new shelter'}`, run ? `destination ${run.destination}` : 'no delivery'),
        check(asha && asha.instructionVersion > asha.ackedVersion, 'Asha has a new instruction to confirm', asha ? `instructions v${asha.instructionVersion}, she confirmed v${asha.ackedVersion}` : ''),
        check(run?.carried === STORY.left && run.delivered === STORY.lowered, 'No stock moved: Asha still carries 12', run ? `carried ${run.carried}, delivered ${run.delivered}` : ''),
        check(totals.received === memo.startTotal && accounted(totals) === totals.received, 'Every blanket is still accounted for', stockLine(totals)),
      ];
    },
  },
  {
    id: 'final',
    title: 'The remaining 12 are delivered and counted',
    button: 'Asha confirms and both sides count 12',
    who: ['Asha', 'The shelter'],
    story: 'Asha confirms the new plan, delivers the 12, and counts them. The shelter counts what it receives. The two numbers match.',
    lesson: 'The same two-count rule applies to the second delivery.',
    actions: [
      act(WS.V1, async (ctx) => {
        const run = runOf(await ctx.read(WS.V1));
        if (!run) throw new GuideError('There is no delivery to confirm.');
        return { request: cmd.acknowledge(run), label: 'Confirm the new plan' };
      }),
      count(WS.V1, STORY.left, { type: 'DELIVERY', needId: (ctx) => destinationOf(ctx.memo) }),
      // The receiving shelter is whichever one the redirect chose.
      count((ctx) => shelterWsOf(ctx.memo), STORY.left, { type: 'DELIVERY', needId: (ctx) => destinationOf(ctx.memo) }),
    ],
    reads: (memo) => [WS.V1, shelterWsOf(memo), WS.COORD],
    show: (memo) => [{ ws: WS.V1, parts: ['run'] }, { ws: shelterWsOf(memo), parts: ['run'] }],
    verify(w, memo) {
      const dest = destinationOf(memo);
      const h = handoverOf(w[WS.COORD], 'DELIVERY', dest);
      const run = runOf(w[WS.COORD]);
      const first = needOf(w[WS.COORD], STORY.need);
      const second = needOf(w[WS.COORD], dest);
      const desc = run && describeRun(run, { needs: w[WS.COORD].needs, handovers: w[WS.COORD].handovers });
      return [
        check(h?.status === 'CONFIRMED' && h.confirmedQty === STORY.left, `The second delivery is confirmed at ${STORY.left}`, h ? `${h.status}, confirmed ${h.confirmedQty ?? 'none'}` : 'no handover'),
        check(run?.delivered === STORY.ask && run.carried === 0, 'Asha has nothing left: 20 delivered in total', run ? `delivered ${run.delivered}, carried ${run.carried}` : 'no delivery'),
        check(first?.delivered === STORY.lowered && second?.delivered === STORY.left, `Shelter A got ${STORY.lowered} and ${memo.destinationName ?? 'the new shelter'} got ${STORY.left}`, `${first?.delivered ?? '?'} and ${second?.delivered ?? '?'}`),
        check(desc?.stage === 'ready', 'The ledger now says everything is accounted for', desc?.headline ?? ''),
      ];
    },
  },
  {
    id: 'close',
    title: 'The delivery closes and balances',
    button: 'The coordinator closes the delivery',
    who: ['Coordinator'],
    story: 'This time the ledger agrees. The delivery closes, and the reconciliation shows where every one of the 20 blankets went.',
    lesson: 'Claimed 20 = delivered 20. Nothing written off, nothing guessed.',
    actions: [closeRun()],
    reads: [WS.COORD],
    show: [{ ws: WS.COORD, parts: ['run', 'final'] }],
    verify(w, memo) {
      const st = w[WS.COORD];
      const run = runOf(st);
      const b = run?.balance;
      const totals = blanketTotals(st);
      return [
        check(run?.state === 'CLOSED', 'The delivery is closed', run?.state ?? 'no delivery'),
        check(b && b.claimed === STORY.ask && b.delivered === STORY.ask && b.returned === 0 && b.released === 0 && b.reserved === 0 && b.carried === 0 && b.balanced, 'Claimed 20 = delivered 20, nothing left over', b?.text ?? ''),
        check(totals.received === memo.startTotal && accounted(totals) === totals.received && totals.delivered === STORY.ask, `Stock is conserved: ${memo.startTotal} blankets before and after`, stockLine(totals)),
      ];
    },
  },
];

// ---- Ending: the reconciliation the visitor sees ----
export function reconciliation(state, memo = {}) {
  const run = runOf(state);
  if (!run) return null;
  const totals = blanketTotals(state);
  const byShelter = (state.needs ?? []).filter((n) => n.itemType === 'BLANKET' && n.delivered > 0).map((n) => ({ shelter: n.shelterName, qty: n.delivered }));
  return { claimed: run.claimed, byShelter, delivered: run.delivered, totals, startTotal: memo.startTotal ?? null, closed: run.state === 'CLOSED' };
}

// Dispute figures for a role's run view, reused from the app (so the guide shows exactly what the app shows).
export function disputeFor(state) {
  const run = runOf(state);
  if (!run) return null;
  const plan = handoverPlan(run, state.handovers);
  return disputeSummary(plan?.handover, run, state.needs, state.you?.role);
}

export const describeFor = (state) => {
  const run = runOf(state);
  return run ? describeRun(run, { needs: state.needs, handovers: state.handovers }) : null;
};

export const blanketWord = itemWord('BLANKET');

// ---- Progress, kept for this tab only ----
const PROGRESS_KEY = 'blanket-run.guide.progress.v1';
export const GUIDE_KEYS = { session: 'blanket-run.guide.session.v1', progress: PROGRESS_KEY, outbox: 'blanket-run.guide.outbox.v1' };

export const freshProgress = (sessionId) => ({ v: 1, sessionId, done: 0, partial: null, outcomes: {}, memo: {} });

export function loadProgress(storage, sessionId) {
  try {
    const p = JSON.parse(storage.getItem(PROGRESS_KEY));
    if (p && p.v === 1 && p.sessionId === sessionId && Number.isInteger(p.done) && p.done >= 0 && p.done <= STEPS.length) return p;
  } catch {
    /* fall through to a fresh start */
  }
  return freshProgress(sessionId);
}

export function saveProgress(storage, progress) {
  try {
    storage.setItem(PROGRESS_KEY, JSON.stringify(progress));
  } catch {
    /* progress just will not survive a reload */
  }
}

export const clearGuide = (storage) => {
  for (const key of Object.values(GUIDE_KEYS)) storage.removeItem(key);
};

// A step may give a value directly or as a function (of the memo, or of the action context).
export function resolve(value, arg) {
  return typeof value === 'function' ? value(arg) : value;
}
