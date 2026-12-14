import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from './auth.ts';
import { db, transaction } from './db.ts';
import { activeCourseAssignment, teachingCourse } from './teaching.ts';
import { managesCourse } from './course-settings.ts';
import { studentAssignment } from './student.ts';
import { buildQuiz, checkQuizSize, gradeQuiz, manualQuestion, type ManualMarks, publicQuiz, quizDraft, quizMaximum, quizReview, type QuizQuestion, type QuizAnswers } from './quiz.ts';
import type { QuizDraft } from '../lib/quiz-format.ts';
import { FieldError, field, isUuid, localDate, readText } from './validation.ts';

type Actor = Pick<Identity,'id'|'role'> & {assignedGroupsOnly?:boolean};
type TestState = 'open' | 'upcoming' | 'closed';
export const testStateLabel = {open:'Доступен',upcoming:'Скоро откроется',closed:'Прием ответов завершен'};

export type TestDraft = {
  title:string; introduction:string; quiz:QuizDraft[]; passPercent:string; attemptLimit:string;
  opensAt:string; closesAt:string; shuffle:boolean; showAnswers:boolean;
};
type TestRevision = {
  revision_id:string; version:number; title:string; introduction:string; quiz:QuizQuestion[];
  pass_percent:number; attempt_limit:number|null; shuffle:boolean; show_answers:boolean;
  opens_at:Date|null; closes_at:Date|null; state:TestState;
};
type TestAttempt = {
  id:string; student_id:string; name:string; revision_id:string; version:number; score:number; maximum:number; passed:boolean; needs_review:boolean; submitted_at:Date;
};
export const emptyTest: TestDraft = {
  title:'',introduction:'',quiz:[],passPercent:'70',attemptLimit:'',opensAt:'',closesAt:'',shuffle:false,showAnswers:true,
};

export async function testCourse(actor: Actor,assignment: string,client?: PoolClient) {
  if (actor.role==='admin') return activeCourseAssignment(assignment,client);
  if (actor.role!=='teacher') return null;
  const group=await teachingCourse(actor.id,assignment,client);
  if (group || actor.assignedGroupsOnly) return group;
  const course=await activeCourseAssignment(assignment,client);
  return course && await managesCourse(actor,course.course_id,client) ? course : null;
}

export function readTestForm(form: FormData): TestDraft {
  return {
    title:field(form,'title'),introduction:field(form,'introduction'),quiz:quizDraft(form),
    passPercent:field(form,'pass_percent'),attemptLimit:field(form,'attempt_limit'),
    opensAt:field(form,'opens_at'),closesAt:field(form,'closes_at'),
    shuffle:form.has('shuffle'),showAnswers:form.has('show_answers'),
  };
}

function integer(value: string,min: number,max: number,message: string,name: string) {
  if (!/^\d+$/u.test(value) || Number(value)<min || Number(value)>max) throw new FieldError(message,name);
  return Number(value);
}

export async function saveTest(actor: Actor,assignment: string,existingId: string|null,form: FormData,publish: boolean,lessonId:string|null=null) {
  const id = existingId ?? field(form,'request_id');
  if (!isUuid(id)) throw new FieldError('Обновите редактор теста.');
  const draft = readTestForm(form);
  draft.title = readText(form,'title','Название теста');
  draft.introduction = readText(form,'introduction','Инструкция',8000,false);
  checkQuizSize(draft.quiz);
  const pass = integer(draft.passPercent || '70',0,100,'Введите проходной балл от 0 до 100%.','pass_percent');
  const limit = draft.attemptLimit ? integer(draft.attemptLimit,1,100,'Введите число попыток от 1 до 100.','attempt_limit') : null;
  const open = localDate(draft.opensAt,'opens_at');
  const close = localDate(draft.closesAt,'closes_at');
  if (open && close && close <= open) throw new FieldError('Окончание должно быть позже открытия.','closes_at');
  const quiz = publish ? buildQuiz(draft.quiz) : [];
  if (publish && !quiz.length) throw new FieldError('Добавьте хотя бы один вопрос.','quiz');
  const serialized = JSON.stringify(draft);

  return transaction(async client => {
    const course=await testCourse(actor,assignment,client);
    if (!course) return null;
    if (!existingId) {
      if (lessonId && (!isUuid(lessonId) || !(await client.query('SELECT id FROM lessons WHERE id=$1 AND course_id=$2 FOR SHARE',[lessonId,course.course_id])).rowCount)) return null;
      const saved = await client.query(
        `INSERT INTO course_tests(id,assignment_id,draft,lesson_id,lesson_course_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,[id,assignment,serialized,lessonId,lessonId?course.course_id:null],
      );
      if (!saved.rowCount) {
        const retry = await client.query('SELECT id FROM course_tests WHERE id=$1 AND assignment_id=$2 AND draft=$3 AND lesson_id IS NOT DISTINCT FROM $4::uuid',[id,assignment,serialized,lessonId]);
        if (!retry.rowCount) throw new FieldError('Эта форма уже сохранена. Откройте список тестов.');
        return id;
      }
    } else {
      const {rows:[current]} = await client.query<{edit_token:string;published_revision_id:string|null;same:boolean}>(
        `SELECT edit_token,published_revision_id,draft=$3::jsonb AS same
         FROM course_tests WHERE id=$1 AND assignment_id=$2 FOR UPDATE`,[id,assignment,serialized],
      );
      if (!current) return null;
      if (current.edit_token !== field(form,'edit_token')) throw new FieldError('Тест изменился в другой вкладке. Откройте сохраненную версию.','edit_token');
      if (current.same && (!publish || current.edit_token === current.published_revision_id)) return id;
      if (!publish) await client.query(
        'UPDATE course_tests SET draft=$2,edit_token=gen_random_uuid(),updated_at=now() WHERE id=$1',[id,serialized],
      );
    }
    if (publish) {
      const {rows:[revision]} = await client.query<{id:string}>(
        `INSERT INTO test_revisions(test_id,version,title,introduction,quiz,pass_percent,attempt_limit,shuffle,show_answers,opens_at,closes_at)
         SELECT $1,COALESCE(max(version),0)+1,$2,$3,$4,$5,$6,$7,$8,$9,$10 FROM test_revisions WHERE test_id=$1 RETURNING id`,
        [id,draft.title,draft.introduction,JSON.stringify(quiz),pass,limit,draft.shuffle,draft.showAnswers,open,close],
      );
      await client.query(
        'UPDATE course_tests SET draft=$2,published_revision_id=$3,edit_token=$3,updated_at=now() WHERE id=$1',[id,serialized,revision.id],
      );
    }
    return id;
  });
}

export async function testEditor(assignment: string,id: string) {
  return (await db.query<{edit_token:string;draft:TestDraft;version:number|null;has_changes:boolean}>(
    `SELECT t.edit_token,t.draft,r.version,t.edit_token IS DISTINCT FROM r.id AS has_changes
     FROM course_tests t LEFT JOIN test_revisions r ON r.id=t.published_revision_id WHERE t.assignment_id=$1 AND t.id=$2`,[assignment,id],
  )).rows[0];
}

const stateSQL = "CASE WHEN r.opens_at>now() THEN 'upcoming' WHEN r.closes_at<=now() THEN 'closed' ELSE 'open' END AS state";
const releasedLesson = `(t.lesson_id IS NULL OR EXISTS (SELECT 1 FROM lesson_release_access access
  JOIN lessons l ON l.id=access.lesson_id WHERE access.assignment_id=t.assignment_id AND access.lesson_id=t.lesson_id AND access.is_open AND l.published_revision_id IS NOT NULL))`;

export async function testList(assignment: string,student?: string) {
  return (await db.query<{id:string;lesson_id:string|null;title:string;version:number|null;state:TestState;has_changes:boolean}>(
    `SELECT t.id,t.lesson_id,CASE WHEN $2::text IS NULL THEN t.draft->>'title' ELSE r.title END AS title,r.version,`+stateSQL+`,
      t.edit_token IS DISTINCT FROM r.id AS has_changes
     FROM course_tests t LEFT JOIN test_revisions r ON r.id=t.published_revision_id
     WHERE t.assignment_id=$1 AND ($2::text IS NULL OR (r.id IS NOT NULL AND ${releasedLesson})) ORDER BY t.updated_at DESC,t.id`,
    [assignment,student ?? null],
  )).rows;
}

async function publishedTest(assignment: string,id: string,client?: PoolClient) {
  return (await (client ?? db).query<TestRevision>(
    'SELECT r.*,r.id AS revision_id,'+stateSQL+` FROM course_tests t JOIN test_revisions r ON r.id=t.published_revision_id
     WHERE t.assignment_id=$1 AND t.id=$2 AND ${releasedLesson} `+(client ? 'FOR SHARE OF t' : ''),[assignment,id],
  )).rows[0];
}

const passedSQL = '(NOT q.needs_review AND q.score*100 >= q.maximum*r.pass_percent) AS passed';

export async function testAttempts(assignment: string,id: string,student?: string) {
  return (await db.query<TestAttempt>(
    `SELECT q.id,q.student_id,u.name,q.revision_id,r.version,q.score,q.maximum,q.needs_review,q.submitted_at,`+passedSQL+`
     FROM course_tests t JOIN course_assignments a ON a.id=t.assignment_id
     JOIN test_attempts q ON q.test_id=t.id JOIN test_revisions r ON r.id=q.revision_id
     JOIN "user" u ON u.id=q.student_id JOIN group_memberships m ON m.group_id=a.group_id AND m.user_id=u.id AND membership_includes_assignment(m,a.id)
     WHERE t.assignment_id=$1 AND t.id=$2 AND m.revoked_at IS NULL AND ($3::text IS NULL OR q.student_id=$3)
     ORDER BY q.submitted_at DESC,q.id DESC`,[assignment,id,student ?? null],
  )).rows;
}

export async function takeTest(assignment: string,testId: string,student: string,submission: string) {
  const [test,attempts] = await Promise.all([publishedTest(assignment,testId),testAttempts(assignment,testId,student)]);
  if (!test) return null;
  const {quiz,...details} = test;
  const spent = attempts.filter(item => item.revision_id === test.revision_id).length;
  const remaining = test.attempt_limit === null ? null : Math.max(0,test.attempt_limit-spent);
  const open = test.state === 'open' && remaining !== 0;
  const reorder = <T extends {id:string}>(items: T[]) => {
    const rank = (id: string) => createHash('sha256').update(submission+id).digest('hex');
    return items.map(item => ({item,rank:rank(item.id)})).sort((a,b) => a.rank.localeCompare(b.rank)).map(ranked => ranked.item);
  };
  const questions = open ? publicQuiz(quiz) : [];
  return {
    test:details,remaining,attempts,maximum:quizMaximum(quiz),
    questions: test.shuffle ? reorder(questions).map(question => ({...question,options:reorder(question.options)})) : questions,
  };
}

export async function submitTest(student: string,assignment: string,testId: string,revision: string,submission: string,answers: QuizAnswers) {
  if (!isUuid(revision) || !isUuid(submission)) throw new FieldError('Откройте тест заново.','answers');
  return transaction(async client => {
    if (!(await studentAssignment(student,assignment,client))?.tests_enabled) return null;
    const test = await publishedTest(assignment,testId,client);
    if (!test) return null;
    const ids = [testId,student,submission];
    const {rows:[saved]} = await client.query<{id:string}>(
      'SELECT id FROM test_attempts WHERE test_id=$1 AND student_id=$2 AND submission_id=$3',ids,
    );
    if (saved) return saved.id;
    if (revision !== test.revision_id) throw new FieldError('Тест обновился. Ответьте на вопросы текущей редакции.','revision_id');
    if (test.state !== 'open') throw new FieldError('Тест сейчас не принимает ответы.');
    if (test.attempt_limit !== null) {
      const {rows:[count]} = await client.query<{used:number}>(
        'SELECT count(*)::int AS used FROM test_attempts WHERE test_id=$1 AND student_id=$2 AND revision_id=$3',[testId,student,revision],
      );
      if (count.used >= test.attempt_limit) throw new FieldError('Для этой редакции использованы все попытки.');
    }
    const score = gradeQuiz(test.quiz,answers);
    const {rows:[attempt]} = await client.query<{id:string}>(
      'INSERT INTO test_attempts(test_id,student_id,submission_id,revision_id,answers,score,maximum,needs_review) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
      [...ids,revision,JSON.stringify(answers),score,quizMaximum(test.quiz),test.quiz.some(manualQuestion)],
    );
    return attempt.id;
  });
}

export async function testResult(assignment: string,id: string,attempt: string,student?: string) {
  if (!isUuid(attempt)) return null;
  const {rows:[result]} = await db.query<TestAttempt & {quiz:QuizQuestion[];answers:QuizAnswers;manual_marks:ManualMarks;show_answers:boolean;pass_percent:number}>(
    `SELECT q.id,q.student_id,u.name,q.revision_id,r.version,q.score,q.maximum,q.needs_review,q.manual_marks,q.submitted_at,r.quiz,q.answers,r.show_answers,r.pass_percent,`+passedSQL+`
     FROM course_tests t JOIN course_assignments a ON a.id=t.assignment_id JOIN test_attempts q ON q.test_id=t.id
     JOIN test_revisions r ON r.id=q.revision_id JOIN "user" u ON u.id=q.student_id
     JOIN group_memberships m ON m.group_id=a.group_id AND m.user_id=u.id AND membership_includes_assignment(m,a.id)
     WHERE t.assignment_id=$1 AND t.id=$2 AND q.id=$3 AND m.revoked_at IS NULL AND ($4::text IS NULL OR q.student_id=$4)`,
    [assignment,id,attempt,student ?? null],
  );
  if (!result) return null;
  const {quiz,answers,show_answers,manual_marks,...summary} = result;
  return {...summary, items:quizReview(quiz,answers,manual_marks).filter(item=>!student || show_answers || item.manual)};
}
