import type { PoolClient } from 'pg';
import type { Identity } from './auth.ts';
import { db, transaction } from './db.ts';
import { FieldError, isUuid } from './validation.ts';

export const courseModules = [
  {key:'consultations_enabled', label:'Консультации', hint:'Запись доступна участникам с личным лимитом консультаций в группе.'},
  {key:'homework_enabled', label:'Домашние задания', hint:'По умолчанию для всех групп. Отдельную группу можно настроить в домашних заданиях курса.'},
  {key:'notes_enabled', label:'Конспекты', hint:'Показывать конспекты уроков в программе и давать к ним доступ через AI-помощника.'},
  {key:'quizzes_enabled', label:'Квизы в уроках', hint:'Показывать вопросы внутри уроков и принимать ответы.'},
  {key:'tests_enabled', label:'Тесты по группам', hint:'Открыть самостоятельные тесты и их результаты в разделе «Тесты».'},
] as const;
export type CourseModules = Record<typeof courseModules[number]['key'],boolean>;
export type CourseActor = Pick<Identity,'id'|'role'>;

export function managedRouteCourse(path: string) {
  const match = /^\/admin\/courses\/([^/]+)(?:\/(?:settings(?:\/materials\/[\da-f-]+)?|notes-preview|files\/[\da-f-]+|calendar|tests|homework(?:\/[\da-f-]+)?|lessons\/(?:new|[\da-f-]+)(?:\/preview)?))?\/?$/iu.exec(path);
  return match && isUuid(match[1]) ? match[1] : null;
}

export async function managesCourse(actor: CourseActor,courseId: string,client?: PoolClient) {
  if (actor.role==='admin') return true;
  if (actor.role!=='teacher') return false;
  const result=await (client ?? db).query(
    `SELECT 1 FROM course_managers cm JOIN "user" u ON u.id=cm.teacher_id
     JOIN courses c ON c.id=cm.course_id WHERE cm.teacher_id=$1 AND cm.course_id=$2
     AND u.role='teacher' AND u.activated_at IS NOT NULL AND c.status<>'archived'`+
    (client ? ' FOR SHARE OF cm,u' : ''),[actor.id,courseId],
  );
  return Boolean(result.rowCount);
}

export async function checkCourseManager(actor:CourseActor|undefined,courseId:string,client:PoolClient) {
  if (actor?.role==='teacher' && !await managesCourse(actor,courseId,client))
    throw new FieldError('Право управления курсом отозвано.');
}

export async function managedCourses(teacherId:string) {
  return (await db.query<{id:string;title:string}>(
    `SELECT c.id,c.title FROM course_managers cm JOIN courses c ON c.id=cm.course_id
     WHERE cm.teacher_id=$1 AND c.status<>'archived' ORDER BY lower(c.title),c.id`,[teacherId],
  )).rows;
}

export async function courseTeacherChoices(courseId:string) {
  return (await db.query<{id:string;name:string;email:string;selected:boolean}>(
    `SELECT u.id,u.name,u.email,cm.teacher_id IS NOT NULL AS selected FROM "user" u
     LEFT JOIN course_managers cm ON cm.teacher_id=u.id AND cm.course_id=$1
     WHERE u.role='teacher' ORDER BY lower(u.name),u.email,u.id`,[courseId],
  )).rows;
}

export async function setCourseManager(actor:CourseActor,courseId:string,teacherId:string,enabled:boolean) {
  if (actor.role!=='admin') return false;
  return transaction(async client=>{
    const teacher=await client.query(
      `SELECT 1 FROM courses c,"user" u WHERE c.id=$1 AND c.status<>'archived'
       AND u.id=$2 AND u.role='teacher' FOR SHARE OF c,u`,[courseId,teacherId],
    );
    if (!teacher.rowCount) throw new FieldError('Выберите преподавателя для этого курса.');
    if (enabled) await client.query('INSERT INTO course_managers(course_id,teacher_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',[courseId,teacherId]);
    else await client.query('DELETE FROM course_managers WHERE course_id=$1 AND teacher_id=$2',[courseId,teacherId]);
    return true;
  });
}

export function moduleSnapshot(modules:CourseModules) {
  return courseModules.map(({key})=>modules[key] ? '1' : '0').join('');
}

export async function setCourseModules(actor:CourseActor,courseId:string,modules:CourseModules,previous:string,inheritHomework=false) {
  return transaction(async client=>{
    const {rows:[course]}=await client.query<CourseModules>("SELECT * FROM courses WHERE id=$1 AND status<>'archived' FOR UPDATE",[courseId]);
    if (!course || !await managesCourse(actor,courseId,client)) return false;
    if (moduleSnapshot(course)!==previous && moduleSnapshot(course)!==moduleSnapshot(modules))
      throw new FieldError('Настройки изменились в другой вкладке. Обновите страницу и повторите выбор.');
    await client.query(
      'UPDATE courses SET consultations_enabled=$2,homework_enabled=$3,notes_enabled=$4,quizzes_enabled=$5,tests_enabled=$6 WHERE id=$1',
      [courseId,modules.consultations_enabled,modules.homework_enabled,modules.notes_enabled,modules.quizzes_enabled,modules.tests_enabled],
    );
    if (inheritHomework) await client.query(
      'UPDATE course_assignments SET homework_enabled=NULL WHERE course_id=$1 AND homework_enabled IS NOT NULL',[courseId],
    );
    return true;
  });
}

export async function consultationGroups(courseId:string) {
  return (await db.query<{id:string;name:string;consultations_enabled:boolean;homework_enabled:boolean|null;notes_enabled:boolean;quizzes_enabled:boolean}>(
    `SELECT a.id,g.name,a.consultations_enabled,a.homework_enabled,a.notes_enabled,a.quizzes_enabled FROM course_assignments a JOIN groups g ON g.id=a.group_id
     WHERE a.course_id=$1 AND a.status<>'archived' AND g.status='active' ORDER BY lower(g.name),a.id`,[courseId],
  )).rows;
}

export async function setGroupConsultations(actor:CourseActor,courseId:string,assignmentId:string,enabled:boolean) {
  if (!isUuid(assignmentId)) return false;
  return transaction(async client=>{
    if (!await managesCourse(actor,courseId,client)) return false;
    const result=await client.query(
      `UPDATE course_assignments a SET consultations_enabled=$3 FROM courses c,groups g
       WHERE a.id=$2 AND a.course_id=$1 AND a.course_id=c.id AND a.group_id=g.id
       AND a.status<>'archived' AND c.status<>'archived' AND g.status='active'`,[courseId,assignmentId,enabled],
    );
    return Boolean(result.rowCount);
  });
}

export async function setLessonModules(actor:CourseActor,courseId:string,lessonId:string,notes:boolean,quizzes:boolean) {
  return transaction(async client=>{
    if (!await managesCourse(actor,courseId,client)) return false;
    const result=await client.query(
      `UPDATE lessons l SET notes_enabled=$3,quizzes_enabled=$4 FROM courses c
       WHERE l.course_id=$1 AND l.id=$2 AND c.id=l.course_id AND c.status<>'archived'`,
      [courseId,lessonId,notes,quizzes],
    );
    return Boolean(result.rowCount);
  });
}
