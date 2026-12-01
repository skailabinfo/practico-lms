import { createHash } from 'node:crypto';
import { db } from './db.ts';
import { managedRouteCourse } from './course-settings.ts';
import { FieldError } from './validation.ts';
import { themePreferencePath } from '../lib/appearance.ts';

export function safeTarget(target: string | null | undefined) {
  if (target===themePreferencePath) return target;
  const student = /^\/courses(?:\/[a-f0-9-]+(?:\/calendar|\/consultations|\/feedback(?:\/[a-f0-9-]{36})?|\/(?:homework|tests)(?:\/[a-f0-9-]+)?|\/(?:lessons|workshops|files)\/[a-f0-9-]+)?)?$/i;
  const review = /^\/admin\/courses\/[a-f0-9-]+\/lessons\/[a-f0-9-]+\/preview$/i;
  const participant = /^\/admin\/participants(?:\/[a-f0-9-]{36}(?:\?(?:(?:group|selected)=[a-f0-9-]{36}(?:&directory=(?:none|[a-f0-9-]{36}))?|directory=(?:none|[a-f0-9-]{36})))?)?$/i;
  if (target && /^\/admin\/groups(?:\/(?:participants(?:\/enroll)?(?:\?group=(?:none|[a-f0-9-]{36}))?|[a-f0-9-]{36}))?$/i.test(target)) return target;
  const teaching = /^\/teacher(?:\/profile|\/schedule(?:\?view=archive)?|\/[a-f0-9-]+(?:\/consultations|\/[a-f0-9-]+|\/students(?:\/[a-f0-9-]+)?)?)?$/i;
  const tests = /^\/manage-tests\/[a-f0-9-]+(?:\/(?:[a-f0-9-]+|new))?$/i;
  const releases = /^\/manage-releases\/(?:course|group)\/[a-f0-9-]{36}$/i;
  const surveys = /^\/admin\/feedback(?:\/surveys\/(?:new|[a-f0-9-]{36}))?$/i;
  const adminAccess = /^\/admin\/(?:appearance|api-keys|team\/[a-f0-9-]+|courses\/[a-f0-9-]+\/(?:tests|appearance|homework(?:\/[a-f0-9-]+)?))$/i;
  const file = /^\/homework-files\/[a-f0-9-]{36}$/i;
  return target && (managedRouteCourse(target) || surveys.test(target) || target==='/teacher/feedback' || teaching.test(target) || tests.test(target) || releases.test(target) || adminAccess.test(target) || file.test(target) || participant.test(target) || ['/admin/profile','/admin/profile?tab=integrations','/teacher/profile?tab=integrations','/admin/team','/admin/mail','/courses/password','/courses/assistant'].includes(target) || student.test(target) || review.test(target)) ? target : '/courses';
}

export function inaccessible() {
  return new Response('Страница недоступна.', { status:404, headers:{ 'Content-Type':'text/plain; charset=utf-8' } });
}

export function seeOther(path: string, cookies: string[] = []) {
  const headers = new Headers({ location: path });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status:303, headers });
}

export type FormIssue = { message: string; field?: string };
export async function runForm(run: () => Promise<Response|null>, failed: (issue: FormIssue) => void) {
  try { return await run(); }
  catch (error) {
    if (error instanceof FieldError) {
      failed({ message:error.message, field:error.field });
      return null;
    }
    throw error;
  }
}

export async function limitAction(type: string, ip: string, email = '') {
  const key = createHash('sha256').update(`${type}:${ip}:${email}`).digest('hex');
  const { rows: [{ hits }] } = await db.query<{ hits: number }>(
    `INSERT INTO action_limits (key,hits,expires_at) VALUES ($1,1,now()+interval '15 minutes')
     ON CONFLICT (key) DO UPDATE
     SET hits=CASE WHEN action_limits.expires_at<=now() THEN 1 ELSE action_limits.hits+1 END,
       expires_at=CASE WHEN action_limits.expires_at<=now() THEN EXCLUDED.expires_at ELSE action_limits.expires_at END
     RETURNING hits`, [key],
  );
  if (hits > 15) throw new FieldError('Слишком много попыток. Попробуйте через 15 минут.');
}
