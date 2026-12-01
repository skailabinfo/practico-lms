import { db } from './db.ts';
import { completedForGroup, countsTowardsProgress, groupMaterialJoin } from './group-materials.ts';
import { groupBookingHistory } from './consultations.ts';

export interface Participant { id:string; name:string; email:string; activated_at:Date|null }

export const deliveryLabels:Record<string,string> = {
  queued:'В очереди', sending:'Отправляется', failed:'Ошибка отправки',
  sent:'Передано почтовому серверу', cancelled:'Отменено',
};

export function accessLabel(activated:Date|null, revoked:Date|null = null) {
  return revoked ? 'Доступ отозван' : activated ? 'Аккаунт активирован' : 'Ожидает активации';
}

export async function groupMembers(groupId:string,userId:string|null=null) {
  const {rows}=await db.query<{ id: string; name: string; email: string; activated_at: Date | null; revoked_at: Date | null; consultation_limit:number; mail_status: string | null; retry_at: Date | null }>(
      `SELECT u.id,u.name,u.email,u.activated_at,m.revoked_at,m.consultation_limit,o.status AS mail_status,
              CASE WHEN o.status='failed' AND o.attempts<5 THEN o.due_at END AS retry_at
       FROM group_memberships m JOIN "user" u ON u.id=m.user_id
       LEFT JOIN LATERAL (
         SELECT o.status,o.attempts,o.due_at FROM email_outbox o JOIN course_assignments a ON a.id=o.assignment_id
         WHERE o.user_id=u.id AND a.group_id=m.group_id ORDER BY o.created_at DESC,o.id LIMIT 1
       ) o ON true WHERE m.group_id=$1 AND ($2::text IS NULL OR u.id=$2) ORDER BY lower(u.name),u.email,u.id`, [groupId,userId],
  );
  return rows;
}

export async function participantDirectory() {
  return (await db.query<Participant & {groups:{id:string;name:string}[]}>(
    `SELECT u.id,u.name,u.email,u.activated_at,
       COALESCE((SELECT json_agg(json_build_object('id',g.id,'name',g.name) ORDER BY lower(g.name),g.id)
         FROM group_memberships m JOIN groups g ON g.id=m.group_id
         WHERE m.user_id=u.id AND m.revoked_at IS NULL AND g.status='active'),'[]'::json) AS groups
     FROM "user" u WHERE u.role='student' ORDER BY lower(u.name),u.email,u.id`,
  )).rows;
}

export async function getParticipant(userId:string) {
  const {rows:[person]}=await db.query<Participant>(
    `SELECT id,name,email,activated_at FROM "user" WHERE role='student' AND id=$1`,[userId],
  );
  if (!person) return null;
  const {rows}=await db.query<{id:string;name:string;status:string;enrolled:boolean;revoked_at:Date|null;has_active:boolean}>(
    `SELECT g.id,g.name,g.status,m.user_id IS NOT NULL AS enrolled,m.revoked_at,
      m.user_id IS NOT NULL AND EXISTS(SELECT FROM course_assignments a JOIN courses c ON c.id=a.course_id
      WHERE a.group_id=g.id AND membership_includes_assignment(m,a.id) AND a.status='active' AND c.status='published') AS has_active
     FROM groups g LEFT JOIN group_memberships m ON m.group_id=g.id AND m.user_id=$1
     WHERE g.status='active' OR m.user_id IS NOT NULL
     ORDER BY (m.user_id IS NOT NULL AND m.revoked_at IS NULL AND g.status='active') DESC,lower(g.name),g.id`,[userId],
  );
  return {person,groups:rows.filter(g=>g.enrolled),availableGroups:rows.filter(g=>g.status==='active' && (!g.enrolled || g.revoked_at))};
}

export async function participantLearning(groupId:string,userId:string) {
  const [progress,attempts,visits]=await Promise.all([
    db.query<{ user_id: string; course_title: string; total: number; completed: number; last_activity: Date | null }>(
      `SELECT m.user_id,c.title AS course_title,count(l.id) FILTER (WHERE ${countsTowardsProgress})::int AS total,
              count(${completedForGroup}) FILTER (WHERE ${countsTowardsProgress})::int AS completed,
              max(GREATEST(p.visited_at,p.completed_at,q.last_attempt)) AS last_activity
       FROM group_memberships m JOIN course_assignments a ON a.group_id=m.group_id AND membership_includes_assignment(m,a.id) AND a.status='active'
       JOIN courses c ON c.id=a.course_id
       LEFT JOIN lessons l ON l.course_id=c.id AND l.published_revision_id IS NOT NULL
       LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id ${groupMaterialJoin}
       LEFT JOIN lesson_progress p ON p.user_id=m.user_id AND p.assignment_id=a.id AND p.lesson_id=l.id
       LEFT JOIN LATERAL (
         SELECT max(submitted_at) AS last_attempt FROM quiz_attempts WHERE assignment_id=a.id AND user_id=m.user_id
       ) q ON true
       WHERE m.group_id=$1 AND m.user_id=$2 GROUP BY m.user_id,a.id,c.title ORDER BY a.created_at,a.id`, [groupId,userId],
    ),
    db.query<{ user_id: string; title: string; course_title: string; version: number; score: number; maximum: number; needs_review:boolean; submitted_at: Date }>(
      `SELECT q.user_id,r.title,c.title AS course_title,r.version,q.score,q.maximum,q.needs_review,q.submitted_at FROM quiz_attempts q
        JOIN course_assignments a ON a.id=q.assignment_id JOIN lesson_revisions r ON r.id=q.revision_id
        JOIN courses c ON c.id=a.course_id WHERE a.group_id=$1 AND q.user_id=$2 ORDER BY q.submitted_at DESC,q.id`, [groupId,userId],
    ),
    groupBookingHistory(groupId,userId),
  ]);
  return {courses:progress.rows,attempts:attempts.rows,visits};
}
