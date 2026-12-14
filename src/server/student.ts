import type { LessonResources } from '../lib/program-files.ts';
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { groupMaterialJoin, notesAccess as notesEnabled, quizAccess as quizzesEnabled, partialMaterials, completedForGroup, countsTowardsProgress } from './group-materials.ts';
import { homeworkAccess } from './homework-access.ts';
import { gradeQuiz, manualQuestion, type ManualMarks, publicQuiz, quizMaximum, quizReview, type QuizAnswers, type QuizQuestion } from './quiz.ts';
import type { NotesFormat } from './notes.ts';
import { consultationZoomUrl, type Meeting } from './meetings.ts';
import type { LessonView } from './lesson-views.ts';
import { FieldError, isUuid } from './validation.ts';

export type Assignment = {
  calendar_timezone:string;
  program_order:string[];
  id: string; course_id: string; title: string; description: string; group_id: string; group_name: string; consultation_limit: number; has_consultation_access: boolean; homework_enabled: boolean; tests_enabled: boolean;
};
export type CourseOption = { id: string; course_id:string; title: string; group_name: string };
type StudentCourseChoice = { courseId: string; title: string; assignments: CourseOption[] };
export type LessonRow = {
  resources:LessonResources;
  program_order:string[];
  is_open:boolean; opens_at:Date|null; release_mode:'all'|'scheduled'|'manual';
  id: string; position: number; title: string;
  completed_at: Date | null; visited_at: Date | null;
  revision_id: string; counts_towards_progress:boolean; notes_enabled:boolean; quizzes_enabled:boolean; materials: LessonView[]; done_materials: LessonView[];
};
type Lesson = {
  resources:LessonResources;
  revision_id: string; course_id: string; title: string; video_id: string | null; notes: string; notes_format: NotesFormat; quiz: QuizQuestion[]; partial_materials:boolean;
};
type Attempt = {
  id: string; revision_id: string; version: number; answers: QuizAnswers; score: number; maximum: number; needs_review:boolean; manual_marks:ManualMarks;
  quiz: QuizQuestion[];
};

const authorized = `FROM course_assignments a JOIN courses c ON c.id=a.course_id
  JOIN groups g ON g.id=a.group_id JOIN group_memberships m ON m.group_id=g.id`;
const releaseJoin = 'JOIN lesson_release_access release ON release.assignment_id=a.id AND release.lesson_id=l.id';
const active = `m.user_id=$1 AND m.revoked_at IS NULL AND membership_includes_assignment(m,a.id) AND a.status='active'
  AND g.status='active' AND c.status='published'`;
const consultationAccess = 'c.consultations_enabled AND a.consultations_enabled AND m.consultation_limit > 0';
const heading = `a.calendar_timezone,a.id,a.course_id,c.title,c.description,c.program_order,g.id AS group_id,g.name AS group_name,m.consultation_limit,c.tests_enabled,
  (${consultationAccess}) AS has_consultation_access, ${homeworkAccess} AS homework_enabled`;

// A personal booking belongs to the group and is visible only to the person who booked it.
const meetingSource = `SELECT e.id,e.title,e.starts_at,e.ends_at,e.zoom_url,e.lesson_id,e.cancelled_at,
    a.calendar_timezone,a.id AS assignment_id,c.title AS course_title,false AS personal,NULL::text AS host_name
    ${authorized} JOIN course_meetings e ON e.assignment_id=a.id WHERE ${active} AND e.cancelled_at IS NULL
  UNION ALL
  SELECT b.id,'Индивидуальная консультация',s.starts_at,s.ends_at,${consultationZoomUrl},NULL,NULL,
    a.calendar_timezone,a.id,c.title,true,h.name
    ${authorized} JOIN consultation_bookings b ON b.group_id=g.id AND b.user_id=m.user_id
    JOIN consultation_slots s ON s.id=b.slot_id JOIN "user" h ON h.id=s.host_id
    WHERE ${active} AND ${consultationAccess} AND b.cancelled_at IS NULL AND s.closed_at IS NULL`;

export type StudentMeeting = Meeting & { calendar_timezone:string; in_progress:boolean; has_ended:boolean; assignment_id:string; personal:boolean; host_name:string|null };

export async function courseMeetings(userId: string, assignmentId: string, options: { lessonId?: string } = {}) {
  return (await db.query<StudentMeeting>(
    `SELECT e.*, (e.starts_at<=now() AND e.ends_at>now()) AS in_progress, e.ends_at<=now() AS has_ended FROM (${meetingSource}) e
     WHERE e.assignment_id=$2 AND ($3::uuid IS NULL OR e.lesson_id=$3)
     ORDER BY e.starts_at,e.id`,
    [userId,assignmentId,options.lessonId ?? null],
  )).rows;
}

export async function myCourses(userId: string) {
  return (await db.query<CourseOption>(
    `SELECT a.id,a.course_id,c.title,g.name AS group_name ${authorized} WHERE ${active} ORDER BY a.created_at,a.id`, [userId],
  )).rows;
}

export async function myCourseChoices(userId: string): Promise<StudentCourseChoice[]> {
  const assignments = await myCourses(userId);
  return Array.from(Map.groupBy(assignments, option => option.course_id), ([courseId, options]) => ({
    courseId, title: options[0].title, assignments: options,
  }));
}

export function soleCourseAssignment(choices: StudentCourseChoice[], preferredId?: string) {
  if (choices.length !== 1) return undefined;
  const { assignments } = choices[0];
  return assignments.find(option => option.id === preferredId) ?? assignments[0];
}

export async function studentAssignment(userId: string, assignmentId: string, connection?: PoolClient) {
  const { rows: [assignment] } = await (connection ?? db).query<Assignment>(
    `SELECT ${heading} ${authorized} WHERE ${active} AND a.id=$2
     ${connection ? 'FOR UPDATE OF m FOR SHARE OF g,a,c' : ''}`, [userId,assignmentId],
  );
  return assignment;
}

export async function courseLessons(userId: string, assignmentId: string) {
  return (await db.query<LessonRow>(
    `SELECT l.id,l.position,l.program_order,r.title,CASE WHEN release.is_open THEN r.resources ELSE '{}'::jsonb END AS resources,release.is_open,release.opens_at,release.mode AS release_mode,
        r.id AS revision_id, ${notesEnabled} AS notes_enabled, ${quizzesEnabled} AS quizzes_enabled,
        ${completedForGroup} AS completed_at,${countsTowardsProgress} AS counts_towards_progress,p.visited_at,
        array_remove(ARRAY[CASE WHEN r.video_id IS NOT NULL THEN 'video' END,
          CASE WHEN ${notesEnabled} AND btrim(r.notes)<>'' THEN 'notes' END, CASE WHEN ${quizzesEnabled} AND jsonb_array_length(r.quiz)>0 THEN 'quiz' END], NULL) AS materials,
        array_remove(ARRAY[CASE WHEN p.video_done THEN 'video' END, CASE WHEN ${notesEnabled} AND p.notes_done THEN 'notes' END,
          CASE WHEN ${quizzesEnabled} AND EXISTS (SELECT 1 FROM quiz_attempts q WHERE q.user_id=$1 AND q.assignment_id=a.id AND q.lesson_id=l.id AND NOT q.needs_review)
            THEN 'quiz' END], NULL) AS done_materials ${authorized}
     JOIN lessons l ON l.course_id=c.id JOIN lesson_revisions r ON r.id=l.published_revision_id ${groupMaterialJoin} ${releaseJoin}
     LEFT JOIN lesson_progress p ON p.assignment_id=a.id AND p.lesson_id=l.id AND p.user_id=$1
     WHERE ${active} AND a.id=$2 ORDER BY l.position`, [userId,assignmentId],
  )).rows;
}

export async function program(userId: string, assignmentId: string) {
  const assignment = await studentAssignment(userId,assignmentId);
  if (!assignment) return null;
  const lessons = await courseLessons(userId,assignmentId);
  const available = lessons.filter(lesson => lesson.is_open && !lesson.completed_at && (lesson.materials.length > 0 || lesson.resources.files?.length));
  const next = available.filter(lesson => lesson.visited_at)
    .sort((a,b) => b.visited_at!.getTime() - a.visited_at!.getTime())[0] ?? available[0];
  const counted = lessons.filter(lesson => lesson.counts_towards_progress);
  return { assignment, lessons, next, total: counted.length, completed: counted.filter(lesson => lesson.completed_at).length };
}

async function readLesson(userId: string, assignmentId: string, lessonId: string, connection?: PoolClient) {
  // Read group overrides in a fresh snapshot after a concurrent settings save.
  if (connection) await connection.query(
    'SELECT a.id FROM courses c JOIN course_assignments a ON a.course_id=c.id WHERE a.id=$1 FOR SHARE OF c,a',[assignmentId],
  );
  const { rows: [lesson] } = await (connection ?? db).query<Lesson>(
    `SELECT r.id AS revision_id,c.id AS course_id,r.title,r.video_id,r.resources,
       CASE WHEN ${notesEnabled} THEN r.notes ELSE '' END AS notes,r.notes_format,
       CASE WHEN ${quizzesEnabled} THEN r.quiz ELSE '[]'::jsonb END AS quiz,${partialMaterials} AS partial_materials ${authorized}
     JOIN lessons l ON l.course_id=c.id JOIN lesson_revisions r ON r.id=l.published_revision_id ${groupMaterialJoin} ${releaseJoin}
     WHERE ${active} AND release.is_open AND a.id=$2 AND l.id=$3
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

export async function studentProgramFile(userId:string,assignmentId:string,fileId:string) {
  return (await db.query<{name:string;contents:Buffer}>(`SELECT f.name,f.contents ${authorized}
    JOIN program_files f ON f.course_id=c.id LEFT JOIN lessons l ON l.id=f.lesson_id
    LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id
    LEFT JOIN lesson_release_access access ON access.assignment_id=a.id AND access.lesson_id=l.id
    WHERE ${active} AND a.id=$2 AND f.id=$3 AND (f.lesson_id IS NULL OR
      (access.is_open AND (r.resources->'files') @> jsonb_build_array(jsonb_build_object('id',f.id))))`,[userId,assignmentId,fileId])).rows[0];
}

export async function visitLesson(userId: string, assignmentId: string, lessonId: string, complete: boolean) {
  return transaction(async connection => {
    const lesson = await readLesson(userId,assignmentId,lessonId,connection);
    if (!lesson || (complete && (lesson.quiz.length || (!lesson.video_id && !lesson.notes.trim() && !lesson.resources.files?.length)))) return false;
    if (complete) {
      await connection.query(
        `INSERT INTO lesson_progress (user_id,assignment_id,lesson_id,course_id,completed_at,video_done,notes_done,files_done)
         VALUES ($1,$2,$3,$4,CASE WHEN $7 THEN NULL ELSE now() END,$5,$6,$8) ON CONFLICT (user_id,assignment_id,lesson_id) DO UPDATE
         SET completed_at=COALESCE(lesson_progress.completed_at,EXCLUDED.completed_at),
             video_done=lesson_progress.video_done OR EXCLUDED.video_done, notes_done=lesson_progress.notes_done OR EXCLUDED.notes_done,
             files_done=lesson_progress.files_done OR EXCLUDED.files_done, visited_at=now()`,
        [userId,assignmentId,lessonId,lesson.course_id,Boolean(lesson.video_id),Boolean(lesson.notes.trim()),lesson.partial_materials,Boolean(lesson.resources.files?.length)],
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
    if (!lesson.quiz.length && !lesson.partial_materials) {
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
  userId: string, assignmentId: string, lessonId: string, revision: string, submission: string, answers: QuizAnswers,
) {
  if (!isUuid(revision) || !isUuid(submission)) throw new FieldError('Откройте урок заново и повторите сдачу.', 'answers');
  return transaction(async connection => {
    const lesson = await readLesson(userId,assignmentId,lessonId,connection);
    if (!lesson?.quiz.length) return null;
    const ids = [userId,assignmentId,lessonId,submission];
    const result = () => connection.query<{ id: string }>(
      'SELECT id FROM quiz_attempts WHERE user_id=$1 AND assignment_id=$2 AND lesson_id=$3 AND submission_id=$4', ids,
    );
    const { rows: [saved] } = await result();
    if (saved) return saved.id;
    if (lesson.revision_id !== revision) throw new FieldError('Урок обновился. Ответьте на вопросы текущей редакции.', 'revision_id');
    const score = gradeQuiz(lesson.quiz,answers);
    const { rows: [attempt] } = await connection.query<{ id: string }>(
      `INSERT INTO quiz_attempts (user_id,assignment_id,lesson_id,submission_id,course_id,revision_id,answers,score,maximum,needs_review)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (user_id,assignment_id,lesson_id,submission_id)
       DO NOTHING RETURNING id`, [...ids,lesson.course_id,revision,JSON.stringify(answers),score,quizMaximum(lesson.quiz),lesson.quiz.some(manualQuestion)],
    );
    if (!attempt) return (await result()).rows[0].id;
    if (lesson.quiz.some(manualQuestion)) return attempt.id;
    await connection.query(
      `INSERT INTO lesson_progress (user_id,assignment_id,lesson_id,course_id,completed_at)
       VALUES ($1,$2,$3,$4,now()) ON CONFLICT (user_id,assignment_id,lesson_id) DO UPDATE
       SET completed_at=COALESCE(lesson_progress.completed_at,EXCLUDED.completed_at)`,
      [userId,assignmentId,lessonId,lesson.course_id],
    );
    return attempt.id;
  });
}

export async function lessonAttempts(userId:string,assignment:string,lesson:string) {
  return (await db.query<{id:string;score:number;maximum:number;needs_review:boolean;submitted_at:Date}>(
    `SELECT q.id,q.score,q.maximum,q.needs_review,q.submitted_at ${authorized}
     JOIN lessons l ON l.course_id=c.id ${groupMaterialJoin} ${releaseJoin}
     JOIN quiz_attempts q ON q.assignment_id=a.id AND q.user_id=m.user_id AND q.lesson_id=l.id
     WHERE ${active} AND release.is_open AND a.id=$2 AND l.id=$3 AND ${quizzesEnabled}
     ORDER BY q.submitted_at DESC,q.id DESC`,[userId,assignment,lesson])).rows;
}
export async function getResult(userId: string, assignmentId: string, lessonId: string, attemptId: string) {
  if (!isUuid(attemptId)) return null;
  const { rows: [attempt] } = await db.query<Attempt>(
    `SELECT q.id,q.score,q.maximum,q.needs_review,q.manual_marks,q.answers,q.revision_id,r.version,r.quiz ${authorized}
     JOIN lessons l ON l.course_id=c.id AND l.published_revision_id IS NOT NULL ${groupMaterialJoin} ${releaseJoin}
     JOIN quiz_attempts q ON q.assignment_id=a.id AND q.user_id=m.user_id AND q.lesson_id=l.id
     JOIN lesson_revisions r ON r.id=q.revision_id
     WHERE ${active} AND release.is_open AND a.id=$2 AND l.id=$3 AND q.id=$4 AND ${quizzesEnabled}`,
    [userId,assignmentId,lessonId,attemptId],
  );
  if (!attempt) return null;
  return {score:attempt.score,maximum:attempt.maximum,needs_review:attempt.needs_review,version:attempt.version,items:quizReview(attempt.quiz,attempt.answers,attempt.manual_marks)};
}

export async function searchPublishedLessons(userId:string, assignmentId:string, query:string) {
  return (await db.query<{id:string;position:number;title:string;notes:string;notes_format:NotesFormat}>(
    `WITH visible AS MATERIALIZED (
      SELECT l.id,l.position,r.title,CASE WHEN ${notesEnabled} THEN r.notes ELSE '' END AS notes,r.notes_format,
        CASE WHEN NOT ${notesEnabled} THEN '' WHEN r.notes_format='html' THEN
          regexp_replace(regexp_replace(r.notes,'<(style|script|head)([[:space:]][^>]*)?>.*?</\\1>','','gis'),'<[^>]*>',' ','g')
        ELSE r.notes END AS body
      ${authorized} JOIN lessons l ON l.course_id=c.id JOIN lesson_revisions r ON r.id=l.published_revision_id ${groupMaterialJoin} ${releaseJoin}
      WHERE ${active} AND release.is_open AND a.id=$2
    ), ranked AS (
      SELECT v.*,setweight(to_tsvector('russian',title),'A') || to_tsvector('russian',body) AS document FROM visible v
    )
    SELECT id,position,title,notes,notes_format FROM ranked,websearch_to_tsquery('russian',$3) term
    WHERE document @@ term OR strpos(lower(title),lower($3))>0 OR strpos(lower(body),lower($3))>0
    ORDER BY ts_rank(document,term) DESC,position,id LIMIT 12`,
    [userId,assignmentId,query],
  )).rows;
}
