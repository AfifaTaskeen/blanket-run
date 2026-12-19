// Where could a volunteer's leftover items go? A pure function over the data GET /state returns.
// It only ADVISES. It reserves nothing and moves nothing. The coordinator approves, and the server's redirect rule
// re-checks everything against live state inside its transaction (a request that changed since is refused there).
//
// The algorithm, in four steps (read top to bottom):
//   1. How many items need a home?        -> placementFor()
//   2. Which requests CAN take them all?  -> the "eligible" test in recommend()   (same rules the server enforces)
//   3. Put the eligible ones in order     -> RANKING (a list: reorder it to change the policy)
//   4. Say WHY, in words                  -> reasons[] on every candidate
// There is deliberately no score and no weights: an order of tie-breakers is easy to explain and easy to test.
import { handoversOf, itemWord } from './runs.js';
import { DEMO_LAYOUT, positionOf, straightLineKm } from './layout.js';

// ---- Step 1: how many items need a home, and can the coordinator act on them yet? ----
// 'now'     the run carries items nobody wants any more and nothing is mid-handover: a redirect can be approved.
// 'preview' a delivery is still to be confirmed first (the shelter wants some, not all). A redirect moves EVERYTHING the
//           run carries, so the sensible order is: confirm the wanted part, then place the rest. We can still show
//           where the rest would go, labelled as a preview with no approve button.
// null      nothing to place.
export function placementFor(run, desc) {
  if (desc?.stage === 'surplus' && run.carried > 0) return { mode: 'now', qty: run.carried };
  if (desc?.stage === 'delivery' && desc.surplus > 0) return { mode: 'preview', qty: desc.surplus };
  return null;
}

// ---- Where was the run last? ----
// The place of the most recent CONFIRMED handover: a delivery happened at that shelter; a pickup or return at the centre.
// Null if nothing has been confirmed yet.
export function lastConfirmedLocation(run, handovers, needs) {
  const last = handoversOf(handovers, run.id).filter((h) => h.status === 'CONFIRMED').at(-1);
  if (!last) return null;
  if (last.type === 'DELIVERY') {
    const need = needs.find((n) => n.id === last.needId);
    return need ? { kind: 'shelter', id: need.shelterId, name: need.shelterName } : null;
  }
  return { kind: 'point', id: run.sourcePointId, name: run.sourcePointName };
}

// ---- Step 3: the ranking policy. The FIRST criterion that tells two candidates apart decides. ----
// compare(a, b) < 0 means "a is better". `unknown last` keeps a request with no known distance below those with one.
const byKnownDistance = (a, b) => {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return a - b;
};
export const RANKING = [
  {
    key: 'distance',
    label: 'Nearest first (straight line from where the last handover was confirmed)',
    compare: (a, b) => byKnownDistance(a.distanceKm, b.distanceKm),
    because: (better, worse) => (worse.distanceKm == null
      ? `${better.shelterName} has a known distance; ${worse.shelterName} has none.`
      : `${better.shelterName} is ${(worse.distanceKm - better.distanceKm).toFixed(1)} km nearer than ${worse.shelterName}.`),
  },
  {
    key: 'fit',
    label: 'Then the closest fit (the request left needing the fewest after this delivery)',
    compare: (a, b) => a.leftover - b.leftover,
    because: (better, worse) => `${better.shelterName} would be left needing ${better.leftover}; ${worse.shelterName} would be left needing ${worse.leftover}.`,
  },
  {
    key: 'id',
    label: 'Then by request id, so the order is always the same',
    compare: (a, b) => (a.needId < b.needId ? -1 : a.needId > b.needId ? 1 : 0),
    because: (better, worse) => `${better.shelterName} and ${worse.shelterName} are equal on everything else, so the request id breaks the tie.`,
  },
];

export const URGENCY_NOTE = 'Urgency is not used: shelters cannot declare it yet, and it is never guessed.';

function rank(candidates) {
  return [...candidates].sort((a, b) => {
    for (const criterion of RANKING) {
      const d = criterion.compare(a, b);
      if (d !== 0) return d;
    }
    return 0;
  });
}

// The first criterion that separates two neighbours in the final order, as a sentence.
function whyAbove(better, worse) {
  for (const criterion of RANKING) {
    if (criterion.compare(better, worse) !== 0) return criterion.because(better, worse);
  }
  return RANKING.at(-1).because(better, worse);
}

// Candidates and exclusions for `qty` items of the run's type.
export function recommend({ run, qty, needs, handovers, layout = DEMO_LAYOUT }) {
  const word = itemWord(run.itemType, qty);
  const origin = lastConfirmedLocation(run, handovers, needs);
  const from = origin ? positionOf(origin.kind, origin.id, layout) : null;

  const eligible = [];
  const excluded = [];
  for (const need of needs) {
    const name = need.shelterName;
    // Step 2: exactly the checks the server's redirect rule makes, so we never recommend what it would refuse.
    if (need.id === run.destination) {
      excluded.push({ needId: need.id, shelterName: name, reason: 'This is where the delivery is heading now.' });
    } else if (need.itemType !== run.itemType) {
      excluded.push({ needId: need.id, shelterName: name, reason: `Asks for ${itemWord(need.itemType)}, not ${itemWord(run.itemType)}.` });
    } else if (need.openNeed < qty) {
      const room = Math.max(need.openNeed, 0);
      excluded.push({ needId: need.id, shelterName: name, reason: room === 0 ? `Needs no more ${itemWord(need.itemType)}.` : `Needs only ${room}, and ${qty} must go together.` });
    } else {
      const distanceKm = from ? straightLineKm(from, positionOf('shelter', need.shelterId, layout)) : null;
      eligible.push({ needId: need.id, shelterId: need.shelterId, shelterName: name, openNeed: need.openNeed, leftover: need.openNeed - qty, distanceKm });
    }
  }

  const ordered = rank(eligible).map((c, i, all) => {
    const reasons = [
      c.leftover === 0
        ? `Needs ${c.openNeed} ${itemWord(run.itemType, c.openNeed)}, so all ${qty} fit and it would complete the request.`
        : `Needs ${c.openNeed} ${itemWord(run.itemType, c.openNeed)}, so all ${qty} fit. It would still need ${c.leftover} afterwards.`,
      c.distanceKm != null
        ? `About ${c.distanceKm} km in a straight line from ${origin.name}, where the last handover was confirmed.`
        : origin
          ? 'No distance: this shelter has no position on the demo layout.'
          : 'No distance: no handover has been confirmed yet.',
    ];
    const next = all[i + 1];
    const prev = all[i - 1];
    reasons.push(
      all.length === 1 ? `The only request that can take all ${qty}.`
        : i === 0 ? `Ranked first. ${whyAbove(c, next)}`
          : `Ranked ${i + 1}. ${whyAbove(prev, c)}`,
    );
    return { ...c, rank: i + 1, reasons };
  });

  return {
    qty,
    word,
    origin,
    candidates: ordered,
    excluded,
    // If nothing fits, the existing return workflow is the answer.
    fallback: { destination: 'COLLECTION', pointName: run.sourcePointName },
    urgencyNote: URGENCY_NOTE,
  };
}

// One sentence for a list row: the top suggestion in a few words (the full explanation lives on the delivery screen).
export function suggestionLine(result) {
  const top = result.candidates[0];
  if (!top) return `No shelter can take all ${result.qty}. A return to ${result.fallback.pointName} is the option.`;
  const away = top.distanceKm != null ? `, about ${top.distanceKm} km away` : '';
  return `${top.shelterName} can take all ${result.qty}${away}.`;
}
