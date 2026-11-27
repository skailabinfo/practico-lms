import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { requireMcpAuth } from '@better-auth/mcp';
import { z } from 'zod';
import { auth, contentScope, mcpResource } from './auth.ts';
import { createCourse, getCourse, listCourses } from './admin.ts';
import { origin } from './config.ts';
import { db } from './db.ts';
import { getLessonEditor, lessonForm, writeLesson, type LessonDraft } from './lesson-editor.ts';
import { maxNotesLength } from './notes.ts';
import { FieldError, youtubeId } from './validation.ts';

const courseId = z.uuid();
const lessonKey = { courseId, lessonId:z.uuid() };
const title = z.string().trim().min(1).max(160);
const question = z.strictObject({
  prompt:z.string().trim().min(1).max(500),
  options:z.array(z.string().trim().min(1).max(240)).min(2).max(4),
  correctIndex:z.number().int().nonnegative().describe('Индекс правильного ответа, начиная с 0'),
  explanation:z.string().max(1200).default(''),
}).refine(item => item.correctIndex < item.options.length, 'Выберите один из вариантов ответа');
const changes = z.strictObject({
  title:title.optional(),
  video:z.string().trim().max(600).optional().describe('Ссылка на YouTube. Пустая строка удаляет видео'),
  notes:z.strictObject({ format:z.enum(['html','markdown']), content:z.string().max(maxNotesLength.html) }).optional(),
  quiz:z.array(question).max(20).optional().describe('Полный новый квиз. Пустой список очищает квиз'),
});
type Changes = z.infer<typeof changes>;
function mergeLesson(previous: LessonDraft, patch: Changes): LessonDraft {
  if (patch.video !== undefined) youtubeId(patch.video);
  return {
    title:patch.title ?? previous.title, video:patch.video ?? previous.video,
    notesFormat:patch.notes?.format ?? previous.notesFormat, notes:patch.notes?.content ?? previous.notes,
    quiz:patch.quiz?.map(item => ({prompt:item.prompt,options:item.options,correct:String(item.correctIndex),explanation:item.explanation})) ?? previous.quiz,
  };
}
const previewUrl = (course:string, lesson:string) => origin + '/admin/courses/' + course + '/lessons/' + lesson + '/preview';

async function toolResult(run: () => Promise<unknown>) {
  try {
    const data = await run();
    return { content:[{ type:'text' as const, text:JSON.stringify(data) }] };
  } catch (error) {
    if (!(error instanceof FieldError)) console.error('mcp_content_operation_failed', error instanceof Error ? error.name : 'unknown');
    const message = error instanceof FieldError ? error.message : 'Не удалось выполнить операцию. Проверьте состояние курса перед повтором.';
    return { isError:true, content:[{ type:'text' as const, text:message }] };
  }
}
const authMetadata = { securitySchemes:[{type:'oauth2',scopes:[contentScope]}] };
const read = { readOnlyHint:true, destructiveHint:false, openWorldHint:false };
const write = { readOnlyHint:false, destructiveHint:false, openWorldHint:false };
const transport = createMcpHandler(() => {
  const server = new McpServer({name:'practico-lms',version:'1.0.0'});
  server.registerTool('list_courses', {
    description:'Найти курсы Practico и их идентификаторы.', inputSchema:z.object({}), _meta:authMetadata, annotations:read,
  }, () => toolResult(() => listCourses()));
  server.registerTool('create_course', {
    description:'Создать новый курс в статусе черновика.', inputSchema:z.strictObject({title,description:z.string().max(1800).default('')}), _meta:authMetadata, annotations:write,
  }, ({title, description}) => toolResult(async () => {
    const form = new FormData();
    form.set('title',title);
    form.set('description',description);
    const course = await createCourse(form);
    return {courseId:course.id, status:course.status, adminUrl:origin + '/admin/courses/' + course.id};
  }));
  server.registerTool('list_lessons', {
    description:'Посмотреть программу курса и идентификаторы уроков.', inputSchema:z.strictObject({courseId}), _meta:authMetadata, annotations:read,
  }, ({courseId}) => toolResult(async () => {
    const course = await getCourse(courseId);
    if (!course) throw new FieldError('Курс недоступен.');
    return course.lessons;
  }));
  server.registerTool('get_lesson', {
    description:'Прочитать последнюю рабочую версию урока. Используйте editToken для следующей правки.',
    inputSchema:z.strictObject(lessonKey), _meta:authMetadata, annotations:read,
  }, ({courseId,lessonId}) => toolResult(async () => {
    const editor = await getLessonEditor(courseId,lessonId);
    if (!editor) throw new FieldError('Урок недоступен.');
    const {content} = editor;
    return {courseId,lessonId, editToken:editor.editToken, hasDraft:editor.hasDraft, publishedVersion:editor.version,
      title:content.title, video:content.video, notes:{format:content.notesFormat,content:content.notes},
      quiz:content.quiz.map(({correct,...item}) => ({...item,correctIndex:correct === '' ? null : Number(correct)})),
      previewUrl:editor.hasDraft ? previewUrl(courseId,lessonId) : null};
  }));
  server.registerTool('create_lesson', {
    description:'Добавить черновик урока и получить ссылку на предпросмотр в кабинете администратора.',
    inputSchema:changes.extend({courseId,title}), _meta:authMetadata, annotations:write,
  }, ({courseId,...patch}) => toolResult(async () => {
    const editor = await getLessonEditor(courseId,null);
    if (!editor) throw new FieldError('Курс недоступен.');
    const id = await writeLesson(courseId,null,lessonForm(mergeLesson(editor.content,patch),''),false);
    return {courseId,lessonId:id,previewUrl:previewUrl(courseId,id)};
  }));
  server.registerTool('update_lesson', {
    description:'Сохранить только указанные поля в черновик. Сначала получите editToken через get_lesson. Передайте весь квиз, если меняете вопросы.',
    inputSchema:z.strictObject({...lessonKey,editToken:z.string().max(36),changes}), _meta:authMetadata, annotations:{...write,destructiveHint:true},
  }, ({courseId,lessonId,editToken,changes}) => toolResult(async () => {
    if (Object.keys(changes).length === 0) throw new FieldError('Укажите хотя бы одно изменение.');
    const editor = await getLessonEditor(courseId,lessonId);
    if (!editor) throw new FieldError('Урок недоступен.');
    const updated = mergeLesson(editor.content,changes);
    await writeLesson(courseId,lessonId,lessonForm(updated,editToken),false);
    return {courseId,lessonId,previewUrl:previewUrl(courseId,lessonId)};
  }));
  return server;
}, {legacy:'stateless'});

export const handleContentMcp = requireMcpAuth(auth, async (request, claims) => {
  if (typeof claims.sub !== 'string') return new Response(null,{status:403});
  const admin = await db.query('SELECT 1 FROM "user" WHERE id=$1 AND role=\'admin\' AND activated_at IS NOT NULL', [claims.sub]);
  if (!admin.rowCount) return new Response(null,{status:403});
  return transport.fetch(request);
}, {resource:mcpResource, requiredScopes:[contentScope], challengeScopes:[contentScope,'offline_access']});
