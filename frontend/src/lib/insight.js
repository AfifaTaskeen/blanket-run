import { isClosed } from './runs.js';
import { placementFor } from './redistribute.js';

// The coordinator's supply and demand table, worked out from the same state the rest of the screen uses.
// Nothing here is estimated or stored: every number is a sum over the server's current records.
//   inStock          items on the shelf and free to claim
//   needed           requests still open and not yet claimed (a request lowered below what is on the way counts as 0)
//   onTheRoad        items already claimed for a request (the request's "incoming" figure)
//   withVolunteers   items that volunteers are physically carrying right now
//   surplusToPlace   carried items nobody wants any more: they need a redirect or a return decision now
// `active` is the list of { run, desc } the screens already build with describeRun.
export function supplyRows(data, active, types = ['BLANKET', 'JACKET']) {
  return types.map((type) => {
    const mine = active.filter(({ run }) => run.itemType === type && !isClosed(run));
    return {
      type,
      inStock: data.stock.filter((s) => s.itemType === type).reduce((n, s) => n + s.available, 0),
      needed: data.needs.filter((n) => n.itemType === type).reduce((n, x) => n + Math.max(x.openNeed, 0), 0),
      onTheRoad: data.needs.filter((n) => n.itemType === type).reduce((n, x) => n + x.incoming, 0),
      withVolunteers: mine.reduce((n, { run }) => n + run.carried, 0),
      surplusToPlace: mine.reduce((n, { run, desc }) => {
        const placement = placementFor(run, desc);
        return n + (placement?.mode === 'now' ? placement.qty : 0);
      }, 0),
    };
  });
}
