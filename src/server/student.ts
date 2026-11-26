import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { gradeQuiz, publicQuiz, type QuizQuestion } from './quiz.ts';
import type { NotesFormat } from './notes.ts';
import type { Meeting } from './meetings.ts';
import type { LessonView } from './lesson-views.ts';
import { FieldError, isUuid } from './validation.ts';

export type Assignment = {
  id: string; course_id: string; title: string; description: string; group_id: string; timezone: string; consultation_limit: number; has_bookings: boolean;
};
export type LessonRow = {
  id: string; position: number; title: string; opens_at: Date | null; is_open: boolean;
  completed_at: Date | null; visited_at: Date | null;
  revision_id: string; materials: LessonView[]; done_materials: LessonView[];
};
type Lesson = {
  revision_id: string; course_id: string; title: string; video_id: string | null; notes: string; notes_format: NotesFormat; quiz: QuizQuestion[];
};
type Attempt = {
  id: string; revision_id: string; version: number; answers: Record<string, string>; score: number; maximum: number;
  quiz: QuizQuestion[];
};

const authorized = `FROM course_assignments a JOIN courses c ON c.id=a.course_id
  JOIN groups g ON g.id=a.group_id JOIN group_memberships m ON m.group_id=g.id`;
const active = `m.user_id=$1 AND m.revoked_at IS NULL AND a.status='active'
  AND g.status='active' AND c.status='published'`;
const heading = `a.id,a.course_id,c.title,c.description,g.id AS group_id,g.timezone,m.consultation_limit,
  EXISTS (SELECT 1 FROM consultation_bookings b WHERE b.group_id=g.id AND b.user_id=m.user_id) AS has_bookings`;

// A personal booking belongs to the group and is visible only to the person who booked it.
const meetingSource = `SELECT e.id,e.title,e.starts_at,e.ends_at,e.zoom_url,e.lesson_id,e.cancelled_at,
    a.id AS assignment_id,g.timezone,c.title AS course_title,false AS personal
    ${authorized} JOIN course_meetings e ON e.assignment_id=a.id WHERE ${active} AND e.cancelled_at IS NULL
  UNION ALL
  SELECT b.id,'Индивидуальная консультация',s.starts_at,s.ends_at,s.zoom_url,NULL,NULL,
    a.id,g.timezone,c.title,true
    ${authorized} JOIN consultation_bookings b ON b.group_id=g.id AND b.user_id=m.user_id
    JOIN consultation_slots s ON s.id=b.slot_id WHERE ${active} AND b.cancelled_at IS NULL AND s.closed_at IS NULL`;

export async function courseMeetings(userId: string, assignmentId: string, options: { upcoming?: boolean; lessonId?: string } = {}) {
  return (await db.query<Meeting & { in_progress:boolean }>(
    `SELECT e.*, (e.starts_at<=now() AND e.ends_at>now()) AS in_progress FROM (${meetingSource}) e
     WHERE e.assignment_id=$2 AND ($3::uuid IS NULL OR (NOT e.personal AND (e.lesson_id IS NULL OR e.lesson_id=$3)))
       ${options.upcoming ? 'AND e.ends_at>now()' : ''}
     ORDER BY CASE WHEN e.lesson_id=$3 THEN 0 ELSE 1 END,e.starts_at,e.id ${options.upcoming ? 'LIMIT 1' : ''}`,
    [userId,assignmentId,options.lessonId ?? null],
  )).rows;
}

export async function myCourses(userId: string) {
  return (await db.query<Assignment>(
    `SELECT ${heading} ${authorized} WHERE ${active} ORDER BY a.created_at,a.id`, [userId],
  )).rows;
}

export async function upcomingStudentMeetings(userId: string) {
  return (await db.query<Meeting & { in_progress:boolean; timezone:string; course_title:string }>(
    `SELECT * FROM (SELECT DISTINCT ON (id) e.*,starts_at<=now() AS in_progress FROM (${meetingSource}) e
       WHERE ends_at>now() ORDER BY id,assignment_id) upcoming ORDER BY starts_at,id LIMIT 3`, [userId],
  )).rows;
}

export async function studentAssignment(userId: string, assignmentId: string, connection?: PoolClient) {
  const { rows: [assignment] } = await (connection ?? db).query<Assignment>(
    `SELECT ${heading} ${authorized} WHERE ${active} AND a.id=$2
     ${connection ? 'FOR UPDATE OF m FOR SHARE OF g,a,c' : ''}`, [userId,assignmentId],
  );
  return assignment;
}

export async function program(userId: string, assignmentId: string) {
  const assignment = await studentAssignment(userId,assignmentId);
  if (!assignment) return null;
  const lessons = (await db.query<LessonRow>(
    `SELECT l.id,l.position,r.title,s.opens_at,(s.opens_at IS NULL OR s.opens_at<=now()) AS is_open,
        r.id AS revision_id, p.completed_at,p.visited_at,
        array_remove(ARRAY[CASE WHEN r.video_id IS NOT NULL THEN 'video' END,
          CASE WHEN btrim(r.notes)<>'' THEN 'notes' END, CASE WHEN jsonb_array_length(r.quiz)>0 THEN 'quiz' END], NULL) AS materials,
        array_remove(ARRAY[CASE WHEN p.video_done THEN 'video' END, CASE WHEN p.notes_done THEN 'notes' END,
          CASE WHEN EXISTS (SELECT 1 FROM quiz_attempts q WHERE q.user_id=$1 AND q.assignment_id=a.id AND q.lesson_id=l.id)
            THEN 'quiz' END], NULL) AS done_materials ${authorized}
     JOIN lessons l ON l.course_id=c.id JOIN lesson_revisions r ON r.id=l.published_revision_id
     LEFT JOIN lesson_releases s ON s.assignment_id=a.id AND s.lesson_id=l.id
     LEFT JOIN lesson_progress p ON p.assignment_id=a.id AND p.lesson_id=l.id AND p.user_id=$1
     WHERE ${active} AND a.id=$2 ORDER BY l.position`, [userId,assignmentId],
  )).rows;
  const available = lessons.filter(lesson => lesson.is_open && !lesson.completed_at);
  const next = available.filter(lesson => lesson.visited_at)
    .sort((a,b) => b.visited_at!.getTime() - a.visited_at!.getTime())[0] ?? available[0];
  const upcoming = lessons.filter(lesson => !lesson.is_open && lesson.opens_at)
    .sort((a,b) => a.opens_at!.getTime() - b.opens_at!.getTime())[0];
  return { assignment, lessons, next, upcoming, completed: lessons.filter(lesson => lesson.completed_at).length };
}

async function readLesson(userId: string, assignmentId: string, lessonId: string, connection?: PoolClient) {
  const { rows: [lesson] } = await (connection ?? db).query<Lesson>(
    `SELECT r.id AS revision_id,c.id AS course_id,r.title,r.video_id,r.notes,r.notes_format,r.quiz ${authorized}
     JOIN lessons l ON l.course_id=c.id JOIN lesson_revisions r ON r.id=l.published_revision_id
     LEFT JOIN lesson_releases s ON s.assignment_id=a.id AND s.lesson_id=l.id
     WHERE ${active} AND a.id=$2 AND l.id=$3 AND (s.opens_at IS NULL OR s.opens_at<=now())
     ${connection ? 'FOR SHARE OF a,c,g,m,l' : ''}`, [userId,assignmentId,lessonId],
  );
  return lesson ?? null;
}

export async function getLesson(userId: string, assignmentId: string, lessonId: string) {
  const lesson = await readLesson(userId,assignmentId,lessonId);
  if (!lesson) return null;
  const { quiz, ...content } = lesson;
  return { ...content, quiz: publicQuiz(quiz) };
}

export async function visitLesson(userId: string, assignmentId: string, lessonId: string, complete: boolean) {
  return transaction(async connection => {
    const lesson = await readLesson(userId,assignmentId,lessonId,connection);
    if (!lesson || (complete && lesson.quiz.length)) return false;
    if (complete) {
      await connection.query(
        `INSERT INTO lesson_progress (user_id,assignment_id,lesson_id,course_id,completed_at,video_done,notes_done)
         VALUES ($1,$2,$3,$4,now(),$5,$6) ON CONFLICT (user_id,assignment_id,lesson_id) DO UPDATE
         SET completed_at=COALESCE(lesson_progress.completed_at,EXCLUDED.completed_at),
             video_done=EXCLUDED.video_done, notes_done=EXCLUDED.notes_done`,
        [userId,assignmentId,lessonId,lesson.course_id,Boolean(lesson.video_id),Boolean(lesson.notes.trim())],
      );
    } else {
      await connection.query(
        `INSERT INTO lesson_progress (user_id,assignment_id,lesson_id,course_id)
         VALUES ($1,$2,$3,$4) ON CONFLICT (user_id,assignment_id,lesson_id) DO UPDATE SET visited_at=now()`,
        [userId,assignmentId,lessonId,lesson.course_id],
      );
    }
    return true;
  });
}

export async function setMaterialDone(userId: string, assignmentId: string, lessonId: string, revision: string, material: 'video'|'notes', done: boolean) {
  return transaction(async connection => {
    const lesson = await readLesson(userId,assignmentId,lessonId,connection);
    if (!lesson) return 'unavailable';
    if (lesson.revision_id !== revision) return 'updated';
    if (!(material === 'video' ? lesson.video_id : lesson.notes.trim())) return 'unavailable';
    const column = material === 'video' ? 'video_done' : 'notes_done';
    await connection.query(
      `INSERT INTO lesson_progress (user_id,assignment_id,lesson_id,course_id,${column})
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (user_id,assignment_id,lesson_id) DO UPDATE
       SET ${column}=EXCLUDED.${column}, visited_at=now()`, [userId,assignmentId,lessonId,lesson.course_id,done],
    );
    if (!lesson.quiz.length) {
      await connection.query(
        `UPDATE lesson_progress p SET completed_at=CASE
           WHEN ($4 OR video_done) AND ($5 OR notes_done) THEN COALESCE(completed_at,now())
           WHEN EXISTS (SELECT 1 FROM quiz_attempts q WHERE (q.user_id,q.assignment_id,q.lesson_id)=(p.user_id,p.assignment_id,p.lesson_id)) THEN completed_at
           ELSE NULL END
         WHERE user_id=$1 AND assignment_id=$2 AND lesson_id=$3`,
        [userId,assignmentId,lessonId,!lesson.video_id,!lesson.notes.trim()],
      );
    }
    return 'saved';
  });
}

export async function submitQuiz(
  userId: string, assignmentId: string, lessonId: string, revision: string, submission: string, answers: Record<string,string>,
) {
  if (!isUuid(revision) || !isUuid(submission)) throw new FieldError('Откройте урок заново и повторите сдачу.', 'answers');
  return transaction(async connection => {
    const lesson = await readLesson(userId,assignmentId,lessonId,connection);
    if (!lesson) return null;
    const ids = [userId,assignmentId,lessonId,submission];
    const result = () => connection.query<{ id: string }>(
      'SELECT id FROM quiz_attempts WHERE user_id=$1 AND assignment_id=$2 AND lesson_id=$3 AND submission_id=$4', ids,
    );
    const { rows: [saved] } = await result();
    if (saved) return saved.id;
    if (lesson.revision_id !== revision) throw new FieldError('Урок обновился. Ответьте на вопросы текущей редакции.', 'revision_id');
    const score = gradeQuiz(lesson.quiz,answers);
    const { rows: [attempt] } = await connection.query<{ id: string }>(
      `INSERT INTO quiz_attempts (user_id,assignment_id,lesson_id,submission_id,course_id,revision_id,answers,score,maximum)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (user_id,assignment_id,lesson_id,submission_id)
       DO NOTHING RETURNING id`, [...ids,lesson.course_id,revision,JSON.stringify(answers),score,lesson.quiz.length],
    );
    if (!attempt) return (await result()).rows[0].id;
    await connection.query(
      `INSERT INTO lesson_progress (user_id,assignment_id,lesson_id,course_id,completed_at)
       VALUES ($1,$2,$3,$4,now()) ON CONFLICT (user_id,assignment_id,lesson_id) DO UPDATE
       SET completed_at=COALESCE(lesson_progress.completed_at,EXCLUDED.completed_at)`,
      [userId,assignmentId,lessonId,lesson.course_id],
    );
    return attempt.id;
  });
}

export async function getResult(userId: string, assignmentId: string, lessonId: string, attemptId: string) {
  if (!isUuid(attemptId)) return null;
  const { rows: [attempt] } = await db.query<Attempt>(
    `SELECT q.id,q.score,q.maximum,q.answers,q.revision_id,r.version,r.quiz ${authorized}
     JOIN lessons l ON l.course_id=c.id AND l.published_revision_id IS NOT NULL
     LEFT JOIN lesson_releases s ON s.assignment_id=a.id AND s.lesson_id=l.id
     JOIN quiz_attempts q ON q.assignment_id=a.id AND q.user_id=m.user_id AND q.lesson_id=l.id
     JOIN lesson_revisions r ON r.id=q.revision_id
     WHERE ${active} AND a.id=$2 AND l.id=$3 AND q.id=$4 AND (s.opens_at IS NULL OR s.opens_at<=now())`,
    [userId,assignmentId,lessonId,attemptId],
  );
  if (!attempt) return null;
  return { score: attempt.score, maximum: attempt.maximum, version: attempt.version, items: attempt.quiz.map(question => ({
    prompt: question.prompt, correct: attempt.answers[question.id] === question.correctId,
    correctText: question.options.find(option => option.id === question.correctId)?.text,
    explanation: question.explanation,
  })) };
}
