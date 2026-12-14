import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { courseManagementScope } from './auth.ts';
import { consultationGroups, courseModules, managedCourses, managesCourse, moduleSnapshot, setCourseModules, setGroupConsultations, setLessonModules, type CourseActor, type CourseModules } from './course-settings.ts';
import { db } from './db.ts';
import { getGroupMaterials, saveGroupMaterials } from './group-materials.ts';
import { toolResult } from './mcp-result.ts';
import { FieldError } from './validation.ts';

const fields=z.strictObject({
  consultations_enabled:z.boolean(),homework_enabled:z.boolean(),notes_enabled:z.boolean(),quizzes_enabled:z.boolean(),tests_enabled:z.boolean(),
});
const unavailable=()=>new FieldError('Управление этим курсом недоступно.');

async function settings(actor:CourseActor,id:string) {
  if (!await managesCourse(actor,id)) throw unavailable();
  const {rows:[course]}=await db.query<CourseModules>("SELECT consultations_enabled,homework_enabled,notes_enabled,quizzes_enabled,tests_enabled FROM courses WHERE id=$1 AND status<>'archived'",[id]);
  if (!course) throw unavailable();
  return course;
}

export function registerCourseModules(server:McpServer,actor:CourseActor,roleScope:string) {
  const meta={securitySchemes:[{type:'oauth2',scopes:[roleScope,courseManagementScope]}]};
  const read={_meta:meta,annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}};
  const write={_meta:meta,annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}};
  const courseId=z.uuid();
  if (actor.role==='teacher') server.registerTool('list_managed_courses',{
    ...read,description:'Найти курсы, которыми преподаватель может управлять как администратор курса.',inputSchema:z.strictObject({}),
  },()=>toolResult(()=>managedCourses(actor.id)));
  server.registerTool('get_course_modules',{
    ...read,description:'Прочитать действующие настройки курса, идентификаторы уроков и групп. Сохрани snapshot для изменения модулей. Для материалов группы используй get_group_material_access с ее назначением groups[].id.',
    inputSchema:z.strictObject({courseId}),
  },({courseId})=>toolResult(async()=>{
    const modules=await settings(actor,courseId);
    const [groups,lessons]=await Promise.all([consultationGroups(courseId),db.query(
      `SELECT l.id,l.position,COALESCE(d.title,r.title) AS title,l.notes_enabled,l.quizzes_enabled FROM lessons l
       LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id LEFT JOIN lesson_drafts d ON d.lesson_id=l.id
       WHERE l.course_id=$1 ORDER BY l.position`,[courseId])]);
    return {courseId,modules,snapshot:moduleSnapshot(modules),groups,lessons:lessons.rows};
  }));
  server.registerTool('update_course_modules',{
    ...write,description:'Изменить выбранные модули курса. Конспекты и квизы уроков зависят от общего переключателя. Домашние задания задают значение по умолчанию для групп. Данные участников сохраняются.',
    inputSchema:z.strictObject({courseId,snapshot:z.string().regex(/^[01]{5}$/u),changes:fields.partial(),inheritHomework:z.boolean().optional().describe('Снять групповые исключения для домашних заданий. По умолчанию сохраняются.')}),
  },({courseId,snapshot,changes,inheritHomework})=>toolResult(async()=>{
    if (!courseModules.some(({key})=>changes[key]!==undefined)) throw new FieldError('Выберите модуль.');
    const modules={...await settings(actor,courseId),...changes} as CourseModules;
    if (!await setCourseModules(actor,courseId,modules,snapshot,inheritHomework)) throw unavailable();
    return {courseId,modules,snapshot:moduleSnapshot(modules)};
  }));
  server.registerTool('set_lesson_modules',{
    ...write,description:'Изменить видимость конспекта и квиза в одном уроке. Общий переключатель курса имеет приоритет.',
    inputSchema:z.strictObject({courseId,lessonId:z.uuid(),notesEnabled:z.boolean(),quizzesEnabled:z.boolean()}),
  },({courseId,lessonId,notesEnabled,quizzesEnabled})=>toolResult(async()=>{
    if (!await setLessonModules(actor,courseId,lessonId,notesEnabled,quizzesEnabled)) throw unavailable();
    return {lessonId,notesEnabled,quizzesEnabled};
  }));
  server.registerTool('get_group_material_access',{
    ...read,description:'Прочитать настройки конспектов и квизов одной группы, исключения и действующий доступ по каждому уроку. assignmentId возьми из groups[].id в get_course_modules. Сохрани revision для записи.',
    inputSchema:z.strictObject({courseId,assignmentId:z.uuid()}),
  },({courseId,assignmentId})=>toolResult(async()=>{
    const access=await getGroupMaterials(actor,courseId,assignmentId);
    if (!access) throw unavailable();
    return access;
  }));
  server.registerTool('set_group_material_access',{
    ...write,description:'Изменить конспекты и квизы только в выбранной группе. notes и quiz в changes задают доступ по умолчанию. Для урока укажи оба значения: true открыть, false скрыть, null наследовать. Сначала прочитай get_group_material_access и передай его revision. Выключение материала в курсе или уроке имеет приоритет.',
    inputSchema:z.strictObject({courseId,assignmentId:z.uuid(),revision:z.number().int().nonnegative(),
      changes:z.strictObject({notes:z.boolean().optional(),quiz:z.boolean().optional(),lessons:z.array(z.strictObject({
        lessonId:z.uuid(),notes:z.boolean().nullable(),quiz:z.boolean().nullable(),
      })).optional()})}),
  },({courseId,assignmentId,revision,changes})=>toolResult(async()=>{
    const saved=await saveGroupMaterials(actor,courseId,assignmentId,revision,changes);
    if (!saved) throw unavailable();
    return saved;
  }));
  server.registerTool('set_group_consultation_access',{
    ...write,description:'Открыть или закрыть консультации для одной группы на курсе. Для записи участнику также нужен положительный личный лимит.',
    inputSchema:z.strictObject({courseId,assignmentId:z.uuid(),enabled:z.boolean()}),
  },({courseId,assignmentId,enabled})=>toolResult(async()=>{
    if (!await setGroupConsultations(actor,courseId,assignmentId,enabled)) throw unavailable();
    return {assignmentId,enabled};
  }));
}
