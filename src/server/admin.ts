import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { enqueueAccess } from './mail.ts';
import { buildQuiz, quizDraft } from './quiz.ts';
import { FieldError, field, isUuid, localDate, readEmail, readText, readTimezone, youtubeId } from './validation.ts';

export type Group = { id: string; name: string; timezone: string; status: 'active' | 'archived' };
export type Course = { id: string; title: string; description: string; status: 'draft' | 'published' | 'archived' };

export async function listGroups(search: string) {
  return (await db.query<Group>(
    `SELECT * FROM groups WHERE strpos(lower(name),lower($1))>0 OR $1='' ORDER BY created_at DESC,id`, [search],
  )).rows;
}

export async function createGroup(form: FormData) {
  const name = readText(form, 'name', 'Название группы');
  const timezone = readTimezone(field(form, 'timezone').trim());
  return (await db.query<Group>('INSERT INTO groups (name,timezone) VALUES ($1,$2) RETURNING *', [name,timezone])).rows[0];
}

export async function listCourses(published = false) {
  return (await db.query<Course>(
    "SELECT * FROM courses WHERE NOT $1 OR status='published' ORDER BY created_at DESC,id", [published],
  )).rows;
}

export async function createCourse(form: FormData) {
  const title = readText(form, 'title', 'Название курса');
  const description = readText(form, 'description', 'Описание курса', 1800, false);
  return (await db.query<Course>(
    'INSERT INTO courses (title,description) VALUES ($1,$2) RETURNING *', [title, description],
  )).rows[0];
}

export async function getCourse(id: string) {
  const { rows: [course] } = await db.query<Course>('SELECT * FROM courses WHERE id=$1', [id]);
  if (!course) return null;
  const { rows: lessons } = await db.query<{ id: string; title: string; position: number; has_quiz: boolean }>(
    `SELECT l.id,l.position,r.title,jsonb_array_length(r.quiz)>0 AS has_quiz FROM lessons l
     JOIN lesson_revisions r ON r.id=l.published_revision_id WHERE l.course_id=$1 ORDER BY l.position`, [id],
  );
  return { course, lessons };
}

export async function publishLesson(id: string, form: FormData) {
  const title = readText(form, 'title', 'Название урока');
  const video = youtubeId(field(form, 'video').trim());
  const markdown = field(form, 'markdown');
  if (markdown.length > 40000) throw new FieldError('Конспект должен содержать до 40 000 символов.', 'markdown');
  const quiz = buildQuiz(quizDraft(form));
  if (!video && !markdown.trim() && !quiz.length) {
    throw new FieldError('Добавьте видео, конспект или квиз.', 'markdown');
  }
  await transaction(async connection => {
    const { rows: [course] } = await connection.query<Course>('SELECT * FROM courses WHERE id=$1 FOR UPDATE', [id]);
    if (!course || course.status === 'archived') throw new FieldError('Курс недоступен.');
    const { rows: [lesson] } = await connection.query<{ id: string }>(
      `INSERT INTO lessons (course_id,position)
       SELECT $1,COALESCE(max(position),0)+1 FROM lessons WHERE course_id=$1 RETURNING id`, [id],
    );
    const { rows: [revision] } = await connection.query<{ id: string }>(
      `INSERT INTO lesson_revisions (lesson_id,version,title,video_id,markdown,quiz)
       VALUES ($1,1,$2,$3,$4,$5) RETURNING id`, [lesson.id,title,video,markdown,JSON.stringify(quiz)],
    );
    await connection.query('UPDATE lessons SET published_revision_id=$2 WHERE id=$1', [lesson.id,revision.id]);
  });
}

export async function publishCourse(id: string) {
  const result = await db.query(
    `UPDATE courses SET status='published' WHERE id=$1 AND status IN ('draft','published')
     AND EXISTS (SELECT FROM lessons WHERE course_id=$1 AND published_revision_id IS NOT NULL)`, [id],
  );
  if (!result.rowCount) throw new FieldError('Опубликуйте хотя бы один урок перед публикацией курса.');
}

async function lockGroup(connection: PoolClient, id: string) {
  const { rows: [group] } = await connection.query<Group>(
    "SELECT * FROM groups WHERE id=$1 AND status='active' FOR UPDATE", [id],
  );
  if (!group) throw new FieldError('Группа недоступна.');
  return group;
}

export async function assignCourse(groupId: string, courseId: string) {
  if (!isUuid(courseId)) throw new FieldError('Выберите опубликованный курс.', 'course_id');
  return transaction(async connection => {
    await lockGroup(connection, groupId);
    const result = await connection.query<{ id: string; status: string }>(
      `INSERT INTO course_assignments (group_id,course_id)
       SELECT $1,id FROM courses WHERE id=$2 AND status='published'
       ON CONFLICT (group_id,course_id) DO NOTHING RETURNING id,status`, [groupId,courseId],
    );
    if (result.rowCount) return result.rows[0];
    const { rows: [existing] } = await connection.query<{ id: string; status: string }>(
      'SELECT id,status FROM course_assignments WHERE group_id=$1 AND course_id=$2', [groupId,courseId],
    );
    if (!existing) throw new FieldError('Выберите опубликованный курс.', 'course_id');
    return existing;
  });
}

export async function activateAssignment(groupId: string, assignmentId: string) {
  if (!isUuid(assignmentId)) throw new FieldError('Назначение недоступно.');
  return transaction(async connection => {
    await lockGroup(connection, groupId);
    const result = await connection.query(
      `UPDATE course_assignments a SET status='active' FROM courses c
       WHERE a.id=$1 AND a.group_id=$2 AND a.status='draft' AND a.course_id=c.id AND c.status='published'
         AND EXISTS (SELECT FROM lessons l WHERE l.course_id=c.id AND l.published_revision_id IS NOT NULL)`,
      [assignmentId,groupId],
    );
    if (!result.rowCount) {
      const alreadyActive = await connection.query(
        "SELECT FROM course_assignments WHERE id=$1 AND group_id=$2 AND status='active'", [assignmentId,groupId],
      );
      if (alreadyActive.rowCount) return;
      throw new FieldError('Для активации нужен опубликованный курс с уроком.');
    }
    const { rows } = await connection.query<{ user_id: string; grant_id: string }>(
      'SELECT user_id,grant_id FROM group_memberships WHERE group_id=$1 AND revoked_at IS NULL ORDER BY user_id', [groupId],
    );
    for (const member of rows) await enqueueAccess(connection,member.user_id,assignmentId,member.grant_id);
  });
}

export async function addMember(groupId: string, form: FormData) {
  const name = readText(form, 'name', 'Имя участника');
  const email = readEmail(field(form, 'email'));
  await transaction(async connection => {
    await lockGroup(connection, groupId);
    await connection.query(
      `INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING`, [randomUUID(),name,email],
    );
    const { rows: [user] } = await connection.query<{ id: string; role: string }>(
      'SELECT id,role FROM "user" WHERE email=$1 FOR UPDATE', [email],
    );
    if (user.role !== 'student') throw new FieldError('Этот email используется администратором.', 'email');
    const { rows: [membership] } = await connection.query<{ grant_id: string }>(
      `INSERT INTO group_memberships (group_id,user_id) VALUES ($1,$2)
       ON CONFLICT (group_id,user_id) DO UPDATE SET revoked_at=NULL,grant_id=gen_random_uuid(),added_at=now()
       WHERE group_memberships.revoked_at IS NOT NULL RETURNING grant_id`, [groupId,user.id],
    );
    if (!membership) return;
    const { rows: assignments } = await connection.query<{ id: string }>(
      `SELECT a.id FROM course_assignments a JOIN courses c ON c.id=a.course_id
       WHERE a.group_id=$1 AND a.status='active' AND c.status='published' ORDER BY a.created_at,a.id`, [groupId],
    );
    for (const assignment of assignments) await enqueueAccess(connection,user.id,assignment.id,membership.grant_id);
  });
}

export async function revokeMember(groupId: string, userId: string) {
  await transaction(async connection => {
    await lockGroup(connection, groupId);
    await connection.query(
      'UPDATE group_memberships SET revoked_at=now() WHERE group_id=$1 AND user_id=$2 AND revoked_at IS NULL', [groupId,userId],
    );
  });
}

export async function resendInvite(groupId: string, userId: string) {
  await transaction(async connection => {
    await lockGroup(connection, groupId);
    const { rows: [target] } = await connection.query<{ id: string; grant_id: string }>(
      `SELECT a.id,m.grant_id FROM course_assignments a JOIN courses c ON c.id=a.course_id
       JOIN group_memberships m ON m.group_id=a.group_id
       WHERE a.group_id=$1 AND m.user_id=$2 AND m.revoked_at IS NULL AND a.status='active' AND c.status='published'
       ORDER BY a.created_at,a.id LIMIT 1`, [groupId,userId],
    );
    if (!target || !await enqueueAccess(connection,userId,target.id,target.grant_id,true)) {
      throw new FieldError('Новое приглашение доступно участнику с активным курсом до активации аккаунта.');
    }
  });
}

export async function scheduleLesson(groupId: string, form: FormData) {
  const assignmentId = field(form,'assignment_id');
  const lessonId = field(form,'lesson_id');
  if (!isUuid(assignmentId) || !isUuid(lessonId)) throw new FieldError('Урок недоступен.');
  await transaction(async connection => {
    const group = await lockGroup(connection, groupId);
    const date = localDate(field(form,'opens_at'), group.timezone);
    const { rows: [pair] } = await connection.query<{ course_id: string }>(
      `SELECT a.course_id FROM course_assignments a JOIN lessons l ON l.course_id=a.course_id
       WHERE a.id=$1 AND a.group_id=$2 AND l.id=$3`, [assignmentId,groupId,lessonId],
    );
    if (!pair) throw new FieldError('Урок недоступен.');
    if (!date) {
      await connection.query('DELETE FROM lesson_releases WHERE assignment_id=$1 AND lesson_id=$2', [assignmentId,lessonId]);
      return;
    }
    await connection.query(
      `INSERT INTO lesson_releases (assignment_id,lesson_id,course_id,opens_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (assignment_id,lesson_id) DO UPDATE SET opens_at=EXCLUDED.opens_at`,
      [assignmentId,lessonId,pair.course_id,date],
    );
  });
}

export async function getGroup(id: string) {
  const { rows: [group] } = await db.query<Group>('SELECT * FROM groups WHERE id=$1', [id]);
  if (!group) return null;
  const [assignments, members, lessons, attempts] = await Promise.all([
    db.query<{ id: string; course_id: string; title: string; status: 'draft' | 'active' | 'archived' }>(
      `SELECT a.id,a.course_id,c.title,a.status FROM course_assignments a JOIN courses c ON c.id=a.course_id
       WHERE a.group_id=$1 ORDER BY a.created_at,a.id`, [id],
    ),
    db.query<{ id: string; name: string; email: string; activated_at: Date | null; revoked_at: Date | null; mail_status: string | null }>(
      `SELECT u.id,u.name,u.email,u.activated_at,m.revoked_at,o.status AS mail_status
       FROM group_memberships m JOIN "user" u ON u.id=m.user_id
       LEFT JOIN LATERAL (
         SELECT o.status FROM email_outbox o JOIN course_assignments a ON a.id=o.assignment_id
         WHERE o.user_id=u.id AND a.group_id=m.group_id ORDER BY o.created_at DESC,o.id LIMIT 1
       ) o ON true WHERE m.group_id=$1 ORDER BY m.added_at,u.id`, [id],
    ),
    db.query<{ assignment_id: string; id: string; title: string; opens_at: Date | null }>(
      `SELECT a.id AS assignment_id,l.id,r.title,s.opens_at FROM course_assignments a
        JOIN lessons l ON l.course_id=a.course_id JOIN lesson_revisions r ON r.id=l.published_revision_id
        LEFT JOIN lesson_releases s ON s.assignment_id=a.id AND s.lesson_id=l.id
        WHERE a.group_id=$1 ORDER BY l.position`, [id],
    ),
    db.query<{ user_id: string; title: string; course_title: string; score: number; maximum: number; submitted_at: Date }>(
      `SELECT q.user_id,r.title,c.title AS course_title,q.score,q.maximum,q.submitted_at FROM quiz_attempts q
        JOIN course_assignments a ON a.id=q.assignment_id JOIN lesson_revisions r ON r.id=q.revision_id
        JOIN courses c ON c.id=a.course_id WHERE a.group_id=$1 ORDER BY q.submitted_at DESC,q.id`, [id],
    ),
  ]);
  return { group, assignments: assignments.rows, members: members.rows, lessons: lessons.rows, attempts: attempts.rows };
}
