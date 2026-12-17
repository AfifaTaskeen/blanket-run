import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';

// The store talks to DynamoDB only through these three functions, so tests can swap in an in-memory fake
// that understands the same request shapes. Nothing here decides anything; it just forwards.
// Every call passes the table name in, so one adapter works for any table.
export function createDynamo(tableName, client = new DynamoDBClient({})) {
  const doc = DynamoDBDocumentClient.from(client, { marshallOptions: { removeUndefinedValues: true } });
  return {
    tableName,
    get: (params) => doc.send(new GetCommand({ TableName: tableName, ...params })),
    query: (params) => doc.send(new QueryCommand({ TableName: tableName, ...params })),
    transactWrite: (params) => doc.send(new TransactWriteCommand(params)),
  };
}
