import { apply } from '../rules/apply.js';
import { checkInvariants } from '../rules/invariants.js';
import { refuse } from '../rules/model.js';
import { pk, reqSk, hashPayload } from './keys.js';
import { stateFromItems, rowFor, itemAt } from './codec.js';
import { dependencyKeys } from './deps.js';

export const MAX_ATTEMPTS = 5; // conflict retries are bounded: after this we tell the caller to try again
const MAX_TRANSACTION_ITEMS = 100; // DynamoDB's limit for one TransactWriteItems call
const MAX_PAGES = 100; // a session is far smaller than this; the cap only stops a broken pager looping forever

// Read the whole session partition with a STRONGLY CONSISTENT query (never a stale replica).
export async function loadSession(db, sessionId) {
  const rows = [];
  let startKey;
  let pages = 0;
  do {
    pages += 1;
    if (pages > MAX_PAGES) throw new Error(`Session query returned more than ${MAX_PAGES} pages; refusing to continue.`);
    const page = await db.query({
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': pk(sessionId) },
      ConsistentRead: true,
      ExclusiveStartKey: startKey,
    });
    rows.push(...(page.Items ?? []));
    startKey = page.LastEvaluatedKey;
  } while (startKey);
  return rows;
}

// Build the one atomic write: changed items (version condition), read-only dependencies (version check),
// and the request record (must not exist yet). All succeed together or none is saved.
export function buildTransaction({ db, sessionId, newState, loadedVersions, touched, dependencies, requestRow, expiresAt }) {
  const items = [];
  const touchedKeys = new Set(Object.keys(touched));

  for (const [sk, newVersion] of Object.entries(touched)) {
    const row = rowFor(sessionId, sk, itemAt(newState, sk), expiresAt);
    if (newVersion === 1) {
      items.push({ Put: { TableName: db.tableName, Item: row, ConditionExpression: 'attribute_not_exists(PK)' } });
    } else {
      items.push({
        Put: {
          TableName: db.tableName,
          Item: row,
          ConditionExpression: '#version = :old', // placeholder name: safe even if "version" were ever reserved
          ExpressionAttributeNames: { '#version': 'version' },
          ExpressionAttributeValues: { ':old': newVersion - 1 },
        },
      });
    }
  }
  for (const sk of dependencies) {
    if (touchedKeys.has(sk)) continue; // already covered by its own write condition
    const loaded = loadedVersions[sk];
    if (loaded === undefined) {
      // We decided on the basis that this item does NOT exist. If it appears before we save, our decision
      // is out of date, so the whole transaction must fail.
      items.push({
        ConditionCheck: {
          TableName: db.tableName,
          Key: { PK: pk(sessionId), SK: sk },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      });
      continue;
    }
    items.push({
      ConditionCheck: {
        TableName: db.tableName,
        Key: { PK: pk(sessionId), SK: sk },
        ConditionExpression: '#version = :v',
        ExpressionAttributeNames: { '#version': 'version' },
        ExpressionAttributeValues: { ':v': loaded },
      },
    });
  }
  // The request record goes in the SAME transaction, so "the change happened" and "we remember it
  // happened" can never disagree.
  items.push({ Put: { TableName: db.tableName, Item: requestRow, ConditionExpression: 'attribute_not_exists(PK)' } });
  return items;
}

// Why was the transaction cancelled? DynamoDB lists one reason per item, in the order we sent them.
function classify(error, itemCount) {
  if (error?.name === 'TransactionCanceledException') {
    const reasons = error.CancellationReasons ?? [];
    if (reasons[itemCount - 1]?.Code === 'ConditionalCheckFailed') return 'duplicate'; // our request record exists
    const codes = reasons.map((r) => r?.Code);
    if (codes.some((c) => c === 'ConditionalCheckFailed' || c === 'TransactionConflict')) return 'conflict';
    if (codes.some((c) => c === 'ThrottlingError' || c === 'ProvisionedThroughputExceeded')) return 'transient';
    return 'fatal'; // e.g. a validation error: a bug, so do not hide it behind retries
  }
  // Network trouble or a server-side hiccup: we do not know whether the write happened. Read again to find out.
  const transient = ['TimeoutError', 'NetworkError', 'ThrottlingException', 'ProvisionedThroughputExceededException', 'InternalServerError', 'ServiceUnavailable', 'TransactionInProgressException'];
  if (transient.includes(error?.name) || error?.$retryable || (error?.$metadata?.httpStatusCode ?? 0) >= 500) return 'transient';
  return 'fatal';
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Run one command, safely.
//   sessionId  which demo session
//   actorId    who is acting, from the API's token (e.g. "volunteer:V1"). Request ids are scoped to this.
//   requestId  the client's idempotency key for this action
//   payload    exactly what the client sent (hashed to detect "same id, different request")
//   command    what the rules run (may add server-derived fields such as `side`, `runId`, `at`)
//   authorize  optional (state) => refusal | null, the API's ownership check
// Returns { ok: true, response, flags, replayed } or { ok: false, status, code, message, [replayed] }.
async function executeInner(meter, { db, sessionId, actorId, requestId, payload, command, sleep = defaultSleep, maxAttempts = MAX_ATTEMPTS, nowSeconds = Math.floor(Date.now() / 1000), authorize = null }) {
  if (!sessionId || !actorId || !requestId) return refuse(400, 'BAD_INPUT', 'sessionId, actorId and requestId are required.');
  const bodyHash = hashPayload({ actorId, payload });
  const requestKey = reqSk(actorId, requestId);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    meter.attempts = attempt;
    let rows;
    try {
      rows = await loadSession(db, sessionId);
    } catch (error) {
      if (classify(error, 0) === 'fatal') throw error;
      if (attempt === maxAttempts) return refuse(503, 'STORE_UNAVAILABLE', 'The database could not be read. Try again.');
      await sleep(backoff(attempt));
      continue;
    }

    const loaded = stateFromItems(rows);
    if (!loaded.state || loaded.expiresAt <= nowSeconds) return refuse(404, 'NOT_FOUND', 'Unknown or expired session.');

    // 1. Have we seen this request id before (from this actor, in this session)?
    const previous = rows.find((r) => r.SK === requestKey);
    if (previous) {
      if (previous.bodyHash !== bodyHash) {
        return refuse(422, 'IDEMPOTENCY_MISMATCH', 'That request id was already used for a different request.');
      }
      return { ...previous.result, replayed: true };
    }

    // 2. Never decide on a state that breaks the rules' own invariants. Reading a session takes several
    // pages and a query is not one snapshot, so a write landing in between can give us a MIXED view (for
    // example the new stock but the old request). That view fails the invariants: read again.
    const problems = checkInvariants(loaded.state);
    if (problems.length > 0) {
      if (attempt === maxAttempts) return refuse(503, 'STATE_INCONSISTENT', 'The session data could not be read consistently. Try again.');
      await sleep(backoff(attempt));
      continue;
    }

    // 2b. Is this caller allowed to do this to THESE items? (The API supplies the check; it looks at who owns
    // the run or request. Ownership never changes, so checking it on this read is safe.) A "not allowed"
    // answer is returned at once and is NOT remembered: it is about the caller, not about the data.
    if (authorize) {
      const denied = authorize(loaded.state);
      if (denied) return denied;
    }

    // 3. Decide, on a private copy.
    const result = apply(loaded.state, command);
    const touched = result.ok ? result.touched : {};
    const outcome = result.ok
      ? { ok: true, response: result.response ?? null, flags: result.flags ?? [] }
      : { ok: false, status: result.status, code: result.code, message: result.message };

    // 4. Save atomically. EVERY decided outcome is saved with its request id: accepted changes, no-ops and
    // refusals alike. Otherwise a late duplicate of an earlier no-op or refusal could run for real after
    // the situation changed. Every item the decision read (including items that did not exist) is checked,
    // so the outcome is only saved if it is still true at the moment of saving.
    const dependencies = dependencyKeys(loaded.state, command);
    const requestRow = {
      PK: pk(sessionId),
      SK: requestKey,
      bodyHash,
      result: outcome,
      expiresAt: loaded.expiresAt,
    };
    const transactItems = buildTransaction({
      db,
      sessionId,
      newState: result.ok ? result.state : loaded.state,
      loadedVersions: loaded.versions,
      touched,
      dependencies,
      requestRow,
      expiresAt: loaded.expiresAt,
    });
    if (transactItems.length > MAX_TRANSACTION_ITEMS) {
      throw new Error(`Transaction would contain ${transactItems.length} items; the limit is ${MAX_TRANSACTION_ITEMS}.`);
    }

    try {
      await db.transactWrite({ TransactItems: transactItems });
      return { ...outcome, replayed: false };
    } catch (error) {
      const why = classify(error, transactItems.length);
      // duplicate, conflict, or an unknown failure (for example a lost response: the write may or may not
      // have happened). In all cases the right move is the same: read again. If our request record is now
      // there, we replay it; if someone else changed an item, the rules decide again on fresh data.
      if (why === 'fatal') throw error;
      if (why === 'conflict' || why === 'duplicate') meter.conflicts += 1; // a real transaction conflict (as opposed to a network hiccup)
      else meter.transient += 1;
      if (attempt === maxAttempts) {
        return refuse(409, 'CONFLICT_RETRY', 'Too many people changed this at once. Please try again.');
      }
      await sleep(backoff(attempt));
    }
  }
  return refuse(409, 'CONFLICT_RETRY', 'Too many people changed this at once. Please try again.');
}

// Short, growing, randomised pauses so competing writers do not retry in lock-step.
function backoff(attempt) {
  return Math.round(10 * 2 ** attempt * (0.5 + Math.random()));
}

// The public entry point. Besides the answer it reports how hard the database made us work, so the API can
// log it: `attempts` (1 = saved first time), `conflicts` (version or duplicate collisions we had to retry)
// and `transient` (network or throttling errors we had to retry). Nothing here is part of the business answer.
export async function executeCommand(args) {
  const meter = { attempts: 0, conflicts: 0, transient: 0 };
  const result = await executeInner(meter, args);
  return { ...result, attempts: meter.attempts, conflicts: meter.conflicts, transient: meter.transient };
}
