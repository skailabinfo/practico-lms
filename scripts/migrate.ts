import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db } from '../src/server/db.ts';

try {
  await migrate(drizzle(db), { migrationsFolder: 'migrations' });
  console.log('PostgreSQL migrations applied');
} finally {
  await db.end();
}
