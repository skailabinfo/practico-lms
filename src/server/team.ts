import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { transaction } from './db.ts';
import { queueInvitation } from './mail.ts';
import { activeAssignment, assignmentSnapshot, assignmentTables } from './teaching.ts';
import { field, isUuid, FieldError, readEmail, readText } from './validation.ts';

function selectedAssignments(form: FormData) {
  const assignments = [...new Set(form.getAll('assignment'))];
  if (!assignments.every(id => typeof id === 'string' && isUuid(id))) throw new FieldError('Выберите курс и группу.');
  return assignments;
}

async function addAssignments(client: PoolClient, teacher: string, assignments: string[]) {
  if (!assignments.length) return;
  const available = await client.query(
    'SELECT a.id '+assignmentTables+' WHERE a.id=ANY($1::uuid[]) AND '+activeAssignment+' FOR SHARE OF a,g,c',[assignments],
  );
  if (available.rowCount !== assignments.length) throw new FieldError('Одно из назначений стало недоступно. Обновите страницу.');
  await client.query(
    'INSERT INTO teaching_assignments(teacher_id,assignment_id) SELECT $1,unnest($2::uuid[]) ON CONFLICT DO NOTHING',
    [teacher,assignments],
  );
}

export async function inviteTeamMember(form: FormData) {
  const role = field(form,'role') || 'editor';
  if (role!=='editor' && role!=='teacher') throw new FieldError('Выберите роль сотрудника.','role');
  const name = readText(form,'name',role==='teacher' ? 'Имя преподавателя' : 'Имя редактора');
  const email = readEmail(field(form,'email'));
  const assignments = role === 'teacher' ? selectedAssignments(form) : [];
  return transaction(async connection => {
    const {rows:[created]} = await connection.query<{id:string}>(
      `INSERT INTO "user"(id,email,name,role) VALUES ($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING RETURNING id`,
      [randomUUID(),email,name,role],
    );
    if (!created) throw new FieldError('Аккаунт с таким email уже существует.','email');
    await addAssignments(connection,created.id,assignments);
    await queueInvitation(connection,created.id,null);
    return created.id;
  });
}

export async function resendTeamInvitation(id: string) {
  await transaction(async connection => {
    const target = await connection.query(
      `SELECT id FROM "user" WHERE id=$1 AND role IN ('editor','teacher') AND activated_at IS NULL FOR UPDATE`,[id],
    );
    if (!target.rowCount) throw new FieldError('Сотрудник уже активировал аккаунт или недоступен.');
    const {rows:[old]} = await connection.query<{id:string}>(
      'SELECT id FROM invitations WHERE user_id=$1 AND revoked_at IS NULL AND used_at IS NULL',[id],
    );
    await queueInvitation(connection,id,null,old?.id);
  });
}

export async function saveTeachingAssignments(teacher: string,form: FormData) {
  const selected = selectedAssignments(form);
  return transaction(async client => {
    if (!(await client.query(`SELECT 1 FROM "user" WHERE id=$1 AND role='teacher' FOR NO KEY UPDATE`,[teacher])).rowCount) return false;
    const {rows} = await client.query<{assignment_id:string}>(
      'SELECT assignment_id FROM teaching_assignments WHERE teacher_id=$1',[teacher],
    );
    const current = rows.map(row => row.assignment_id);
    if (field(form,'before') !== assignmentSnapshot(current)) {
      throw new FieldError('Назначения уже изменились. Обновите страницу и повторите выбор.','before');
    }
    await addAssignments(client,teacher,selected.filter(id => !current.includes(id)));
    await client.query('DELETE FROM teaching_assignments WHERE teacher_id=$1 AND assignment_id<>ALL($2::uuid[])',[teacher,selected]);
    return true;
  });
}

// Previously opened team forms submit a single grant or revocation.
export async function changeTeachingAssignment(form: FormData,grant: boolean) {
  const teacher = field(form,'id');
  const assignment = field(form,'assignment');
  if (!teacher || !isUuid(assignment)) throw new FieldError('Выберите курс и группу.');
  await transaction(async client => {
    if (!(await client.query(`SELECT 1 FROM "user" WHERE id=$1 AND role='teacher' FOR NO KEY UPDATE`,[teacher])).rowCount) {
      throw new FieldError('Преподаватель недоступен.');
    }
    if (grant) await addAssignments(client,teacher,[assignment]);
    else await client.query('DELETE FROM teaching_assignments WHERE teacher_id=$1 AND assignment_id=$2',[teacher,assignment]);
  });
}
