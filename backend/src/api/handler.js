import { createDynamo } from '../store/dynamo.js';
import { createApp } from './app.js';

// Lambda entry point. Created once per container, so warm calls reuse the connection.
const app = createApp({
  db: createDynamo(process.env.TABLE_NAME),
  dailySessionCap: Number(process.env.SESSION_DAILY_CAP) || undefined,
});

export const handler = (event) => app.handle(event);
