import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { enqueueAccess } from './mail.ts';
import type { Purpose } from './mail-copy.ts';
import { getTemplate } from './mail-templates.ts';
import { FieldError, isUuid } from './validation.ts';

type Membership = {groupId:string;userId:string};
export type MailAudience = {mode:'group';groupId:string} | {mode:'people';people:Membership[]};
export type DirectoryEntry = {id:string;name:string;email:string;activated:boolean;group_id:string;group_name:string};
type Recipient = DirectoryEntry & {grant_id:string;assignment_id:string|null;title:string|null};
const roster = `FROM group_memberships m JOIN groups g ON g.id=m.group_id JOIN "user" u ON u.id=m.user_id`;
const active = "g.status='active' AND m.revoked_at IS NULL AND u.role='student'";
const address = 'u.id,u.name,u.email,u.activated_at IS NOT NULL AS activated,g.id AS group_id,g.name AS group_name';

export async function mailDirectory() {
  const [groups,people]=await Promise.all([
    db.query<{id:string;name:string}>("SELECT id,name FROM groups WHERE status='active' ORDER BY lower(name),id"),
    db.query<DirectoryEntry>(`SELECT ${address} ${roster} WHERE ${active} ORDER BY lower(u.name),u.email,lower(g.name),g.id`),
  ]);
  return {groups:groups.rows,people:people.rows};
}

function groupIds(audience:MailAudience) {
  if (audience.mode==='group') {
    if (!isUuid(audience.groupId)) throw new FieldError('Выберите группу.');
    return [audience.groupId];
  }
  if (!audience.people.length) throw new FieldError('Отметьте хотя бы одного участника.');
  if (audience.people.some(p=>!isUuid(p.groupId) || !isUuid(p.userId)) ||
      new Set(audience.people.map(p=>p.userId)).size!==audience.people.length)
    throw new FieldError('Выберите одну группу для каждого участника.');
  return [...new Set(audience.people.map(p=>p.groupId))].sort();
}

export async function prepareDispatch(templateId:string,audience:MailAudience,client?:PoolClient) {
  const groups=groupIds(audience);
  const template=await getTemplate(templateId,client ?? db,Boolean(client));
  const people=audience.mode==='people' ? audience.people : null;
  const selected=people ? 'AND (g.id,u.id) IN (SELECT * FROM unnest($2::uuid[],$3::text[]))' : '';
  const params=people ? [groups,people.map(p=>p.groupId),people.map(p=>p.userId)] : [groups];
  const {rows}=await (client ?? db).query<Recipient>(`
    SELECT ${address},m.grant_id,course.id AS assignment_id,course.title ${roster}
    LEFT JOIN LATERAL (
      SELECT a.id,c.title FROM course_assignments a JOIN courses c ON c.id=a.course_id
      WHERE a.group_id=g.id AND membership_includes_assignment(m,a.id) AND a.status='active' AND c.status='published' ORDER BY a.created_at,a.id LIMIT 1
      ${client && template.purpose!=='message'?'FOR SHARE OF a,c':''}
    ) course ON true
    WHERE ${active} AND g.id=ANY($1::uuid[]) ${selected}
    ORDER BY u.id,g.id ${client?'FOR UPDATE OF u FOR SHARE OF m':''}`,params);
  if (people && rows.length!==people.length) throw new FieldError('Состав групп изменился. Проверьте выбранных участников.');
  const recipients=template.purpose==='invite' ? rows.filter(p=>!p.activated) : rows;
  const excluded=rows.length-recipients.length;
  if (people && excluded) throw new FieldError('Первое приглашение доступно только участникам без активации. Проверьте выбор.');
  if (!recipients.length) throw new FieldError(rows.length ? 'Все участники уже активировали кабинет.' : 'В выбранной группе нет доступных участников.');
  if (template.purpose!=='message') {
    const missing=recipients.filter(p=>!p.assignment_id).map(p=>p.group_name);
    if (missing.length) throw new FieldError('Для отправки доступа откройте курс в следующих группах: '+[...new Set(missing)].join(', ')+'.');
  }
  const snapshot=recipients.map(p=>[p.id,p.name,p.email,p.activated,p.group_id,p.group_name,p.grant_id,
    ...(template.purpose==='message'?[]:[p.assignment_id,p.title])]);
  const version=createHash('sha256').update(JSON.stringify([template.id,template.revision,audience.mode,snapshot])).digest('hex');
  recipients.sort((a,b)=>a.name.localeCompare(b.name,'ru') || a.email.localeCompare(b.email));
  return {template,recipients,excluded,version};
}

export async function dispatch(templateId:string,audience:MailAudience,requestId:string,version:string) {
  if (!isUuid(requestId) || !/^[0-9a-f]{64}$/.test(version)) throw new FieldError('Сначала откройте предпросмотр письма.');
  const groups=groupIds(audience);
  return transaction(async client=>{
    const inserted=await client.query('INSERT INTO mail_dispatches (id,review_version) VALUES ($1,$2) ON CONFLICT DO NOTHING',[requestId,version]);
    if (!inserted.rowCount) {
      const match=await client.query('SELECT 1 FROM mail_dispatches WHERE id=$1 AND review_version=$2',[requestId,version]);
      if (!match.rowCount) throw new FieldError('Выбор изменился. Откройте предпросмотр еще раз.');
      return;
    }
    await client.query('SELECT id FROM groups WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[groups]);
    const prepared=await prepareDispatch(templateId,audience,client);
    if (prepared.version!==version) throw new FieldError('Шаблон или данные получателей изменились. Проверьте письмо еще раз.','version');
    const {template}=prepared;
    for (const [group,recipients] of Map.groupBy(prepared.recipients,p=>p.group_id)) {
      const batch=randomUUID();
      await client.query('INSERT INTO mail_batches(id,dispatch_id,group_id,subject,body,format,purpose) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [batch,requestId,group,template.subject,template.body,template.format,template.purpose]);
      if (template.purpose==='message') {
        await client.query(`INSERT INTO email_outbox(key,kind,user_id,batch_id)
          SELECT 'message:'||$1::text||':'||id,'message',id,$1::uuid FROM unnest($2::text[]) id`,[batch,recipients.map(p=>p.id)]);
      } else {
        for (const p of recipients) await enqueueAccess(client,p.id,p.assignment_id!,p.grant_id,true,batch,template.purpose==='invite');
      }
    }
  });
}

type MailHistoryEntry = {
  subject:string; name:string; recipient:string|null; purpose:Purpose; created_at:Date;
  total:number; sent:number; failed:number; cancelled:number;
};

export async function mailHistory({includeRecipient=false}={}) {
  const {rows}=await db.query<MailHistoryEntry>(`SELECT * FROM (
  SELECT min(b.subject) AS subject,string_agg(DISTINCT g.name, ', ' ORDER BY g.name) AS name,CASE WHEN $1::boolean AND count(o.id)=1 THEN min(u.email) END recipient,min(b.purpose) AS purpose,min(b.created_at) AS created_at,count(o.id)::int total,
    count(*) FILTER (WHERE o.status='sent')::int sent,count(*) FILTER (WHERE o.status='failed' AND o.attempts>=5)::int failed,count(*) FILTER (WHERE o.status='cancelled')::int cancelled
    FROM mail_batches b JOIN groups g ON g.id=b.group_id LEFT JOIN email_outbox o ON o.batch_id=b.id LEFT JOIN "user" u ON u.id=o.user_id GROUP BY COALESCE(b.dispatch_id,b.id)
  UNION ALL
  SELECT CASE WHEN o.kind='invite' THEN 'Автоматическое приглашение' ELSE 'Открыт доступ к курсу' END,g.name,CASE WHEN $1::boolean THEN u.email END,
    CASE WHEN o.kind='invite' THEN 'invite' ELSE 'access' END,o.created_at,1,(o.status='sent')::int,(o.status='failed' AND o.attempts>=5)::int,(o.status='cancelled')::int
    FROM email_outbox o JOIN course_assignments a ON a.id=o.assignment_id JOIN groups g ON g.id=a.group_id JOIN "user" u ON u.id=o.user_id
    WHERE o.batch_id IS NULL AND o.kind IN ('invite','course')
  ) history ORDER BY created_at DESC LIMIT 100`,[includeRecipient]);
  return rows;
}
