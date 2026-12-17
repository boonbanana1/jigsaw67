import { getDatabase } from '@netlify/database';
import { drizzle } from 'drizzle-orm/netlify-db';

const connect = () => drizzle({ client: getDatabase() });
let db: ReturnType<typeof connect> | undefined;

export const getDb = () => db ??= connect();
