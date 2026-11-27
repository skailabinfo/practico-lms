import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { enqueueAccess } from './mail.ts';
import { validateCopy, type MailFormat, type Purpose } from './mail-copy.ts';
import { FieldError, isUuid } from './validation.ts';

export interface Template { id:string; subject:string; body:string; format:MailFormat; purpose:Purpose; revision:string }
const summaryColumns="id,subject,format,revision,CASE WHEN invitation THEN 'invite' WHEN repeat_access THEN 'access' ELSE 'message' END AS purpose";
const columns=summaryColumns+',body';
export async function listTemplates() {
  return (await db.query<Omit<Template,'body'>>('SELECT '+summaryColumns+' FROM mail_templates ORDER BY invitation DESC,repeat_access DESC,lower(subject),id')).rows;
}
export async function getTemplate(id:string, connection:Pool|PoolClient=db) {
  if (!isUuid(id)) throw new FieldError('Шаблон недоступен.');
  const {rows:[t]}=await connection.query<Template>('SELECT '+columns+' FROM mail_templates WHERE id=$1',[id]);
  if (!t) throw new FieldError('Шаблон недоступен.');
  return t;
}
export async function saveTemplate(input:{id?:string;revision?:string;subject:string;body:string;format:MailFormat}) {
  const {id,revision,format}=input;
  const subject=input.subject.trim(), body=input.body.trim();
  const previous=id ? await getTemplate(id) : null;
  validateCopy(subject,body,!!previous && previous.purpose!=='message',format);
  if (!previous) return (await db.query<Template>('INSERT INTO mail_templates(subject,body,format) VALUES ($1,$2,$3) RETURNING '+columns,[subject,body,format])).rows[0];
  if (!revision || !isUuid(revision)) throw new FieldError('Откройте актуальную версию шаблона.');
  const {rows:[saved]}=await db.query<Template>('UPDATE mail_templates SET subject=$3,body=$4,format=$5,revision=gen_random_uuid() WHERE id=$1 AND revision=$2 RETURNING '+columns,[id,revision,subject,body,format]);
  if (!saved) throw new FieldError('Шаблон уже изменен. Откройте его заново перед сохранением.');
  return saved;
}
export async function deleteTemplate(id:string,revision:string) {
  if (!isUuid(id) || !isUuid(revision) || !(await db.query('DELETE FROM mail_templates WHERE id=$1 AND revision=$2 AND NOT invitation AND NOT repeat_access',[id,revision])).rowCount)
    throw new FieldError('Удалить можно только актуальную версию обычного шаблона.');
}

export interface Address {id:string;name:string;email:string;activated:boolean;grant_id:string}
export interface Group {id:string;name:string}
export async function mailGroups() {
  return (await db.query<Group>("SELECT id,name FROM groups WHERE status='active' ORDER BY lower(name),id")).rows;
}
export async function members(groupId:string,connection:Pool|PoolClient=db) {
  if (!isUuid(groupId)) return [];
  return (await connection.query<Address>(`SELECT u.id,u.name,u.email,u.activated_at IS NOT NULL AS activated,m.grant_id FROM group_memberships m
    JOIN "user" u ON u.id=m.user_id JOIN groups g ON g.id=m.group_id WHERE g.id=$1 AND g.status='active' AND m.revoked_at IS NULL AND u.role='student' ORDER BY u.id`,[groupId])).rows;
}
export async function prepareDispatch(templateId:string,groupId:string,userId:string,connection:Pool|PoolClient=db) {
  if (!isUuid(groupId) || (userId && !isUuid(userId))) throw new FieldError('Выберите получателя.');
  const template=await getTemplate(templateId,connection);
  const {rows:[group]}=await connection.query<Group>("SELECT id,name FROM groups WHERE id=$1 AND status='active'",[groupId]);
  if (!group) throw new FieldError('Группа недоступна.');
  const recipients=(await members(groupId,connection)).filter(m=>(!userId || m.id===userId) && (template.purpose!=='invite' || !m.activated));
  if (!recipients.length) throw new FieldError(template.purpose==='invite' ? 'Среди выбранных участников нет тех, кто еще не активировал кабинет.' : 'Нет участников для отправки.');
  const {rows:[course]}=await connection.query<{id:string;title:string}>(`SELECT a.id,c.title FROM course_assignments a JOIN courses c ON c.id=a.course_id
    WHERE a.group_id=$1 AND a.status='active' AND c.status='published' ORDER BY a.created_at,a.id LIMIT 1`,[groupId]);
  if (template.purpose!=='message' && !course) throw new FieldError('Сначала откройте для группы доступ к курсу.');
  const version=createHash('sha256').update(JSON.stringify([template.revision,group.id,course?.id,recipients.map(r=>[r.id,r.grant_id,r.activated,r.email])])).digest('hex');
  return {template,group,course,recipients,version};
}

export async function dispatch(templateId:string,groupId:string,userId:string,requestId:string,version:string) {
  if (!isUuid(requestId) || !isUuid(groupId)) throw new FieldError('Обновите страницу отправки.');
  return transaction(async c=>{
    await c.query('SELECT id FROM groups WHERE id=$1 FOR UPDATE',[groupId]);
    if ((await c.query('SELECT id FROM mail_batches WHERE id=$1 AND group_id=$2',[requestId,groupId])).rowCount) return;
    const {template,course,recipients,version:current}=await prepareDispatch(templateId,groupId,userId,c);
    if (current!==version) throw new FieldError('Список получателей или шаблон изменился. Проверьте письмо еще раз.');
    await c.query('INSERT INTO mail_batches(id,group_id,subject,body,format,purpose) VALUES ($1,$2,$3,$4,$5,$6)',[requestId,groupId,template.subject,template.body,template.format,template.purpose]);
    if (template.purpose==='message') {
      await c.query(`INSERT INTO email_outbox(key,kind,user_id,batch_id)
        SELECT 'message:'||$1::text||':'||id,'message',id,$1::uuid FROM unnest($2::text[]) id`,[requestId,recipients.map(r=>r.id)]);
    } else {
      for (const person of recipients) {
        await enqueueAccess(c,person.id,course.id,person.grant_id,true,requestId,template.purpose==='invite');
      }
    }
  });
}
