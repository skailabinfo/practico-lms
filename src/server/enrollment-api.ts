import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { addToGroup, lockGroup } from './admin.ts';
import { db, transaction } from './db.ts';
import { readLimit } from './member-csv.ts';
import { FieldError, field, isUuid, normalizeEmail, readText } from './validation.ts';

export const enrollmentPath = '/api/v1/enrollments';
const keyPrefix = 'plms_';
const digest = (value:string) => createHash('sha256').update(value).digest('hex');

type ApiKey = {
  id:string; name:string; group_id:string; group_name:string; group_active:boolean; consultation_limit:number;
  prefix:string; created_at:Date; last_used_at:Date|null; revoked_at:Date|null;
};
type KeyAccess = Pick<ApiKey,'id'|'group_id'>;
type Receipt = { request_hash:string; student_id:string|null; added:boolean; course_available:boolean };
const enrollmentSchema = z.strictObject({
  orderId:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/),
  name:z.string().trim().min(1).max(160).refine(value=>!value.includes('\0')),
  email:z.string(),
});
const enrollmentEmail = z.email().max(254);

export class EnrollmentError extends Error {
  constructor(readonly status:number,readonly code:string,message:string) { super(message); }
}
const invalidKey = () => new EnrollmentError(401,'invalid_api_key','Укажите действующий API-ключ в заголовке Authorization.');

export function enrollmentInput(data:unknown) {
  const parsed = enrollmentSchema.safeParse(data);
  if (!parsed.success) {
    throw new EnrollmentError(400,'invalid_input','Передайте orderId, name и email. orderId должен содержать от 1 до 128 символов.');
  }
  const email = enrollmentEmail.safeParse(normalizeEmail(parsed.data.email));
  if (!email.success) throw new EnrollmentError(400,'invalid_email','Укажите действующий email участника.');
  return {...parsed.data,email:email.data};
}

export async function listEnrollmentKeys() {
  return (await db.query<ApiKey>(
    `SELECT k.id,k.name,k.group_id,g.name AS group_name,g.status='active' AS group_active,
       k.consultation_limit,k.prefix,k.created_at,k.last_used_at,k.revoked_at
     FROM enrollment_api_keys k JOIN groups g ON g.id=k.group_id
     ORDER BY (k.revoked_at IS NOT NULL),k.created_at DESC,k.id`,
  )).rows;
}

export async function createEnrollmentKey(adminId:string,form:FormData) {
  const id = field(form,'request_id');
  const groupId = field(form,'group_id');
  const name = readText(form,'name','Название ключа',100);
  if (!isUuid(id)) throw new FieldError('Обновите страницу перед созданием ключа.');
  if (!isUuid(groupId)) throw new FieldError('Выберите группу.','group_id');
  const limit = readLimit(field(form,'consultation_limit'));
  return transaction(async connection=>{
    await lockGroup(connection,groupId);
    const secret = keyPrefix+randomBytes(32).toString('base64url');
    const inserted = await connection.query(
      `INSERT INTO enrollment_api_keys(id,name,group_id,consultation_limit,prefix,secret_hash,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
      [id,name,groupId,limit,secret.slice(0,13),digest(secret),adminId],
    );
    if (!inserted.rowCount) throw new FieldError('Ключ для этого запроса уже выпущен. При необходимости создайте еще один.');
    return {secret,name};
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
    'SELECT id,group_id FROM enrollment_api_keys WHERE secret_hash=$1 AND revoked_at IS NULL',[digest(secret)],
  );
  if (!key) throw invalidKey();
  return key;
}

export async function enrollOrder(key:KeyAccess,input:ReturnType<typeof enrollmentInput>) {
  const {orderId,name,email} = input;
  const fingerprint = digest(JSON.stringify([name,email]));
  return transaction(async connection=>{
    // Use the same lock order as manual group changes and group deletion.
    try {
      await lockGroup(connection,key.group_id);
    } catch (error) {
      if (error instanceof FieldError) throw new EnrollmentError(409,'group_unavailable',error.message);
      throw error;
    }
    const {rows:[activeKey]} = await connection.query<{consultation_limit:number}>(
      'SELECT consultation_limit FROM enrollment_api_keys WHERE id=$1 AND group_id=$2 AND revoked_at IS NULL FOR UPDATE',[key.id,key.group_id],
    );
    if (!activeKey) throw invalidKey();
    const {rows:[prior]} = await connection.query<Receipt>(
      'SELECT request_hash,student_id,added,course_available FROM api_enrollments WHERE group_id=$1 AND order_id=$2',
      [key.group_id,orderId],
    );
    let receipt = prior;
    if (prior) {
      if (prior.request_hash!==fingerprint) throw new EnrollmentError(409,'order_conflict','Этот orderId уже использован с другими данными.');
      if (!prior.student_id) throw new EnrollmentError(409,'participant_removed','Участник по этому заказу удален.');
    } else {
      let member;
      try {
        member = await addToGroup(connection,key.group_id,{email,name,limit:activeKey.consultation_limit});
      } catch (error) {
        if (error instanceof FieldError && error.field==='email') throw new EnrollmentError(409,'email_in_use',error.message);
        throw error;
      }
      const courseAvailable = member.added ? member.courseAvailable : (await connection.query<{available:boolean}>(
        `SELECT EXISTS(SELECT FROM course_assignments a JOIN courses c ON c.id=a.course_id
          WHERE a.group_id=$1 AND a.status='active' AND c.status='published') AS available`,[key.group_id],
      )).rows[0].available;
      receipt = {request_hash:fingerprint,student_id:member.studentId,added:member.added,course_available:courseAvailable};
      await connection.query(
        `INSERT INTO api_enrollments(group_id,order_id,request_hash,api_key_id,student_id,added,course_available)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,[key.group_id,orderId,fingerprint,key.id,member.studentId,member.added,courseAvailable],
      );
    }
    await connection.query('UPDATE enrollment_api_keys SET last_used_at=now() WHERE id=$1',[key.id]);
    return {
      orderId,groupId:key.group_id,studentId:receipt.student_id,
      status:receipt.added ? 'enrolled' : 'already_enrolled',
      courseAvailable:receipt.course_available,replayed:Boolean(prior),
    };
  });
}
