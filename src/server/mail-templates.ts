import { db, transaction } from './db.ts';
import { field, FieldError, isUuid } from './validation.ts';
import { validateCopy } from './mail-copy.ts';

export async function saveTemplate(form:FormData) {
  const id = field(form,'template_id');
  const subject = field(form,'subject').trim();
  const body = field(form,'body').trim();
  const invitation = field(form,'kind') === 'invite';
  validateCopy(subject,body,invitation);
  if (invitation) {
    await db.query(`INSERT INTO mail_templates(subject,body,invitation) VALUES ($1,$2,true)
      ON CONFLICT(invitation) WHERE invitation DO UPDATE SET subject=EXCLUDED.subject,body=EXCLUDED.body`,[subject,body]);
  } else if (id) {
    if (!isUuid(id) || !(await db.query('UPDATE mail_templates SET subject=$2,body=$3 WHERE id=$1 AND NOT invitation',[id,subject,body])).rowCount)
      throw new FieldError('Шаблон недоступен.');
  } else {
    await db.query('INSERT INTO mail_templates(subject,body) VALUES ($1,$2)',[subject,body]);
  }
}

export async function sendTemplate(groupId:string,templateId:string,requestId:string) {
  if (![groupId,templateId,requestId].every(isUuid)) throw new FieldError('Выберите шаблон и группу.');
  return transaction(async connection => {
    const result = await connection.query(
      `INSERT INTO mail_batches (id,group_id,subject,body)
       SELECT $1,g.id,t.subject,t.body FROM groups g,mail_templates t
       WHERE g.id=$2 AND g.status='active' AND t.id=$3 AND NOT t.invitation
       ON CONFLICT(id) DO NOTHING RETURNING id`,[requestId,groupId,templateId]);
    if (!result.rowCount) {
      if ((await connection.query('SELECT FROM mail_batches WHERE id=$1 AND group_id=$2',[requestId,groupId])).rowCount) return;
      throw new FieldError('Шаблон или группа недоступны.');
    }
    const queued = await connection.query(
      `INSERT INTO email_outbox(key,kind,user_id,batch_id)
       SELECT 'message:'||$1::text||':'||m.user_id,'message',m.user_id,$1::uuid FROM group_memberships m
       WHERE m.group_id=$2 AND m.revoked_at IS NULL`,[requestId,groupId]);
    if (!queued.rowCount) throw new FieldError('В выбранной группе пока нет участников.');
  });
}
