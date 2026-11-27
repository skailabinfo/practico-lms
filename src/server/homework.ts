import { Buffer } from 'node:buffer';
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { studentAssignment } from './student.ts';
import { field, FieldError, isUuid, readText } from './validation.ts';

type Course = {id:string;title:string;group_name:string};
type Task = {id:string;title:string;instructions:string;created_at:Date;revision:number};
type Status = 'pending'|'revision'|'accepted';
type Attachment = {id:string;name:string};
export type Submission = {id:string;attempt:number;name:string;answer:string;work_url:string;submitted_at:Date;status:Status;
  feedback:string;reviewed_at:Date|null;files:Attachment[]};
export const homeworkStatus:Record<Status,string> = {pending:'На проверке',revision:'На доработке',accepted:'Принято'};
export const uploadLimit = 10 * 1024 * 1024;

const courseTables = 'FROM course_assignments a JOIN groups g ON g.id=a.group_id JOIN courses c ON c.id=a.course_id';
const courseActive = "a.status='active' AND g.status='active' AND c.status='published'";
const teacherCourses = courseTables + ' JOIN teaching_assignments ta ON ta.assignment_id=a.id WHERE ta.teacher_id=$1 AND ' + courseActive;

export async function teachingCourses(teacher:string) {
  return (await db.query<Course & {pending:number}>(`SELECT a.id,c.title,g.name AS group_name,
    (SELECT count(*)::int FROM homework_tasks t JOIN homework_submissions s ON s.task_id=t.id
     JOIN group_memberships m ON m.user_id=s.student_id AND m.group_id=g.id AND m.revoked_at IS NULL
     WHERE t.assignment_id=a.id AND s.status='pending') pending ${teacherCourses} ORDER BY c.title,g.name,a.id`,[teacher])).rows;
}
export async function teachingCourse(teacher:string,id:string, client?:PoolClient) {
  return (await (client ?? db).query<Course>(`SELECT a.id,c.title,g.name AS group_name ${teacherCourses}
    AND a.id=$2 ${client?'FOR SHARE OF a,c,g,ta':''}`,[teacher,id])).rows[0];
}
export async function homeworkList(assignment:string,student?:string) {
  return (await db.query<Task & {status:Status|null;pending:number}>(`SELECT t.*,
    (SELECT s.status FROM homework_submissions s WHERE s.task_id=t.id AND s.student_id=$2 ORDER BY s.attempt DESC LIMIT 1) AS status,
    CASE WHEN $2::text IS NULL THEN (SELECT count(*)::int FROM homework_submissions s JOIN group_memberships m
      ON m.user_id=s.student_id AND m.group_id=a.group_id AND m.revoked_at IS NULL WHERE s.task_id=t.id AND s.status='pending') ELSE 0 END AS pending
    FROM homework_tasks t JOIN course_assignments a ON a.id=t.assignment_id WHERE t.assignment_id=$1 ORDER BY t.created_at DESC,t.id`,[assignment,student??null])).rows;
}

export async function homeworkDetail(assignment:string,id:string,student?:string) {
  const task=(await db.query<Task>('SELECT * FROM homework_tasks WHERE assignment_id=$1 AND id=$2',[assignment,id])).rows[0];
  if (!task) return null;
  const {rows:submissions}=await db.query<Submission>(`SELECT s.id,s.attempt,s.answer,s.work_url,s.submitted_at,s.status,s.feedback,s.reviewed_at,u.name,
    COALESCE((SELECT json_agg(json_build_object('id',f.id,'name',f.name) ORDER BY f.name,f.id) FROM homework_files f WHERE f.submission_id=s.id),'[]') files
    FROM homework_submissions s JOIN "user" u ON u.id=s.student_id JOIN course_assignments a ON a.id=$1
    JOIN group_memberships m ON m.group_id=a.group_id AND m.user_id=s.student_id AND m.revoked_at IS NULL
    WHERE s.task_id=$2 AND ($3::text IS NULL OR s.student_id=$3) ORDER BY (s.status='pending') DESC,s.submitted_at DESC,s.attempt DESC`,[assignment,id,student??null]);
  return {task,submissions};
}

export async function saveHomework(teacher:string,assignment:string,form:FormData,editing?:string) {
  const title=readText(form,'title','Название задания');
  const instructions=readText(form,'instructions','Условие задания',16000);
  const id=editing ?? field(form,'request_id');
  if (!isUuid(id)) throw new FieldError('Обновите страницу задания.');
  return transaction(async client=>{
    if (!await teachingCourse(teacher,assignment,client)) return null;
    if (editing) {
      const result=await client.query(`UPDATE homework_tasks SET title=$3,instructions=$4,revision=revision+1
        WHERE id=$1 AND assignment_id=$2 AND revision::text=$5`,[id,assignment,title,instructions,field(form,'revision')]);
      if (!result.rowCount) throw new FieldError('Задание уже изменилось. Обновите страницу.');
    } else {
      const result=await client.query(`INSERT INTO homework_tasks(id,assignment_id,title,instructions) VALUES ($1,$2,$3,$4)
        ON CONFLICT(id) DO NOTHING`,[id,assignment,title,instructions]);
      if (!result.rowCount && !(await client.query('SELECT 1 FROM homework_tasks WHERE id=$1 AND assignment_id=$2 AND title=$3 AND instructions=$4',[id,assignment,title,instructions])).rowCount) return null;
    }
    return id;
  });
}

export async function readHomeworkForm(request:Request) {
  const maxBytes=uploadLimit + 128*1024;
  const tooLarge=()=>new FieldError('Общий размер файлов должен быть не больше 10 МБ.');
  if (Number(request.headers.get('content-length'))>maxBytes) throw tooLarge();
  const reader=request.body?.getReader();
  if (!reader) throw new FieldError('Добавьте ответ или файл.');
  const chunks:Uint8Array[]=[];
  let bytes=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      bytes+=value.length;
      if (bytes>maxBytes) { await reader.cancel(); throw tooLarge(); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try {
    return await new Response(Buffer.concat(chunks),{headers:{'content-type':request.headers.get('content-type')??''}}).formData();
  } catch { throw new FieldError('Не удалось прочитать форму. Выберите файлы еще раз.'); }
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
    if (!await studentAssignment(student,assignment,client)) return false;
    if (!(await client.query('SELECT id FROM homework_tasks WHERE id=$1 AND assignment_id=$2 AND revision::text=$3 FOR SHARE',[task,assignment,field(form,'revision')])).rowCount)
      throw new FieldError('Условие задания изменилось. Обновите страницу.');
    const previous=(await client.query<{id:string;attempt:number;status:Status}>(
      'SELECT id,attempt,status FROM homework_submissions WHERE task_id=$1 AND student_id=$2 ORDER BY attempt DESC LIMIT 1 FOR UPDATE',[task,student])).rows[0];
    if ((previous?.id??'')!==field(form,'previous') || (previous && previous.status!=='revision'))
      throw new FieldError('Ответ уже отправлен. Обновите страницу, чтобы увидеть его статус.');
    const {rows:[submission]}=await client.query<{id:string}>(`INSERT INTO homework_submissions(task_id,student_id,attempt,answer,work_url)
      VALUES ($1,$2,$3,$4,$5) RETURNING id`,[task,student,(previous?.attempt??0)+1,answer,url?.href??'']);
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
    if (!await teachingCourse(teacher,assignment,client)) return false;
    const result=await client.query(`UPDATE homework_submissions s SET status=$4,feedback=$5,reviewer_id=$6,reviewed_at=now()
      FROM homework_tasks t JOIN course_assignments a ON a.id=t.assignment_id JOIN group_memberships m ON m.group_id=a.group_id
      WHERE m.user_id=s.student_id AND m.revoked_at IS NULL AND t.assignment_id=$1 AND t.id=$2 AND s.task_id=t.id AND s.id=$3 AND s.status='pending'`,
      [assignment,task,id,status,feedback,teacher]);
    if (!result.rowCount) throw new FieldError('Работа уже проверена или недоступна. Обновите страницу.');
    return true;
  });
}

export async function homeworkFile(user:string,role:'teacher'|'student',id:string) {
  const access=role==='teacher'?'EXISTS (SELECT FROM teaching_assignments ta WHERE ta.assignment_id=a.id AND ta.teacher_id=$2)':'s.student_id=$2';
  return (await db.query<{name:string;contents:Buffer}>(`SELECT f.name,f.contents ${courseTables}
    JOIN homework_tasks t ON t.assignment_id=a.id JOIN homework_submissions s ON s.task_id=t.id
    JOIN group_memberships m ON m.group_id=g.id AND m.user_id=s.student_id AND m.revoked_at IS NULL
    JOIN homework_files f ON f.submission_id=s.id WHERE ${courseActive} AND f.id=$1 AND ${access}`,[id,user])).rows[0];
}
