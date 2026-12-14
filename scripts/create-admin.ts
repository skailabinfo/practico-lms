import { randomUUID } from 'node:crypto';
import { db, transaction } from '../src/server/db.ts';
import { passwordHash, setCredential } from '../src/server/auth.ts';
import { readEmail } from '../src/server/validation.ts';

try {
  const bootstrap = process.argv[2] === '--bootstrap-staging';
  if (bootstrap && process.env.STAGING_MAILPIT !== 'true') throw new Error('Staging mode required');
  const email = readEmail(process.env.ADMIN_EMAIL ?? '');
  const password = bootstrap ? process.env.STAGING_ADMIN_HASH : await passwordHash(process.env.ADMIN_PASSWORD ?? '');
  if (!password || (bootstrap && !/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(password))) throw new Error('Invalid password hash');
  const name = process.env.ADMIN_NAME?.trim() || 'Администратор';
  const created = await transaction(async connection => {
    if (bootstrap) {
      await connection.query("SELECT pg_advisory_xact_lock(hashtextextended('practico-stage-admin',0))");
      if ((await connection.query('SELECT 1 FROM "user" WHERE role=\'admin\' LIMIT 1')).rowCount) return false;
    }
    const id = randomUUID();
    const result = await connection.query(
      `INSERT INTO "user" (id,name,email,role,"emailVerified",activated_at)
       VALUES ($1,$2,$3,'admin',true,now()) ON CONFLICT (email) DO NOTHING RETURNING id`,
      [id, name, email],
    );
    if (!result.rowCount) throw new Error('Аккаунт с таким email уже существует.');
    await setCredential(connection, id, password);
    return true;
  });
  if (created) console.log('Администратор создан');
} finally {
  await db.end();
}
