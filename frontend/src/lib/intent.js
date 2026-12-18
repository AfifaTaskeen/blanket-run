// Keeps ONE Idempotency-Key per intention, so retrying is safe and new intentions are never mistaken for retries.
//
//   - Same request again after a "busy / offline / no answer" failure  -> SAME key (the server replays, never repeats).
//   - Same request again after the server answered (success or refusal) -> NEW key (it is a new attempt).
//   - A different request                                                -> NEW key (the server would answer 422 otherwise).
export function createIntentKeeper(makeKey) {
  let held = null; // { signature, key }
  return {
    keyFor(request) {
      const signature = JSON.stringify([request.method, request.path, request.body ?? null]);
      if (!held || held.signature !== signature) held = { signature, key: makeKey() };
      return held.key;
    },
    // Call when the attempt ends. `unknown` = we did not get a definite answer (busy, offline, timeout).
    settle({ unknown }) {
      if (!unknown) held = null;
    },
  };
}
