import type { PoolClient } from 'pg';
import type { Identity } from './auth.ts';
import { db, transaction } from './db.ts';
import { teachingCourse } from './teaching.ts';
import { manualQuestion, type ManualMarks, type QuizAnswers, type QuizQuestion } from './quiz.ts';
import { FieldError, field, isUuid } from './validation.ts';

type Reviewer = Pick<Identity,'id'|'role'>;
type Summary = {id:string;kind:'test'|'quiz';assignment_id:string;name:string;title:string;course:string;group_name:string;submitted_at:Date;needs_review:boolean};
type Detail = Summary & {quiz:QuizQuestion[];answers:QuizAnswers;manual_marks:ManualMarks;score:number;maximum:number};
const fields='w.id,w.kind,w.assignment_id,u.name,w.title,c.title AS course,g.name AS group_name,w.submitted_at,w.needs_review';
const visible=`FROM written_attempts w JOIN course_assignments a ON a.id=w.assignment_id
  JOIN courses c ON c.id=a.course_id JOIN groups g ON g.id=a.group_id JOIN "user" u ON u.id=w.student_id
  JOIN group_memberships m ON m.user_id=w.student_id AND m.group_id=g.id AND m.revoked_at IS NULL AND membership_includes_assignment(m,a.id)
  WHERE a.status='active' AND c.status='published' AND g.status='active' AND
    ($2::text='admin' OR ($2='teacher' AND EXISTS(SELECT FROM teaching_assignments ta WHERE ta.assignment_id=a.id AND ta.teacher_id=$1)))`;

export async function writtenInbox(actor:Reviewer,pending=true,group?:string) {
  return (await db.query<Summary>('SELECT '+fields+' '+visible+
    ' AND w.needs_review=$3 AND ($4::uuid IS NULL OR w.assignment_id=$4) ORDER BY w.submitted_at DESC,w.id',
    [actor.id,actor.role,pending,group ?? null])).rows;
}
export async function pendingWrittenCount(actor:Reviewer) {
  const {rows:[row]}=await db.query<{count:number}>('SELECT count(*)::int AS count '+visible+' AND w.needs_review',[actor.id,actor.role]);
  return row.count;
}
export async function writtenAttempt(actor:Reviewer,kind:string,id:string,client?:PoolClient) {
  if (!isUuid(id) || !['quiz','test'].includes(kind)) return null;
  const result=await (client ?? db).query<Detail>('SELECT '+fields+',w.quiz,w.answers,w.manual_marks,w.score,w.maximum '+visible+
    ' AND w.kind=$3 AND w.id=$4'+(client?' FOR SHARE OF a,c,g,m':''),
    [actor.id,actor.role,kind,id]);
  return result.rows[0] ?? null;
}
export async function markWritten(actor:Reviewer,kind:string,id:string,form:FormData) {
  return transaction(async client=>{
    const attempt=await writtenAttempt(actor,kind,id,client);
    if (!attempt || actor.role==='teacher' && !await teachingCourse(actor.id,attempt.assignment_id,client)) return false;
    if (!attempt.needs_review) throw new FieldError('Ответы уже проверены. Откройте сохраненную оценку.','review');
    const marks:ManualMarks={};
    let total=attempt.score;
    for (const q of attempt.quiz.filter(manualQuestion)) {
      const raw=field(form,'points-'+q.id);
      const maximum=q.points ?? 1;
      if (!/^\d+$/u.test(raw) || Number(raw)>maximum) throw new FieldError('Укажите от 0 до '+maximum+' баллов за «'+q.prompt+'».','points-'+q.id);
      const comment=field(form,'comment-'+q.id);
      if (comment.length>2000) throw new FieldError('Сократите комментарий до 2000 символов.','comment-'+q.id);
      marks[q.id]={points:Number(raw),comment};
      total+=Number(raw);
    }
    const table=kind==='quiz' ? 'quiz_attempts' : 'test_attempts';
    const saved=await client.query('UPDATE '+table+' SET needs_review=false,manual_marks=$2,score=$3,reviewer_id=$4,reviewed_at=now() WHERE id=$1 AND needs_review',
      [id,JSON.stringify(marks),total,actor.id]);
    if (!saved.rowCount) throw new FieldError('Ответы уже проверены в другой вкладке.','review');
    if (kind==='quiz') await client.query(`INSERT INTO lesson_progress(user_id,assignment_id,lesson_id,course_id,completed_at)
      SELECT user_id,assignment_id,lesson_id,course_id,now() FROM quiz_attempts WHERE id=$1
      ON CONFLICT(user_id,assignment_id,lesson_id) DO UPDATE SET completed_at=COALESCE(lesson_progress.completed_at,EXCLUDED.completed_at)`,[id]);
    return true;
  });
}
