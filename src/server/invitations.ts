import { passwordHash, setCredential } from './auth.ts';
import { db, transaction } from './db.ts';
import { hashToken } from './mail.ts';
import { FieldError } from './validation.ts';

const invalid = 'Ссылка недействительна. Попросите администратора отправить новое приглашение.';
const validToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);
const available = "i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now() AND u.activated_at IS NULL";

export async function getInvitation(token: string) {
  if (!validToken(token)) return null;
  const { rows: [invite] } = await db.query<{ email: string; name: string; participant:boolean }>(
    `SELECT u.email,u.name,i.assignment_id IS NOT NULL AS participant FROM invitations i JOIN "user" u ON u.id=i.user_id
     WHERE i.token_hash=$1 AND ${available}`, [hashToken(token)],
  );
  return invite ?? null;
}

export async function activate(token: string, password: string) {
  if (!await getInvitation(token)) throw new FieldError(invalid);
  if (password === token) throw new FieldError('Выберите новый постоянный пароль.', 'password');
  const hashed = await passwordHash(password);
  return transaction(async connection => {
    await connection.query(
      'SELECT u.id FROM "user" u JOIN invitations i ON i.user_id=u.id WHERE i.token_hash=$1 FOR UPDATE OF u',
      [hashToken(token)],
    );
    const { rows: [invite] } = await connection.query<{ id: string; user_id: string; assignment_id: string|null; email: string; role:string }>(
      `SELECT i.id,i.user_id,i.assignment_id,u.email,u.role FROM invitations i JOIN "user" u ON u.id=i.user_id
       WHERE i.token_hash=$1 AND ${available} FOR UPDATE OF i`, [hashToken(token)],
    );
    if (!invite) throw new FieldError(invalid);
    await setCredential(connection, invite.user_id, hashed);
    await connection.query(
      'UPDATE "user" SET "emailVerified"=true,activated_at=now(),"updatedAt"=now() WHERE id=$1', [invite.user_id],
    );
    await connection.query('UPDATE invitations SET used_at=now() WHERE id=$1', [invite.id]);
    await connection.query('UPDATE email_outbox SET sealed_token=NULL WHERE invitation_id=$1', [invite.id]);
    return invite;
  });
}
