import { randomUUID } from 'node:crypto';
import { db, transaction } from './db.ts';
import { queueInvitation } from './mail.ts';
import { field, isUuid, FieldError, readEmail, readText } from './validation.ts';

export async function inviteTeamMember(form:FormData) {
  const name = readText(form,'name','Имя сотрудника');
  const email = readEmail(field(form,'email'));
  const role = field(form,'role') || 'editor';
  if (!['editor','teacher'].includes(role)) throw new FieldError('Выберите роль сотрудника.','role');
  await transaction(async connection => {
    const {rows:[created]} = await connection.query<{id:string}>(
      `INSERT INTO "user"(id,email,name,role) VALUES ($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING RETURNING id`,
      [randomUUID(),email,name,role]);
    if (!created) throw new FieldError('Аккаунт с таким email уже существует.','email');
    await queueInvitation(connection,created.id,null);
  });
}

export async function resendTeamInvitation(id:string) {
  await transaction(async connection => {
    const target = await connection.query('SELECT id FROM "user" WHERE id=$1 AND role IN (\'editor\',\'teacher\') AND activated_at IS NULL FOR UPDATE',[id]);
    if (!target.rowCount) throw new FieldError('Сотрудник уже активировал аккаунт или недоступен.');
    const {rows:[old]} = await connection.query<{id:string}>('SELECT id FROM invitations WHERE user_id=$1 AND revoked_at IS NULL AND used_at IS NULL',[id]);
    await queueInvitation(connection,id,null,old?.id);
  });
}

export async function changeTeachingAssignment(form:FormData, grant:boolean) {
  const teacher=field(form,'id'), assignment=field(form,'assignment');
  if (!teacher || !isUuid(assignment)) throw new FieldError('Выберите курс и группу.');
  if (!grant) {
    await db.query('DELETE FROM teaching_assignments WHERE teacher_id=$1 AND assignment_id=$2',[teacher,assignment]);
    return;
  }
  const result = await db.query(
    `INSERT INTO teaching_assignments(teacher_id,assignment_id)
     SELECT u.id,a.id FROM "user" u CROSS JOIN course_assignments a
     JOIN courses c ON c.id=a.course_id JOIN groups g ON g.id=a.group_id
     WHERE u.id=$1 AND u.role='teacher' AND a.id=$2 AND a.status='active' AND c.status='published' AND g.status='active'
     ON CONFLICT DO NOTHING`,[teacher,assignment]);
  if (!result.rowCount) throw new FieldError('Это назначение уже добавлено или недоступно.');
}
