import { checkCourseManager, type CourseActor } from './course-settings.ts';
import { Buffer } from 'node:buffer';
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { studentAssignment } from './student.ts';
import { assignmentTables, activeAssignment, teachingAssignments, teachingCourse } from './teaching.ts';
import { readLimitedForm } from './forms.ts';
import { homeworkAccess } from './homework-access.ts';
import { field, FieldError, isUuid, readText } from './validation.ts';

type Task = {
  id:string; course_id:string; assignment_id:string|null; lesson_id:string|null; title:string; instructions:string; revision:number;
};
type Status = 'pending'|'revision'|'accepted';
type Attachment = {id:string;name:string};
export type Submission = {id:string;student_id:string;attempt:number;name:string;answer:string;work_url:string;submitted_at:Date;status:Status;
  feedback:string;reviewed_at:Date|null;files:Attachment[]};
export type HomeworkRow = Pick<Task,'id'|'title'|'assignment_id'|'lesson_id'> & {
  lesson_position:number|null; status:Status|null; pending:number;
};
export const homeworkStatus:Record<Status,string> = {pending:'На проверке',revision:'На доработке',accepted:'Принято'};
export const uploadLimit = 10 * 1024 * 1024;

const scope = 't.course_id=a.course_id AND (t.assignment_id IS NULL OR t.assignment_id=a.id)';
const lessonVisible = '(t.lesson_id IS NULL OR l.published_revision_id IS NOT NULL)';
const releasedTask = '(t.lesson_id IS NULL OR EXISTS (SELECT FROM lesson_release_access ra WHERE ra.assignment_id=a.id AND ra.lesson_id=t.lesson_id AND ra.is_open))';
const visibleTasks = assignmentTables + ' JOIN homework_tasks t ON '+scope+' LEFT JOIN lessons l ON l.id=t.lesson_id';
const visible = activeAssignment+' AND '+homeworkAccess+' AND '+lessonVisible;

export async function teachingCourses(teacher: string) {
  return (await db.query<{id:string;title:string;group_name:string;pending:number}>(
    `SELECT a.id,c.title,g.name AS group_name,
      CASE WHEN ${homeworkAccess} THEN (SELECT count(*)::int FROM homework_submissions s
        JOIN group_memberships m ON m.user_id=s.student_id AND m.group_id=g.id AND m.revoked_at IS NULL
        WHERE membership_includes_assignment(m,a.id) AND s.assignment_id=a.id AND s.status='pending') ELSE 0 END AS pending
     ${teachingAssignments} ORDER BY c.title,g.name,a.id`,[teacher],
  )).rows;
}

export async function homeworkList(assignment: string,student?: string) {
  return (await db.query<HomeworkRow>(
    `SELECT t.id,t.title,t.assignment_id,t.lesson_id,l.position AS lesson_position,
       (SELECT s.status FROM homework_submissions s WHERE s.task_id=t.id AND s.assignment_id=a.id AND s.student_id=$2
        ORDER BY s.attempt DESC LIMIT 1) AS status,
       CASE WHEN $2::text IS NULL THEN (SELECT count(*)::int FROM homework_submissions s JOIN group_memberships m
         ON m.user_id=s.student_id AND m.group_id=a.group_id AND m.revoked_at IS NULL
         WHERE membership_includes_assignment(m,a.id) AND s.task_id=t.id AND s.assignment_id=a.id AND s.status='pending') ELSE 0 END AS pending
     ${visibleTasks} WHERE a.id=$1 AND ${visible} AND ($2::text IS NULL OR ${releasedTask}) ORDER BY l.position NULLS LAST,t.created_at,t.id`,[assignment,student??null],
  )).rows;
}

async function visibleTask(assignment: string,id: string,client?: PoolClient,student=false) {
  return (await (client ?? db).query<Task & {lesson_position:number|null}>(
    'SELECT t.*,l.position AS lesson_position '+visibleTasks+' WHERE a.id=$1 AND t.id=$2 AND '+visible+(student?' AND '+releasedTask:'')+
      (client ? ' FOR SHARE OF t' : ''),[assignment,id],
  )).rows[0];
}

export async function homeworkDetail(assignment: string,id: string,student?: string) {
  const task = await visibleTask(assignment,id,undefined,Boolean(student));
  if (!task) return null;
  const {rows:submissions} = await db.query<Submission>(
    `SELECT s.id,s.student_id,s.attempt,s.answer,s.work_url,s.submitted_at,s.status,s.feedback,s.reviewed_at,u.name,
       COALESCE((SELECT json_agg(json_build_object('id',f.id,'name',f.name) ORDER BY f.name,f.id) FROM homework_files f WHERE f.submission_id=s.id),'[]') files
     FROM homework_submissions s JOIN "user" u ON u.id=s.student_id JOIN course_assignments a ON a.id=s.assignment_id
     JOIN group_memberships m ON m.group_id=a.group_id AND membership_includes_assignment(m,a.id) AND m.user_id=s.student_id AND m.revoked_at IS NULL
     WHERE s.assignment_id=$1 AND s.task_id=$2 AND ($3::text IS NULL OR s.student_id=$3)
     ORDER BY (s.status='pending') DESC,s.submitted_at DESC,s.attempt DESC`,[assignment,id,student??null],
  );
  return {task,submissions};
}

export async function homeworkLessons(courseId: string, includeDrafts=false) {
  return (await db.query<{id:string;position:number;title:string}>(
    `SELECT l.id,l.position,COALESCE(r.title,NULLIF(d.title,''),'Урок без названия') AS title
     FROM lessons l LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id LEFT JOIN lesson_drafts d ON d.lesson_id=l.id
     WHERE l.course_id=$1 AND ($2::boolean OR r.id IS NOT NULL) ORDER BY l.position`,[courseId,includeDrafts],
  )).rows;
}

export async function courseHomework(courseId: string,taskId?: string,lessonId?: string) {
  return (await db.query<Task & {group_name:string|null; lesson_position:number|null}>(
    `SELECT t.*,g.name AS group_name,l.position AS lesson_position
     FROM homework_tasks t LEFT JOIN course_assignments a ON a.id=t.assignment_id
     LEFT JOIN groups g ON g.id=a.group_id LEFT JOIN lessons l ON l.id=t.lesson_id
     WHERE t.course_id=$1 AND ($2::uuid IS NULL OR t.id=$2) AND ($3::uuid IS NULL OR t.lesson_id=$3)
     ORDER BY l.position NULLS LAST,t.created_at,t.id`,[courseId,taskId??null,lessonId??null],
  )).rows;
}

async function writeTask(client: PoolClient,courseId: string,assignmentId: string|null,form: FormData,editing?: string,allowDraftLesson=false) {
  const title = readText(form,'title','Название задания');
  const instructions = readText(form,'instructions','Условие задания',16000);
  const id = editing ?? field(form,'request_id');
  if (!isUuid(id)) throw new FieldError('Обновите страницу задания.');
  const lesson = field(form,'lesson_id') || null;
  if (lesson && (!isUuid(lesson) || !(await client.query(
    'SELECT id FROM lessons WHERE id=$1 AND course_id=$2 AND ($3::boolean OR published_revision_id IS NOT NULL) FOR KEY SHARE',[lesson,courseId,allowDraftLesson],
  )).rowCount)) throw new FieldError(allowDraftLesson ? 'Выберите урок этого курса.' : 'Выберите опубликованный урок этого курса.','lesson_id');

  const values = [id,courseId,assignmentId,lesson,title,instructions];
  if (editing) {
    const updated = await client.query(
      `UPDATE homework_tasks SET lesson_id=$4,title=$5,instructions=$6,revision=revision+1
       WHERE id=$1 AND course_id=$2 AND assignment_id IS NOT DISTINCT FROM $3 AND revision::text=$7`,
      [...values,field(form,'revision')],
    );
    if (!updated.rowCount) throw new FieldError('Задание уже изменилось. Обновите страницу.');
  } else {
    const created = await client.query(
      `INSERT INTO homework_tasks(id,course_id,assignment_id,lesson_id,title,instructions)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`,values,
    );
    if (!created.rowCount && !(await client.query(
      `SELECT 1 FROM homework_tasks WHERE id=$1 AND course_id=$2 AND assignment_id IS NOT DISTINCT FROM $3
       AND lesson_id IS NOT DISTINCT FROM $4 AND title=$5 AND instructions=$6`,values,
    )).rowCount) return null;
  }
  return id;
}

export async function saveHomework(teacher: string,assignment: string,form: FormData,editing?: string) {
  return transaction(async client => {
    const course = await teachingCourse(teacher,assignment,client);
    if (!course?.homework_enabled) return null;
    if (editing && !(await client.query('SELECT id FROM homework_tasks WHERE id=$1 AND assignment_id=$2',[editing,assignment])).rowCount) return null;
    return writeTask(client,course.course_id,assignment,form,editing);
  });
}

export async function saveCourseHomework(courseId: string,form: FormData,editing?: string,actor?:CourseActor) {
  return transaction(async client => {
    await checkCourseManager(actor,courseId,client);
    let assignmentId: string|null;
    if (editing) {
      const {rows:[task]} = await client.query<Pick<Task,'assignment_id'>>(
        'SELECT assignment_id FROM homework_tasks WHERE id=$1 AND course_id=$2',[editing,courseId],
      );
      if (!task) return null;
      assignmentId = task.assignment_id;
    } else {
      assignmentId = field(form,'assignment_id') || null;
      if (assignmentId && (!isUuid(assignmentId) || !(await client.query(
        `SELECT a.id FROM course_assignments a JOIN groups g ON g.id=a.group_id
         WHERE a.id=$1 AND a.course_id=$2 AND a.status<>'archived' AND g.status='active' FOR SHARE OF a,g`,[assignmentId,courseId],
      )).rowCount)) throw new FieldError('Выберите группу этого курса.','assignment_id');
    }
    if (!(await client.query("SELECT id FROM courses WHERE id=$1 AND status<>'archived' FOR SHARE",[courseId])).rowCount) return null;
    return writeTask(client,courseId,assignmentId,form,editing,true);
  });
}

export function readHomeworkForm(request:Request) {
  return readLimitedForm(request,uploadLimit+128*1024,'Общий размер файлов должен быть не больше 10 МБ.');
}

export async function submitHomework(student:string,assignment:string,task:string,form:FormData) {
  const answer=readText(form,'answer','Ответ',16000,false);
  const rawUrl=readText(form,'work_url','Ссылка на работу',2048,false);
  const url=URL.parse(rawUrl);
  if (rawUrl && (!url || !['https:','http:'].includes(url.protocol))) throw new FieldError('Введите полную ссылку на работу.','work_url');
  const files=form.getAll('files').filter((entry):entry is File=>typeof entry !== 'string' && !!entry.name);
  if (files.length>3 || files.reduce((size,file)=>size+file.size,0)>uploadLimit) throw new FieldError('Можно приложить до 3 файлов общим размером до 10 МБ.');
  for (const file of files) {
    const unsafeName = /[\p{Cc}/\\]/u.test(file.name);
    if (!file.size || file.name.length>255 || unsafeName) throw new FieldError('Выберите непустой файл с обычным именем.');
  }
  if (!answer && !url && !files.length) throw new FieldError('Добавьте текст, ссылку или файл.');
  return transaction(async client=>{
    const course = await studentAssignment(student,assignment,client);
    if (!course?.homework_enabled) return false;
    const current = await visibleTask(assignment,task,client,true);
    if (!current) return false;
    if (String(current.revision) !== field(form,'revision')) throw new FieldError('Условие задания изменилось. Обновите страницу.');
    const previous=(await client.query<{id:string;attempt:number;status:Status}>(
      'SELECT id,attempt,status FROM homework_submissions WHERE task_id=$1 AND assignment_id=$2 AND student_id=$3 ORDER BY attempt DESC LIMIT 1 FOR UPDATE',
      [task,assignment,student])).rows[0];
    if ((previous?.id??'')!==field(form,'previous') || (previous && previous.status!=='revision'))
      throw new FieldError('Ответ уже отправлен. Обновите страницу, чтобы увидеть его статус.');
    const {rows:[submission]}=await client.query<{id:string}>(`INSERT INTO homework_submissions(task_id,assignment_id,student_id,attempt,answer,work_url)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,[task,assignment,student,(previous?.attempt??0)+1,answer,url?.href??'']);
    for (const file of files) await client.query('INSERT INTO homework_files(submission_id,name,contents) VALUES ($1,$2,$3)',
      [submission.id,file.name,Buffer.from(await file.arrayBuffer())]);
    return true;
  });
}

export async function reviewHomework(teacher:string,assignment:string,task:string,form:FormData) {
  const id=field(form,'submission'), status=field(form,'decision');
  if (!isUuid(id) || !['revision','accepted'].includes(status)) return false;
  const feedback=readText(form,'feedback','Комментарий',4000,status==='revision');
  return transaction(async client=>{
    const course = await teachingCourse(teacher,assignment,client);
    if (!course?.homework_enabled || !await visibleTask(assignment,task,client)) return false;
    const result=await client.query(`UPDATE homework_submissions s SET status=$4,feedback=$5,reviewer_id=$6,reviewed_at=now()
      FROM course_assignments a JOIN group_memberships m ON m.group_id=a.group_id AND membership_includes_assignment(m,a.id)
      WHERE m.user_id=s.student_id AND m.revoked_at IS NULL AND a.id=$1 AND s.assignment_id=a.id AND s.task_id=$2 AND s.id=$3 AND s.status='pending'`,
      [assignment,task,id,status,feedback,teacher]);
    if (!result.rowCount) throw new FieldError('Работа уже проверена или недоступна. Обновите страницу.');
    return true;
  });
}

export async function homeworkFile(user:string,role:'teacher'|'student',id:string,assignment?:string) {
  const access=role==='teacher'?'EXISTS (SELECT FROM teaching_assignments ta WHERE ta.assignment_id=a.id AND ta.teacher_id=$2)':'s.student_id=$2 AND '+releasedTask;
  return (await db.query<{name:string;contents:Buffer}>(`SELECT f.name,f.contents ${visibleTasks}
    JOIN homework_submissions s ON s.task_id=t.id AND s.assignment_id=a.id
    JOIN group_memberships m ON m.group_id=g.id AND membership_includes_assignment(m,a.id) AND m.user_id=s.student_id AND m.revoked_at IS NULL
    JOIN homework_files f ON f.submission_id=s.id WHERE ${visible} AND f.id=$1 AND ($3::uuid IS NULL OR a.id=$3) AND ${access}`,[id,user,assignment ?? null])).rows[0];
}
