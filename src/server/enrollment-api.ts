import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { addToGroup, lockEnrollmentStudent, lockGroup } from './admin.ts';
import { db, transaction } from './db.ts';
import { readLimit } from './member-csv.ts';
import { FieldError, field, isUuid, normalizeEmail, readText } from './validation.ts';

export const enrollmentPath = '/api/v1/enrollments';
const keyPrefix = 'plms_';
const digest = (value:string) => createHash('sha256').update(value).digest('hex');

type ApiKey = {
  id:string; name:string; group_id:string|null; group_name:string|null; assignment_id:string|null; course_id:string|null;
  course_title:string|null; target_available:boolean; consultation_limit:number;
  prefix:string; created_at:Date; last_used_at:Date|null; revoked_at:Date|null;
};
type KeyAccess = Pick<ApiKey,'id'|'group_id'|'assignment_id'>;
export type EnrollmentTarget = {group_id:string;group_name:string;course_id:string;course_title:string;open:boolean};
type Receipt = { request_hash:string; student_id:string|null; added:boolean; course_available:boolean };
const enrollmentSchema = z.strictObject({
  orderId:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/),
  name:z.string().trim().min(1).max(160).refine(value=>!value.includes('\0')),
  email:z.string(),
  mode:z.enum(['enroll','profile']).optional(),
  courseId:z.uuid().optional(),
  groupId:z.uuid().optional(),
});
const enrollmentEmail = z.email().max(254);

export class EnrollmentError extends Error {
  constructor(readonly status:number,readonly code:string,message:string) { super(message); }
}
const invalidKey = () => new EnrollmentError(401,'invalid_api_key','Укажите действующий API-ключ в заголовке Authorization.');
const deniedTarget = () => new EnrollmentError(403,'scope_denied','Выбранные курс и группа не входят в назначение ключа.');

export function enrollmentInput(data:unknown) {
  const parsed = enrollmentSchema.safeParse(data);
  if (!parsed.success) {
    throw new EnrollmentError(400,'invalid_input','Передайте orderId, name и email. orderId должен содержать от 1 до 128 символов.');
  }
  const email = enrollmentEmail.safeParse(normalizeEmail(parsed.data.email));
  if (!email.success) throw new EnrollmentError(400,'invalid_email','Укажите действующий email участника.');
  if (Boolean(parsed.data.courseId)!==Boolean(parsed.data.groupId) || (parsed.data.mode==='profile' && parsed.data.groupId))
    throw new EnrollmentError(400,'invalid_target','Курс и группу можно передать только вместе при зачислении.');
  return {...parsed.data,email:email.data};
}

export async function listEnrollmentTargets() {
  return (await db.query<EnrollmentTarget>(`
    SELECT g.id AS group_id,g.name AS group_name,c.id AS course_id,c.title AS course_title,a.status='active' AS open
    FROM course_assignments a JOIN groups g ON g.id=a.group_id JOIN courses c ON c.id=a.course_id
    WHERE g.status='active' AND c.status='published' AND a.status IN ('active','draft')
    ORDER BY lower(c.title),c.id,lower(g.name),g.id`)).rows;
}

export async function listEnrollmentKeys() {
  return (await db.query<ApiKey>(
    `SELECT k.id,k.name,k.group_id,g.name AS group_name,k.assignment_id,c.id AS course_id,c.title AS course_title,
       (k.group_id IS NULL OR (g.status='active' AND (k.assignment_id IS NULL OR (a.status<>'archived' AND c.status='published')))) AS target_available,
       k.consultation_limit,k.prefix,k.created_at,k.last_used_at,k.revoked_at
     FROM enrollment_api_keys k LEFT JOIN groups g ON g.id=k.group_id
     LEFT JOIN course_assignments a ON a.id=k.assignment_id LEFT JOIN courses c ON c.id=a.course_id
     ORDER BY (k.revoked_at IS NOT NULL),k.created_at DESC,k.id`,
  )).rows;
}

export async function createEnrollmentKey(adminId:string,form:FormData) {
  const id = field(form,'request_id');
  const courseId = field(form,'course_id');
  const requestedScope = field(form,'scope') || 'group'; // Forms issued before course selection used a group-wide key.
  const scope = requestedScope==='course' && courseId==='all' ? 'group' : requestedScope;
  const groupId = scope==='profile' ? null : field(form,'group_id');
  const name = readText(form,'name','Название ключа',100);
  if (!isUuid(id)) throw new FieldError('Обновите страницу перед созданием ключа.');
  if (!['profile','course','group'].includes(scope)) throw new FieldError('Выберите назначение ключа.','scope');
  if (scope==='course' && !isUuid(courseId)) throw new FieldError('Выберите курс.','course_id');
  if (scope!=='profile' && !isUuid(groupId ?? undefined)) throw new FieldError('Выберите группу.','group_id');
  const limit = scope==='profile' ? 0 : readLimit(field(form,'consultation_limit'));
  return transaction(async connection=>{
    if (groupId) await lockGroup(connection,groupId);
    let assignmentId:string|null=null;
    if (scope==='course') {
      const {rows:[target]}=await connection.query<{id:string}>(`
        SELECT a.id FROM course_assignments a JOIN courses c ON c.id=a.course_id
        WHERE a.group_id=$1 AND a.course_id=$2 AND a.status<>'archived' AND c.status='published' FOR SHARE OF a,c`,[groupId,courseId]);
      if (!target) throw new FieldError('Курс не назначен этой группе или больше недоступен.','group_id');
      assignmentId=target.id;
    }
    const secret = keyPrefix+randomBytes(32).toString('base64url');
    const inserted = await connection.query(
      `INSERT INTO enrollment_api_keys(id,name,group_id,consultation_limit,prefix,secret_hash,created_by,assignment_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
      [id,name,groupId,limit,secret.slice(0,13),digest(secret),adminId,assignmentId],
    );
    if (!inserted.rowCount) throw new FieldError('Ключ для этого запроса уже выпущен. При необходимости создайте еще один.');
    return {secret,name,id};
  });
}

export async function revokeEnrollmentKey(id:string) {
  if (!isUuid(id)) throw new FieldError('Выберите ключ для отзыва.');
  await db.query('UPDATE enrollment_api_keys SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL',[id]);
}

export async function findEnrollmentKey(authorization:string|null) {
  const secret = /^Bearer (plms_[a-zA-Z0-9_-]{43})$/i.exec(authorization ?? '')?.[1];
  if (!secret) throw invalidKey();
  const {rows:[key]} = await db.query<KeyAccess>(
    'SELECT id,group_id,assignment_id FROM enrollment_api_keys WHERE secret_hash=$1 AND revoked_at IS NULL',[digest(secret)],
  );
  if (!key) throw invalidKey();
  return key;
}

export async function enrollOrder(key:KeyAccess,input:ReturnType<typeof enrollmentInput>) {
  const {orderId,name,email} = input;
  const mode = input.mode ?? (key.group_id ? 'enroll' : 'profile');
  if (mode==='enroll' && !key.group_id) throw new EnrollmentError(403,'scope_denied','Этот ключ разрешает только создание профиля.');
  const groupId = mode==='enroll' ? key.group_id : null;
  if (input.groupId && input.groupId.toLowerCase()!==groupId) throw deniedTarget();
  const fingerprint = digest(JSON.stringify([name,email]));

  return transaction(async connection=>{
    // Keep the same group → key → student lock order for purchases, key rotation and deletion.
    if (key.group_id) {
      try { await lockGroup(connection,key.group_id); }
      catch (error) {
        if (error instanceof FieldError) throw new EnrollmentError(409,'group_unavailable',error.message);
        throw error;
      }
    }
    const {rows:[activeKey]} = await connection.query<{consultation_limit:number}>(
      'SELECT consultation_limit FROM enrollment_api_keys WHERE id=$1 AND revoked_at IS NULL FOR UPDATE',[key.id],
    );
    if (!activeKey) throw invalidKey();

    let courseId:string|null=null;
    let assignmentId = groupId ? key.assignment_id : null;
    if (assignmentId || input.courseId) {
      const selector=assignmentId ? 'a.id=$2' : 'a.course_id=$2';
      const {rows:[target]}=await connection.query<{id:string;course_id:string}>(`
        SELECT a.id,a.course_id FROM course_assignments a JOIN courses c ON c.id=a.course_id
        WHERE a.group_id=$1 AND ${selector} AND a.status<>'archived' AND c.status='published'
        FOR SHARE OF a,c`,[groupId,assignmentId ?? input.courseId]);
      if (!target) {
        if (!assignmentId) throw deniedTarget();
        throw new EnrollmentError(409,'course_unavailable','Назначение курса больше недоступно.');
      }
      if (input.courseId && input.courseId.toLowerCase()!==target.course_id) throw deniedTarget();
      assignmentId=target.id;
      courseId=target.course_id;
    }

    if (!groupId) {
      // A profile has no group row to serialize retries across two keys for the same order.
      await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['enrollment:profile:'+orderId]);
    }
    const {rows:[prior]} = await connection.query<Receipt>(
      `SELECT request_hash,student_id,added,course_available FROM api_enrollments
       WHERE group_id IS NOT DISTINCT FROM $1::uuid AND assignment_id IS NOT DISTINCT FROM $2::uuid AND order_id=$3`,
      [groupId,assignmentId,orderId],
    );
    let receipt = prior;
    if (prior) {
      if (prior.request_hash!==fingerprint) throw new EnrollmentError(409,'order_conflict','Этот orderId уже использован с другими данными.');
      if (!prior.student_id) throw new EnrollmentError(409,'participant_removed','Участник по этому заказу удален.');
    } else {
      try {
        if (groupId) {
          const member=await addToGroup(connection,groupId,{email,name,limit:activeKey.consultation_limit},{assignmentId});
          const available=member.added ? member.courseAvailable : (await connection.query<{available:boolean}>(`
            SELECT EXISTS(SELECT FROM course_assignments a JOIN courses c ON c.id=a.course_id
              WHERE a.group_id=$1 AND a.status='active' AND c.status='published' AND ($2::uuid IS NULL OR a.id=$2)) AS available`,[groupId,assignmentId])).rows[0].available;
          receipt={request_hash:fingerprint,student_id:member.studentId,added:member.added,course_available:available};
        } else {
          const student=await lockEnrollmentStudent(connection,{name,email});
          receipt={request_hash:fingerprint,student_id:student.id,added:student.created,course_available:false};
        }
      } catch (error) {
        if (error instanceof FieldError && error.field==='email') throw new EnrollmentError(409,'email_in_use',error.message);
        throw error;
      }
      await connection.query(
        `INSERT INTO api_enrollments(group_id,order_id,request_hash,api_key_id,student_id,added,course_available,assignment_id)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[groupId,orderId,fingerprint,key.id,receipt.student_id,receipt.added,receipt.course_available,assignmentId],
      );
    }
    await connection.query('UPDATE enrollment_api_keys SET last_used_at=now() WHERE id=$1',[key.id]);
    const status = mode==='profile' ? (receipt.added ? 'profile_created' : 'profile_exists') : (receipt.added ? 'enrolled' : 'already_enrolled');
    return {orderId,mode,groupId,courseId,studentId:receipt.student_id,status,courseAvailable:receipt.course_available,replayed:Boolean(prior)};
  });
}
