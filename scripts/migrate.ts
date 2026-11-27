import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db } from '../src/server/db.ts';

const connection = await db.connect();
try {
  // Two replicas may start during a rolling deployment. Only one may apply DDL at a time.
  await connection.query("SELECT pg_advisory_lock(hashtextextended('practico-schema-migrations',0))");
  await migrate(drizzle(connection), { migrationsFolder: 'migrations' });
  console.log('PostgreSQL migrations applied');
} finally {
  connection.release(true);
  await db.end();
}
