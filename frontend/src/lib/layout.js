// An ILLUSTRATIVE map for the demo. The backend stores no locations (only an "area" name), so these positions are
// INVENTED, keyed by the fictional demo ids in backend/src/store/seed.js. They are not GPS and not real places.
// One unit is one kilometre on this imaginary map. Distances computed from it are straight lines, never road routes.
// An id that is not listed here simply has no position, and everything downstream copes with that (no distance shown).
export const LAYOUT_NOTE = 'Demo layout: positions are invented. Distances are straight lines on that map, not roads and not GPS.';

export const DEMO_LAYOUT = Object.freeze({
  points: Object.freeze({ P1: { x: 3, y: 9 }, P2: { x: 4, y: 1 } }),
  shelters: Object.freeze({ S1: { x: 7, y: 8 }, S2: { x: 9, y: 3 } }),
});

// kind is 'point' (a collection centre) or 'shelter'.
export function positionOf(kind, id, layout = DEMO_LAYOUT) {
  return (kind === 'point' ? layout.points : layout.shelters)[id] ?? null;
}

// Straight-line distance in km, rounded to 0.1. Rounded HERE so the number a person reads is the number that was ranked.
export function straightLineKm(a, b) {
  if (!a || !b) return null;
  return Math.round(Math.hypot(a.x - b.x, a.y - b.y) * 10) / 10;
}
