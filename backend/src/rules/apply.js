import { refuse } from './model.js';
import { intake } from './intake.js';
import { claim, release } from './claim.js';
import { report } from './handover.js';
import { changeNeed, acknowledge } from './need.js';
import { redirect } from './redirect.js';
import { close } from './close.js';
import { checkInvariants } from './invariants.js';

const RULES = {
  INTAKE: intake,
  CLAIM: claim,
  RELEASE: release,
  REPORT: report,
  CHANGE_NEED: changeNeed,
  ACK: acknowledge,
  REDIRECT: redirect,
  CLOSE: close,
};

// The single entry point: apply(state, command) -> { ok: true, state, touched, [response], [flags] }
// or { ok: false, status, code, message }.
// It never changes `state`. After every accepted command it re-checks all invariants; a violation means a bug
// in the rules, so it throws and nothing gets saved.
export function apply(state, command) {
  const rule = RULES[command?.type];
  if (!rule) return refuse(400, 'BAD_INPUT', `Unknown command type "${command?.type}".`);

  const result = rule(state, command);
  if (!result.ok) return result;

  const problems = checkInvariants(result.state);
  if (problems.length > 0) {
    throw new Error(`Invariant violated after ${command.type}: ${problems.join('; ')}`);
  }
  return result;
}

// The same dispatch WITHOUT the invariant check. Only for tests that run a rule on a deliberately partial
// state (the store tests use it to prove its dependency lists are complete). Never used to save anything.
export function applyUnchecked(state, command) {
  const rule = RULES[command?.type];
  if (!rule) return refuse(400, 'BAD_INPUT', `Unknown command type "${command?.type}".`);
  return rule(state, command);
}
