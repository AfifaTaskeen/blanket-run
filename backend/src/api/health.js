import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';

// The AWS SDK v3 is already included in the Lambda Node runtime, so it is not in package.json.
// Created outside the handler so warm invocations reuse the connection.
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

// GET /health: READS one fixed record (PK=HEALTH, SK=PING). Never writes.
export const handler = async () => {
  try {
    const { Item } = await db.send(
      new GetCommand({ TableName: process.env.TABLE_NAME, Key: { PK: 'HEALTH', SK: 'PING' } })
    );
    if (!Item) {
      return json(200, { ok: true, database: 'reachable', seeded: false, message: 'Table reachable but the health record has not been created yet.' });
    }
    return json(200, { ok: true, database: 'reachable', seeded: true, message: Item.message });
  } catch (err) {
    console.error('health check failed', err.name); // log the error name only
    return json(503, { ok: false, message: 'Database not reachable.' });
  }
};
