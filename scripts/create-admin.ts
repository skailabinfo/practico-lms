import { randomUUID } from 'node:crypto';
import { db, transaction } from '../src/server/db.ts';
import { passwordHash, setCredential } from '../src/server/auth.ts';
import { readEmail } from '../src/server/validation.ts';

try {
  const email = readEmail(process.env.ADMIN_EMAIL ?? '');
  const password = await passwordHash(process.env.ADMIN_PASSWORD ?? '');
  const name = process.env.ADMIN_NAME?.trim() || 'Администратор';
  await transaction(async connection => {
    const id = randomUUID();
    const result = await connection.query(
      `INSERT INTO "user" (id,name,email,role,"emailVerified",activated_at)
       VALUES ($1,$2,$3,'admin',true,now()) ON CONFLICT (email) DO NOTHING RETURNING id`,
      [id, name, email],
    );
    if (!result.rowCount) throw new Error('Аккаунт с таким email уже существует.');
    await setCredential(connection, id, password);
  });
  console.log('Администратор создан');
} finally {
  await db.end();
}
