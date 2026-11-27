import { randomUUID } from 'node:crypto';
import { transaction } from './db.ts';
import { queueInvitation } from './mail.ts';
import { field, FieldError, readEmail, readText } from './validation.ts';

export async function inviteEditor(form:FormData) {
  const name = readText(form,'name','Имя редактора');
  const email = readEmail(field(form,'email'));
  await transaction(async connection => {
    const {rows:[created]} = await connection.query<{id:string}>(
      `INSERT INTO "user"(id,email,name,role) VALUES ($1,$2,$3,'editor') ON CONFLICT(email) DO NOTHING RETURNING id`,
      [randomUUID(),email,name]);
    if (!created) throw new FieldError('Аккаунт с таким email уже существует.','email');
    await queueInvitation(connection,created.id,null);
  });
}

export async function resendEditor(id:string) {
  await transaction(async connection => {
    const target = await connection.query('SELECT id FROM "user" WHERE id=$1 AND role=\'editor\' AND activated_at IS NULL FOR UPDATE',[id]);
    if (!target.rowCount) throw new FieldError('Редактор уже активировал аккаунт или недоступен.');
    const {rows:[old]} = await connection.query<{id:string}>('SELECT id FROM invitations WHERE user_id=$1 AND revoked_at IS NULL AND used_at IS NULL',[id]);
    await queueInvitation(connection,id,null,old?.id);
  });
}
