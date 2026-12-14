import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import nodemailer from 'nodemailer';
import { mailSecret, origin, supportEmail } from './config.ts';
import { personalize, renderMailBody, renderEnvelope, type MailContent, type MailFormat } from './mail-copy.ts';
import { db } from './db.ts';
import { FieldError } from './validation.ts';

export const passwordResetLifetime = 3600;

const key = createHash('sha256').update(mailSecret).digest();
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

function seal(token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

function unseal(value: string) {
  const packed = Buffer.from(value, 'base64url');
  const cipher = createDecipheriv('aes-256-gcm', key, packed.subarray(0,12));
  cipher.setAuthTag(packed.subarray(12,28));
  return Buffer.concat([cipher.update(packed.subarray(28)), cipher.final()]).toString('utf8');
}

export async function enqueueAccess(
  connection: PoolClient, userId: string, assignmentId: string, grantId: string, replace = false, batchId:string|null=null, firstOnly=false,
) {
  const { rows: [user] } = await connection.query<{ activated_at: Date | null }>(
    'SELECT activated_at FROM "user" WHERE id=$1 FOR UPDATE', [userId],
  );
  if (user.activated_at) {
    if (firstOnly) throw new FieldError('Участник уже активировал кабинет. Проверьте получателей заново.');
    await connection.query(
      `INSERT INTO email_outbox (key,kind,user_id,assignment_id,batch_id) VALUES ($1,'course',$2,$3,$4)
       ON CONFLICT (key) DO NOTHING`, [replace ? `course:${randomBytes(16).toString('hex')}` : `course:${grantId}:${assignmentId}`,userId,assignmentId,batchId],
    );
    return replace;
  }

  const { rows: [existing] } = await connection.query<{ id: string; usable: boolean }>(
    `SELECT i.id, (i.expires_at > now() AND EXISTS (
       SELECT FROM course_assignments a JOIN groups g ON g.id=a.group_id
       JOIN courses c ON c.id=a.course_id JOIN group_memberships m ON m.group_id=g.id
       WHERE a.id=i.assignment_id AND membership_includes_assignment(m,a.id) AND m.user_id=i.user_id AND m.revoked_at IS NULL
         AND a.status='active' AND g.status='active' AND c.status='published'
     )) AS usable FROM invitations i WHERE i.user_id=$1 AND i.used_at IS NULL AND i.revoked_at IS NULL`, [userId],
  );
  if (existing?.usable && !replace) return false;
  await queueInvitation(connection,userId,assignmentId,existing?.id,batchId);
  return true;
}

export async function queueInvitation(connection:PoolClient,userId:string,assignmentId:string|null,existingId?:string,batchId:string|null=null) {
  if (existingId) {
    await connection.query('UPDATE invitations SET revoked_at=now() WHERE id=$1', [existingId]);
    await connection.query(
      `UPDATE email_outbox SET sealed_token=NULL,
        status=CASE WHEN status='sent' THEN 'sent' ELSE 'cancelled' END
        WHERE invitation_id=$1`, [existingId],
    );
  }

  const token = randomBytes(32).toString('base64url');
  const { rows: [{ id }] } = await connection.query<{ id: string }>(
    `INSERT INTO invitations (user_id,assignment_id,token_hash,expires_at)
     VALUES ($1,$2,$3,now()+interval '72 hours') RETURNING id`, [userId,assignmentId,hashToken(token)],
  );
  await connection.query(
    `INSERT INTO email_outbox (key,kind,user_id,assignment_id,invitation_id,sealed_token,batch_id)
     VALUES ($1,$6,$2,$3,$4,$5,$7)`, [`invite:${id}`,userId,assignmentId,id,seal(token),assignmentId ? 'invite' : 'team',batchId],
  );
}

export async function enqueuePasswordReset(userId: string, token: string) {
  try {
    await db.query(
      `INSERT INTO email_outbox (key,kind,user_id,sealed_token)
       SELECT $1,'reset',id,$3 FROM "user" WHERE id=$2 AND activated_at IS NOT NULL
       ON CONFLICT (key) DO NOTHING`, [`reset:${hashToken(token)}`,userId,seal(token)],
    );
  } catch {
    console.error('password_reset_enqueue_failed');
  }
}

type MailJob = {
  id: string; lease_id: string; kind: 'invite' | 'course' | 'reset' | 'team' | 'message'; sealed_token: string | null;
  assignment_id: string | null; attempts: number;
};

async function prepareMail(job: MailJob):Promise<MailContent|null> {
  if (job.kind === 'team') {
    const {rows:[invitee]} = await db.query<{email:string;role:string}>(
      `SELECT u.email,u.role FROM email_outbox o JOIN "user" u ON u.id=o.user_id JOIN invitations i ON i.id=o.invitation_id
       WHERE o.id=$1 AND o.lease_id=$2 AND o.status='sending' AND u.role IN ('editor','teacher') AND u.activated_at IS NULL
       AND i.revoked_at IS NULL AND i.used_at IS NULL AND i.expires_at>now() AND o.sealed_token IS NOT NULL`,[job.id,job.lease_id]);
    if (!invitee) return null;
    const url = new URL('/invite',origin);
    url.searchParams.set('token',unseal(job.sealed_token ?? ''));
    return {email:invitee.email, subject:'Приглашение в команду Practico', intro:invitee.role === 'teacher' ? 'Вас пригласили в кабинет преподавателя Practico.' : 'Вас пригласили редактировать учебные материалы в Practico.',
      url,action:'Активировать аккаунт',expiry:'Ссылка действует 72 часа.'};
  }
  if (job.kind === 'message') {
    const {rows:[message]} = await db.query<{email:string; name:string; group_name:string; subject:string; body:string;format:MailFormat}>(
      `SELECT u.email,u.name,g.name AS group_name,b.subject,b.body,b.format FROM email_outbox o JOIN mail_batches b ON b.id=o.batch_id
       JOIN groups g ON g.id=b.group_id JOIN group_memberships m ON m.group_id=g.id AND m.user_id=o.user_id
       JOIN "user" u ON u.id=m.user_id WHERE o.id=$1 AND o.lease_id=$2 AND o.status='sending'
       AND g.status='active' AND m.revoked_at IS NULL`,[job.id,job.lease_id]);
    if (!message) return null;
    const body=renderMailBody(message.body,message.format,message);
    return {email:message.email,subject:personalize(message.subject,message),intro:body.text,bodyHtml:body.html,
      url:new URL('/login',origin),action:'Открыть кабинет',expiry:''};
  }
  if (job.kind === 'reset') {
    const { rows:[recipient] } = await db.query<{ email:string }>(
      `SELECT u.email FROM email_outbox o JOIN "user" u ON u.id=o.user_id
       WHERE o.id=$1 AND o.lease_id=$2 AND o.status='sending' AND u.activated_at IS NOT NULL
       AND o.created_at+make_interval(secs=>$3)>now() AND o.sealed_token IS NOT NULL`,
      [job.id,job.lease_id,passwordResetLifetime],
    );
    if (!recipient) return null;
    const url = new URL('/reset-password',origin);
    url.searchParams.set('token',unseal(job.sealed_token ?? ''));
    return {
      email:recipient.email, subject:'Восстановление пароля Practico', url,
      action:'Установить новый пароль', intro:'Получен запрос на восстановление пароля Practico.',
      expiry:'Ссылка действует один час. Если вы не запрашивали восстановление, проигнорируйте письмо.',
    };
  }
  const { rows: [data] } = await db.query<{ email: string; name:string; title: string; group_name: string; subject:string|null; body:string|null;format:MailFormat }>(
    `SELECT u.email,u.name,c.title,g.name AS group_name,coalesce(b.subject,t.subject) subject,coalesce(b.body,t.body) body,coalesce(b.format,t.format) format FROM email_outbox o
     JOIN "user" u ON u.id=o.user_id JOIN course_assignments a ON a.id=o.assignment_id
     JOIN courses c ON c.id=a.course_id JOIN groups g ON g.id=a.group_id
     JOIN group_memberships m ON m.group_id=g.id AND m.user_id=u.id AND membership_includes_assignment(m,a.id)
     LEFT JOIN mail_batches b ON b.id=o.batch_id
     LEFT JOIN mail_templates t ON t.invitation AND o.kind='invite'
     LEFT JOIN invitations i ON i.id=o.invitation_id
     WHERE o.id=$1 AND o.lease_id=$2 AND o.status='sending' AND m.revoked_at IS NULL
       AND a.status='active' AND g.status='active' AND c.status='published'
       AND (o.kind='course' OR (u.activated_at IS NULL AND i.used_at IS NULL
            AND i.revoked_at IS NULL AND i.expires_at>now() AND o.sealed_token IS NOT NULL))`,
    [job.id, job.lease_id],
  );
  if (!data) return null;
  const invite = job.kind === 'invite';
  const url = new URL(invite ? '/invite' : `/courses/${job.assignment_id}`, origin);
  if (invite) url.searchParams.set('token',unseal(job.sealed_token ?? ''));
  const action = invite ? 'Активировать аккаунт' : 'Открыть курс';
  const rendered=data.body ? renderMailBody(data.body,data.format,data) : null;
  const intro = rendered?.text ?? `Practico: курс «${data.title}», группа «${data.group_name}».`;
  const expiry = invite ? 'Ссылка действует 72 часа с момента создания.' : '';
  return { email:data.email,subject:data.subject ? personalize(data.subject,data) : invite ? 'Приглашение в Practico' : 'Вам открыт курс Practico',url,action,intro,bodyHtml:rendered?.html,expiry,credentials:{login:data.email,temporary:invite ? url.searchParams.get('token')! : undefined} };
}

export function startMailWorker() {
  const host = process.env.SMTP_HOST;
  const from = process.env.MAIL_FROM;
  if (!host || !from) throw new Error('SMTP_HOST and MAIL_FROM are required');
  const secure = process.env.SMTP_SECURE === 'true';
  const requireTLS = process.env.SMTP_REQUIRE_TLS === 'true';
  if (origin.startsWith('https:') && !secure && !requireTLS) throw new Error('SMTP TLS is required on HTTPS');
  const transport = nodemailer.createTransport({
    host, port: Number(process.env.SMTP_PORT ?? 587), secure, requireTLS,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD ?? '' } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000,
  });

  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      await db.query(`UPDATE email_outbox o SET sealed_token=NULL,
        status=CASE WHEN o.status='sent' THEN 'sent' ELSE 'cancelled' END
        FROM invitations i WHERE i.id=o.invitation_id AND o.sealed_token IS NOT NULL
          AND (i.used_at IS NOT NULL OR i.revoked_at IS NOT NULL OR i.expires_at<=now())`);
      await db.query(`UPDATE email_outbox SET sealed_token=NULL,status='cancelled'
        WHERE kind='reset' AND sealed_token IS NOT NULL AND created_at+make_interval(secs=>$1)<=now()`, [passwordResetLifetime]);
      const { rows: [job] } = await db.query<MailJob>(
        `WITH ready AS (
           SELECT id FROM email_outbox
           WHERE (status IN ('queued','failed') AND due_at<=now() AND attempts<5)
              OR (status='sending' AND leased_until<=now())
           ORDER BY due_at,created_at LIMIT 1 FOR UPDATE SKIP LOCKED
         )
         UPDATE email_outbox o SET status='sending',attempts=o.attempts+1,
           lease_id=gen_random_uuid(),leased_until=now()+interval '2 minutes'
         FROM ready WHERE o.id=ready.id RETURNING o.*`,
      );
      if (!job) return;
      const finish = (status: string, error: string | null) => db.query(
        `UPDATE email_outbox SET status=$3, error_code=$4, lease_id=NULL, leased_until=NULL,
           due_at=now()+make_interval(secs=>15 * attempts),
           sent_at=CASE WHEN $3='sent' THEN now() ELSE sent_at END,
           sealed_token=CASE WHEN $3 IN ('sent','cancelled') THEN NULL ELSE sealed_token END
         WHERE id=$1 AND lease_id=$2 AND status='sending'`, [job.id,job.lease_id,status,error],
      );
      try {
        const message = await prepareMail(job);
        if (!message) {
          await finish('cancelled', null);
          return;
        }
        const { email,subject } = message;
        await transport.sendMail({
          from, to:{name:'',address:email}, replyTo:supportEmail, subject:subject.replace(/[\r\n]+/g,' '),
          messageId: `<${job.id}@${new URL(origin).hostname}>`,
          ...renderEnvelope(message,supportEmail),
        }).then(result => {
          if (!result.accepted.length) throw new Error('SMTP rejected recipient');
        });
        await finish('sent', null);
      } catch (error) {
        const responseCode = error && typeof error === 'object' && 'responseCode' in error ? error.responseCode : null;
        const code = typeof responseCode === 'number' && Number.isInteger(responseCode) && responseCode >= 400 && responseCode < 600
          ? `SMTP_${responseCode}` : 'SMTP_ERROR';
        console.error('mail_send_failed', job.id, code);
        await finish('failed', code);
      }
    } catch {
      console.error('mail_worker_error');
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => void tick(), 1000);
  timer.unref();
  void tick();
  return () => { clearInterval(timer); transport.close(); };
}
