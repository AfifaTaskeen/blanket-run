// An in-memory stand-in for DynamoDB, used ONLY by tests. It is not AWS: it is strict about the few things
// we rely on (consistent reads, the 100-item limit, unique keys, all-or-nothing transactions, and exactly
// the condition expressions the store uses; any other expression throws so a typo cannot pass silently).
// It also lets a test misbehave on purpose: run code "between" the store's read and write (a concurrent
// writer), lose a response after the write committed, or fail before it.
export function createFakeDynamo(tableName = 'fake-table') {
  const table = new Map(); // "PK|SK" -> item
  const id = (pk, sk) => `${pk}|${sk}`;
  const clone = (v) => structuredClone(v);

  const fake = {
    tableName,
    table,
    calls: { get: 0, query: 0, transactWrite: 0 },
    pageSize: Infinity, // set small to test paging
    beforeTransact: null, // async (params) => void, runs before the transaction is evaluated
    loseResponses: 0, // the next N transactions COMMIT but then throw a network error
    failBefore: [], // errors thrown before the next transactions commit anything
    afterPage: null, // async ({ startKey }) => void, runs AFTER a page of a query was read (to make a torn read)
    stuckPaging: false, // always claim there is another page (a broken pager)

    async get({ Key, ConsistentRead }) {
      fake.calls.get += 1;
      if (ConsistentRead !== true) throw namedError('ValidationException', 'test fake: reads must be ConsistentRead');
      const item = table.get(id(Key.PK, Key.SK));
      return { Item: item ? clone(item) : undefined };
    },

    async query({ KeyConditionExpression, ExpressionAttributeValues, ConsistentRead, ExclusiveStartKey }) {
      fake.calls.query += 1;
      if (ConsistentRead !== true) throw namedError('ValidationException', 'test fake: reads must be ConsistentRead');
      if (KeyConditionExpression !== 'PK = :pk') throw namedError('ValidationException', `test fake: unsupported ${KeyConditionExpression}`);
      const all = [...table.values()].filter((i) => i.PK === ExpressionAttributeValues[':pk']).sort((a, b) => a.SK.localeCompare(b.SK));
      const start = ExclusiveStartKey ? all.findIndex((i) => i.SK === ExclusiveStartKey.SK) + 1 : 0;
      const page = all.slice(start, start + fake.pageSize);
      const more = start + page.length < all.length;
      const response = { Items: page.map(clone), LastEvaluatedKey: more || fake.stuckPaging ? { PK: page.at(-1)?.PK ?? ExpressionAttributeValues[':pk'], SK: page.at(-1)?.SK ?? '' } : undefined };
      if (fake.afterPage) await fake.afterPage({ startKey: ExclusiveStartKey });
      return response;
    },

    async transactWrite({ TransactItems }) {
      fake.calls.transactWrite += 1;
      if (fake.beforeTransact) await fake.beforeTransact({ TransactItems });
      if (fake.failBefore.length > 0) throw fake.failBefore.shift();
      if (TransactItems.length > 100) throw namedError('ValidationException', 'Member must have length less than or equal to 100');

      const keys = TransactItems.map((t) => {
        const part = t.Put ?? t.ConditionCheck ?? t.Update;
        if (!part) throw namedError('ValidationException', 'test fake: unsupported transact item');
        const key = t.Put ? { PK: t.Put.Item.PK, SK: t.Put.Item.SK } : part.Key;
        return { part, key };
      });
      const seen = new Set();
      for (const { key } of keys) {
        if (seen.has(id(key.PK, key.SK))) throw namedError('ValidationException', 'Transaction request cannot include multiple operations on one item');
        seen.add(id(key.PK, key.SK));
      }

      // Evaluate EVERY condition first; if any fails nothing is written.
      const reasons = keys.map(({ part, key }) => {
        const current = table.get(id(key.PK, key.SK));
        return { Code: conditionHolds(part, current) ? 'None' : 'ConditionalCheckFailed' };
      });
      if (reasons.some((r) => r.Code !== 'None')) {
        const error = namedError('TransactionCanceledException', 'Transaction cancelled');
        error.CancellationReasons = reasons;
        throw error;
      }
      for (const t of TransactItems) {
        if (t.Put) table.set(id(t.Put.Item.PK, t.Put.Item.SK), clone(t.Put.Item));
        if (t.Update) applyUpdate(table, t.Update, id);
      }

      if (fake.loseResponses > 0) {
        fake.loseResponses -= 1;
        throw namedError('NetworkError', 'connection reset after the write was committed');
      }
      return {};
    },

    // Test helpers
    rowsOf(pk) {
      return [...table.values()].filter((i) => i.PK === pk).map(clone);
    },
    put(item) {
      table.set(id(item.PK, item.SK), clone(item));
    },
  };
  return fake;
}

function conditionHolds(part, current) {
  const expr = part.ConditionExpression;
  const values = part.ExpressionAttributeValues ?? {};
  const names = part.ExpressionAttributeNames ?? {};
  if (expr === 'attribute_not_exists(PK)') return current === undefined;
  if (expr === 'attribute_not_exists(#n) OR #n < :max') {
    if (names['#n'] !== 'n') throw namedError('ValidationException', 'test fake: #n must map to n');
    return current === undefined || current.n === undefined || current.n < values[':max'];
  }
  if ((expr === '#version = :old' || expr === '#version = :v') && names['#version'] !== 'version') throw namedError('ValidationException', 'test fake: #version must map to version');
  if (expr === '#version = :old') return current !== undefined && current.version === values[':old'];
  if (expr === '#version = :v') return current !== undefined && current.version === values[':v'];
  throw namedError('ValidationException', `test fake: unsupported condition "${expr}"`);
}

function namedError(name, message) {
  const error = new Error(message);
  error.name = name;
  return error;
}

// Only the one update shape the session counter uses: SET #e = :exp ADD #n :one
function applyUpdate(table, update, id) {
  if (update.UpdateExpression !== 'SET #e = :exp ADD #n :one') {
    throw namedError('ValidationException', `test fake: unsupported update "${update.UpdateExpression}"`);
  }
  const key = id(update.Key.PK, update.Key.SK);
  const item = table.get(key) ?? { PK: update.Key.PK, SK: update.Key.SK };
  item.n = (item.n ?? 0) + update.ExpressionAttributeValues[':one'];
  item.expiresAt = update.ExpressionAttributeValues[':exp'];
  table.set(key, item);
}
