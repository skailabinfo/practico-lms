import type { Pool, PoolClient } from 'pg';
import { db } from './db.ts';
import { validateCopy, type MailFormat, type Purpose } from './mail-copy.ts';
import { FieldError, isUuid } from './validation.ts';

export interface Template { id:string; subject:string; body:string; format:MailFormat; purpose:Purpose; revision:string }
const summaryColumns="id,subject,format,revision,CASE WHEN invitation THEN 'invite' WHEN repeat_access THEN 'access' ELSE 'message' END AS purpose";
const columns=summaryColumns+',body';
export async function listTemplates() {
  return (await db.query<Omit<Template,'body'>>('SELECT '+summaryColumns+' FROM mail_templates ORDER BY invitation DESC,repeat_access DESC,lower(subject),id')).rows;
}
export async function getTemplate(id:string, connection:Pool|PoolClient=db,lock=false) {
  if (!isUuid(id)) throw new FieldError('Шаблон недоступен.');
  const {rows:[t]}=await connection.query<Template>('SELECT '+columns+' FROM mail_templates WHERE id=$1'+(lock?' FOR SHARE':''),[id]);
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
