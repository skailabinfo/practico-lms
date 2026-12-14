import { isNpsReason } from '../lib/nps-reasons.ts';
import { displayDate } from './display.ts';
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { studentAssignment } from './student.ts';
import { field, FieldError, isUuid, readText } from './validation.ts';

export type SurveySettings = {
  title:string; question:string; low_label:string; high_label:string; comment_mode:'optional'|'required'|'off';
  comment_prompt:string; is_open:boolean;
};
export type Survey = SurveySettings & {
  id:string; course_id:string; lesson_id:string|null; meeting_id:string|null; assignment_id:string|null; revision:number;
};
export type LearnerSurvey = Survey & {lesson_title:string|null; meeting_title:string|null; meeting_lesson_id:string|null; meeting_starts_at:Date|null; score:number|null};
type Choice = {id:string;name:string};
type Connection = Pick<PoolClient,'query'>;
export const defaultSurvey:SurveySettings={
  title:'Обратная связь по курсу',question:'Насколько вероятно, что вы порекомендуете этот курс коллеге?',
  low_label:'Точно не порекомендую',high_label:'Точно порекомендую',
  comment_mode:'optional',comment_prompt:'Что повлияло на вашу оценку?',is_open:false,
};
export function surveySettings(form:FormData):SurveySettings {
  const mode=field(form,'comment_mode');
  if (mode!=='optional' && mode!=='required' && mode!=='off') throw new FieldError('Выберите режим комментария.','comment_mode');
  return {
    title:readText(form,'title','Название опроса'),question:readText(form,'question','Вопрос',500),
    low_label:readText(form,'low_label','Подпись оценки 0',80),high_label:readText(form,'high_label','Подпись оценки 10',80),
    comment_mode:mode,comment_prompt:readText(form,'comment_prompt','Вопрос для комментария',240,mode!=='off') || defaultSurvey.comment_prompt,
    is_open:form.has('is_open'),
  };
}

export async function surveyCourses() {
  return (await db.query<Choice>("SELECT id,title AS name FROM courses WHERE status<>'archived' ORDER BY lower(title),id")).rows;
}

export async function surveyPlacement(courseId:string) {
  const [course,lessons,groups,meetings]=await Promise.all([
    db.query<Choice>("SELECT id,title AS name FROM courses WHERE id=$1 AND status<>'archived'",[courseId]),
    db.query<Choice>(`SELECT l.id,concat('Урок ',l.position,' · ',COALESCE(NULLIF(d.title,''),r.title,'Без названия')) AS name
      FROM lessons l LEFT JOIN lesson_drafts d ON d.lesson_id=l.id LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id
      WHERE l.course_id=$1 ORDER BY l.position`,[courseId]),
    db.query<Choice>(`SELECT a.id,g.name FROM course_assignments a JOIN groups g ON g.id=a.group_id
      WHERE a.course_id=$1 AND a.status<>'archived' AND g.status='active' ORDER BY lower(g.name),g.id`,[courseId]),
    db.query<Choice & {assignment_id:string;starts_at:Date;group_name:string}>(`SELECT e.id,e.title AS name,e.assignment_id,e.starts_at,g.name AS group_name
      FROM course_meetings e JOIN course_assignments a ON a.id=e.assignment_id JOIN groups g ON g.id=a.group_id
      WHERE a.course_id=$1 AND e.cancelled_at IS NULL AND a.status<>'archived' AND g.status='active' ORDER BY e.starts_at DESC,e.id`,[courseId]),
  ]);
  return course.rowCount ? {course:course.rows[0],lessons:lessons.rows,groups:groups.rows,meetings:meetings.rows.map(m=>({...m,name:m.name+' · '+displayDate(m.starts_at)+' · '+m.group_name}))} : null;
}

export async function getSurvey(id:string) {
  return (await db.query<Survey & {answered:boolean}>(`SELECT s.*,EXISTS(SELECT 1 FROM nps_responses n WHERE n.survey_id=s.id) AS answered FROM nps_surveys s WHERE s.id=$1`,[id])).rows[0];
}

export async function surveyLibrary(courseId?:string,lessonId?:string) {
  return (await db.query<Survey & {course_name:string;lesson_title:string|null;meeting_title:string|null;group_name:string|null;responses:number}>(
    `SELECT s.*,c.title AS course_name,COALESCE(NULLIF(d.title,''),r.title) AS lesson_title,e.title AS meeting_title,g.name AS group_name,
        (SELECT count(*)::int FROM nps_responses n WHERE n.survey_id=s.id) AS responses
      FROM nps_surveys s JOIN courses c ON c.id=s.course_id LEFT JOIN course_meetings e ON e.id=s.meeting_id LEFT JOIN lessons l ON l.id=s.lesson_id
      LEFT JOIN lesson_drafts d ON d.lesson_id=l.id LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id
      LEFT JOIN course_assignments a ON a.id=s.assignment_id LEFT JOIN groups g ON g.id=a.group_id
      WHERE ($1::uuid IS NULL OR s.course_id=$1) AND ($2::uuid IS NULL OR s.lesson_id=$2)
      ORDER BY s.created_at DESC,s.id`,[courseId ?? null,lessonId ?? null])).rows;
}

export async function createSurveysForLessons(adminId:string,batch:string,courseId:string,assignment:string|null,settings:SurveySettings) {
  if (!isUuid(batch) || assignment && !isUuid(assignment)) throw new FieldError('Обновите форму и выберите группу курса.');
  return transaction(async client=>{
    const permitted=await client.query(`SELECT c.id FROM courses c,"user" u WHERE c.id=$1 AND c.status<>'archived'
      AND u.id=$2 AND u.role='admin' AND u.activated_at IS NOT NULL FOR UPDATE OF c FOR SHARE OF u`,[courseId,adminId]);
    if (!permitted.rowCount) return null;
    if (assignment && !(await client.query(`SELECT a.id FROM course_assignments a JOIN groups g ON g.id=a.group_id
      WHERE a.id=$1 AND a.course_id=$2 AND a.status<>'archived' AND g.status='active' FOR SHARE OF a,g`,[assignment,courseId])).rowCount)
      throw new FieldError('Выберите группу этого курса.','assignment_id');
    const previous=await client.query('SELECT id FROM nps_surveys WHERE course_id=$1 AND lesson_batch_id=$2',[courseId,batch]);
    if (previous.rowCount) return previous.rowCount;
    const result=await client.query(`INSERT INTO nps_surveys(id,lesson_batch_id,course_id,lesson_id,assignment_id,title,question,low_label,high_label,comment_mode,comment_prompt,is_open)
      SELECT gen_random_uuid(),$2,l.course_id,l.id,$3,$4,$5,$6,$7,$8,$9,$10 FROM lessons l WHERE l.course_id=$1`,
      [courseId,batch,assignment,settings.title,settings.question,settings.low_label,settings.high_label,settings.comment_mode,settings.comment_prompt,settings.is_open]);
    if (!result.rowCount) throw new FieldError('Сначала добавьте в программу хотя бы один урок.','lesson_id');
    return result.rowCount;
  });
}

export async function saveSurvey(adminId:string,id:string,courseId:string,revision:number,lessonId:string|null,assignmentId:string|null,settings:SurveySettings,meetingId:string|null=null,editPlacement=false) {
  if (!isUuid(id) || !isUuid(courseId) || lessonId!==null && !isUuid(lessonId) || assignmentId!==null && !isUuid(assignmentId) || meetingId!==null && (!isUuid(meetingId) || lessonId!==null))
    throw new FieldError('Выберите урок и группу этого курса.');
  return transaction(async client=>{
    const permission=await client.query(`SELECT c.id FROM courses c,"user" u WHERE c.id=$1 AND c.status<>'archived'
      AND u.id=$2 AND u.role='admin' AND u.activated_at IS NOT NULL FOR SHARE OF c,u`,[courseId,adminId]);
    if (!permission.rowCount) return null;
    if (meetingId && (revision===0 || editPlacement)) {
      const meeting=await client.query<{assignment_id:string}>(`SELECT e.assignment_id FROM course_meetings e JOIN course_assignments a ON a.id=e.assignment_id
        WHERE e.id=$1 AND a.course_id=$2 AND e.cancelled_at IS NULL FOR SHARE OF e,a`,[meetingId,courseId]);
      if (!meeting.rowCount || (assignmentId && meeting.rows[0].assignment_id!==assignmentId))
        throw new FieldError('Выберите занятие из календаря нужной группы.');
      assignmentId=meeting.rows[0].assignment_id;
    }
    const values=[id,courseId,lessonId,assignmentId,settings.title,settings.question,settings.low_label,settings.high_label,
      settings.comment_mode,settings.comment_prompt,settings.is_open,meetingId];
    if (revision===0 || editPlacement) {
      const placed=await client.query(`SELECT
        ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM lessons WHERE id=$2 AND course_id=$1)) AND
        ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM course_assignments a JOIN groups g ON g.id=a.group_id
         WHERE a.id=$3 AND a.course_id=$1 AND a.status<>'archived' AND g.status='active')) AS valid`,[courseId,lessonId,assignmentId]);
      if (!placed.rows[0].valid) throw new FieldError('Урок и группа должны относиться к выбранному курсу.');
    }
    if (revision===0) {
      const created=await client.query(`INSERT INTO nps_surveys
        (id,course_id,lesson_id,assignment_id,title,question,low_label,high_label,comment_mode,comment_prompt,is_open,meeting_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (id) DO NOTHING RETURNING id`,values);
      if (created.rowCount) return id;
    }
    const {rows:[current]}=await client.query<Survey>('SELECT * FROM nps_surveys WHERE id=$1 AND course_id=$2 FOR UPDATE',[id,courseId]);
    if (!current) return null;
    const moved=current.lesson_id!==lessonId || current.meeting_id!==meetingId || current.assignment_id!==assignmentId;
    if (moved && !editPlacement)
      throw new FieldError('Для другого урока или группы создайте отдельный опрос.');
    if (moved && (await client.query('SELECT 1 FROM nps_responses WHERE survey_id=$1 LIMIT 1',[id])).rowCount)
      throw new FieldError('На опрос уже ответили. Для другого урока или группы создайте новую форму.','lesson_id');
    if (!moved && Object.entries(settings).every(([key,value])=>current[key as keyof SurveySettings]===value)) return id;
    if (current.revision!==revision) throw new FieldError('Настройки уже изменились. Обновите страницу, чтобы увидеть сохраненную версию.');
    await client.query(`UPDATE nps_surveys SET title=$2,question=$3,low_label=$4,high_label=$5,comment_mode=$6,
      comment_prompt=$7,named=false,is_open=$8,lesson_id=$9,assignment_id=$10,meeting_id=$11,revision=revision+1 WHERE id=$1`,
      [id,settings.title,settings.question,settings.low_label,settings.high_label,settings.comment_mode,settings.comment_prompt,settings.is_open,lessonId,assignmentId,meetingId]);
    return id;
  });
}

async function availableSurveys(connection:Connection,student:string,assignment:string,survey:string|null,lesson:string|null,meeting:string|null=null) {
  return (await connection.query<LearnerSurvey>(`SELECT s.*,r.title AS lesson_title,e.title AS meeting_title,e.lesson_id AS meeting_lesson_id,e.starts_at AS meeting_starts_at,n.score FROM course_assignments a
    JOIN groups g ON g.id=a.group_id JOIN courses c ON c.id=a.course_id
    JOIN group_memberships m ON m.group_id=a.group_id AND membership_includes_assignment(m,a.id) JOIN "user" u ON u.id=m.user_id
    JOIN nps_surveys s ON s.course_id=a.course_id AND (s.assignment_id IS NULL OR s.assignment_id=a.id)
    LEFT JOIN course_meetings e ON e.id=s.meeting_id LEFT JOIN lessons l ON l.id=COALESCE(s.lesson_id,e.lesson_id)
    LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id
    LEFT JOIN lesson_release_access access ON access.lesson_id=l.id AND access.assignment_id=a.id
    LEFT JOIN nps_responses n ON n.survey_id=s.id AND n.student_id=m.user_id
    WHERE a.id=$2 AND m.user_id=$1 AND u.role='student' AND u.activated_at IS NOT NULL AND m.revoked_at IS NULL
    AND a.status='active' AND c.status='published' AND g.status='active'
    AND (s.is_open OR n.score IS NOT NULL) AND (s.meeting_id IS NULL OR e.cancelled_at IS NULL)
    AND (COALESCE(s.lesson_id,e.lesson_id) IS NULL OR (r.id IS NOT NULL AND access.is_open))
    AND ($3::uuid IS NULL OR s.id=$3) AND ($4::uuid IS NULL OR s.lesson_id=$4)
    AND ($5::uuid IS NULL OR s.meeting_id=$5)
    ORDER BY (n.score IS NOT NULL),s.created_at,s.id`,[student,assignment,survey,lesson,meeting])).rows;
}

export function learnerSurveys(student:string,assignment:string,survey:string|null=null,lesson:string|null=null,meeting:string|null=null) {
  return availableSurveys(db,student,assignment,survey,lesson,meeting);
}

// Prefer the people teaching this lesson, then this group, then the course's managers.
export async function surveyTeachers(assignment:string,lesson:string|null,meeting:string|null=null,connection:Connection=db) {
  return (await connection.query<Choice>(`WITH hosts AS (
    SELECT DISTINCT e.teacher_id FROM course_meetings e WHERE e.assignment_id=$1 AND e.cancelled_at IS NULL
      AND e.teacher_id IS NOT NULL AND (e.id=$3 OR ($3::uuid IS NULL AND e.lesson_id=$2))
  ), candidates AS (
    SELECT ta.teacher_id,2 AS priority FROM teaching_assignments ta WHERE ta.assignment_id=$1
    UNION ALL
    SELECT cm.teacher_id,3 FROM course_assignments a JOIN course_managers cm ON cm.course_id=a.course_id WHERE a.id=$1
  ), ranked AS (
    SELECT u.id,u.name,CASE WHEN EXISTS(SELECT 1 FROM hosts) THEN 1 ELSE min(c.priority) END AS priority FROM candidates c JOIN "user" u ON u.id=c.teacher_id
    WHERE u.role='teacher' AND u.activated_at IS NOT NULL
      AND (NOT EXISTS(SELECT 1 FROM hosts) OR c.teacher_id IN (SELECT teacher_id FROM hosts)) GROUP BY u.id
  ) SELECT id,name FROM ranked WHERE priority=(SELECT min(priority) FROM ranked) ORDER BY lower(name),id`,[assignment,lesson,meeting])).rows;
}

export async function answerSurvey(student:string,assignment:string,id:string,form:FormData) {
  return transaction(async client=>{
    if (!await studentAssignment(student,assignment,client)) return false;
    const lock=await client.query('SELECT id FROM nps_surveys WHERE id=$1 FOR SHARE',[id]);
    if (!lock.rowCount) return false;
    const [survey]=await availableSurveys(client,student,assignment,id,null);
    if (!survey) return false;
    if (survey.score!==null) return true;
    if (!survey.is_open) return false;
    if (String(survey.revision)!==field(form,'revision')) throw new FieldError('Условия опроса изменились. Проверьте вопрос и отправьте ответ еще раз.');
    const score=field(form,'score');
    if (!/^(?:[0-9]|10)$/.test(score)) throw new FieldError('Выберите оценку от 0 до 10.','score');
    const reason=field(form,'reason');
    if (reason && !isNpsReason(reason)) throw new FieldError('Выберите причину из списка.','reason');
    const comment=survey.comment_mode==='off' ? '' : field(form,'comment').trim();
    if (!comment && survey.comment_mode==='required') throw new FieldError('Добавьте комментарий к оценке.','comment');
    if (comment.length>4000) throw new FieldError('Сократите комментарий до 4000 символов.','comment');
    const choices=await surveyTeachers(assignment,survey.lesson_id,survey.meeting_id,client);
    const teacher=field(form,'teacher_id') || null;
    if (choices.length ? !choices.some(choice=>choice.id===teacher) : teacher!==null)
      throw new FieldError('Список преподавателей обновлен. Проверьте, кому адресован отзыв.','teacher_id');
    await client.query(`INSERT INTO nps_responses (survey_id,course_id,assignment_id,student_id,teacher_id,question,score,comment,reason)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(survey_id,student_id) DO NOTHING`,
      [id,survey.course_id,assignment,student,teacher,survey.question,Number(score),comment,reason || null]);
    return true;
  });
}
