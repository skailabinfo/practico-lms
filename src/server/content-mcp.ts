import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { requireMcpAuth } from '@better-auth/mcp';
import { z } from 'zod';
import { auth, adminScope, courseManagementScope, appearanceScope, contentScope, mailScope, mcpResource } from './auth.ts';
import { registerAdminOperations } from './admin-operations-mcp.ts';
import { registerReleaseTools } from './lesson-release-mcp.ts';
import { registerNps } from './nps-mcp.ts';
import { registerCourseModules } from './course-modules-mcp.ts';
import { toolResult } from './mcp-result.ts';
import { appearanceInstructions, appearanceRequestLimit, registerAppearanceTools } from './appearance-mcp.ts';
import { createCourse, getCourse, listCourses } from './admin.ts';
import { getTemplate, listTemplates, saveTemplate } from './mail-templates.ts';
import { origin } from './config.ts';
import { db } from './db.ts';
import { authoringGuide, authoringInstructions, notesGuidance } from './lesson-authoring.ts';
import { getLessonEditor, lessonForm, writeLesson, type LessonDraft } from './lesson-editor.ts';
import { maxNotesLength } from './notes.ts';
import { quizLimits, type QuizDraft } from '../lib/quiz-format.ts';
import { buildQuiz } from './quiz.ts';
import { FieldError, youtubeId } from './validation.ts';

const courseId = z.uuid();
const lessonKey = { courseId, lessonId:z.uuid() };
const title = z.string().trim().min(1).max(160);
const answerText = z.string().trim().min(1).max(quizLimits.answer);
const correctIndex = z.number().int().min(0).max(quizLimits.choices-1);
const question = z.strictObject({
  prompt:z.string().trim().min(1).max(quizLimits.prompt),
  kind:z.enum(['single','multiple','boolean','text','long','matching','exact']).optional().describe('По умолчанию single'),
  options:z.array(answerText).min(2).max(quizLimits.choices).optional(),
  correctIndex:correctIndex.optional().describe('Индекс с нуля для single. Для boolean 0 означает верно, 1 означает неверно'),
  correctIndices:z.array(correctIndex).min(2).max(quizLimits.choices).optional().describe('Для multiple укажите индексы всех правильных вариантов'),
  pairs:z.array(z.strictObject({left:answerText,right:answerText})).min(2).max(quizLimits.choices).optional().describe('Пары для matching'),
  accepted:z.array(answerText).min(1).max(quizLimits.choices).optional().describe('Для exact укажите ответы для автоматической проверки. text и long проверяет преподаватель.'),
  points:z.number().int().min(1).max(quizLimits.points).optional(),
  explanation:z.string().max(quizLimits.explanation).default(''),
});
function fromMcpQuestion({prompt,kind,options,correctIndex,correctIndices,accepted,pairs,points,explanation}:z.infer<typeof question>):QuizDraft {
  return {prompt,kind,options:options ?? [],correct:correctIndex === undefined ? '' : String(correctIndex),
    correctChoices:correctIndices?.map(String),accepted,pairs,points,explanation};
}
function toMcpQuestion({correct,correctChoices,...item}:QuizDraft) {
  if (item.kind === 'multiple') return {...item,correctIndices:(correctChoices ?? []).map(Number)};
  if (item.kind && ['text','exact','long','matching'].includes(item.kind)) return item;
  return {...item,correctIndex:correct === '' ? null : Number(correct)};
}
const changes = z.strictObject({
  title:title.optional(),
  video:z.string().trim().max(600).optional().describe('Ссылка на YouTube. Пустая строка удаляет видео'),
  notes:z.discriminatedUnion('format', [
    z.strictObject({format:z.literal('markdown'), content:z.string().max(maxNotesLength.markdown)}),
    z.strictObject({format:z.literal('html'), content:z.string().max(maxNotesLength.html)}),
  ]).optional().describe(notesGuidance),
  quiz:z.array(question).max(quizLimits.questions).optional().describe('Полный новый квиз. Пустой список очищает квиз'),
});
type Changes = z.infer<typeof changes>;
function mergeLesson(previous: LessonDraft, patch: Changes): LessonDraft {
  if (patch.video !== undefined) youtubeId(patch.video);
  const quiz = patch.quiz?.map(fromMcpQuestion);
  if (quiz) buildQuiz(quiz);
  return {
    title:patch.title ?? previous.title, video:patch.video ?? previous.video,
    notesFormat:patch.notes?.format ?? previous.notesFormat, notes:patch.notes?.content ?? previous.notes,
    quiz:quiz ?? previous.quiz,
  };
}
const previewUrl = (course:string, lesson:string) => origin + '/admin/courses/' + course + '/lessons/' + lesson + '/preview';

const authMetadata = { securitySchemes:[{type:'oauth2',scopes:[contentScope]}] };
const read = { readOnlyHint:true, destructiveHint:false, openWorldHint:false };
const write = { readOnlyHint:false, destructiveHint:false, openWorldHint:false };
const buildTransport = (includeMail:boolean,includeAppearance:boolean,managerId:string|undefined,courseManagement:boolean,platform:boolean) => createMcpHandler(() => {
  const server = new McpServer({name:'practico-lms',version:'1.4.0'}, {instructions:authoringInstructions+(includeAppearance ? appearanceInstructions : '')+
    (courseManagement ? ' Для открытия уроков сначала прочитай get_lesson_release_settings, затем используй update_lesson_release_settings.' : '')});
  server.registerTool('get_authoring_guide', {
    description:'Перед созданием или правкой материала получи правила конспектов Practico, фирменный HTML/CSS-шаблон, ограничения медиа и порядок проверки черновика.',
    inputSchema:z.strictObject({}), _meta:authMetadata, annotations:read,
  }, () => toolResult(async () => authoringGuide));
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
    return course.lessons.map(({id,title,position,version,has_draft,has_quiz})=>({id,title,position,version,has_draft,has_quiz}));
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
      quiz:content.quiz.map(toMcpQuestion),
      previewUrl:editor.hasDraft ? previewUrl(courseId,lessonId) : null};
  }));
  server.registerTool('create_lesson', {
    description:'Создать черновик урока с подготовленными материалами. Перед версткой вызови get_authoring_guide. После записи проверь содержимое через get_lesson и верни previewUrl для одобрения.',
    inputSchema:changes.extend({courseId,title}), _meta:authMetadata, annotations:write,
  }, ({courseId,...patch}) => toolResult(async () => {
    const editor = await getLessonEditor(courseId,null);
    if (!editor) throw new FieldError('Курс недоступен.');
    const {id,editToken} = await writeLesson(courseId,null,lessonForm(mergeLesson(editor.content,patch),''),false);
    return {courseId,lessonId:id,editToken,status:'draft',previewUrl:previewUrl(courseId,id)};
  }));
  server.registerTool('update_lesson', {
    description:'Сохранить измененные поля в черновик. Для конспекта используй get_authoring_guide. Прочитай get_lesson для текущего editToken. При правке квиза передай его целиком. После записи сверь версию через get_lesson и верни previewUrl.',
    inputSchema:z.strictObject({...lessonKey,editToken:z.string().max(36),changes}), _meta:authMetadata, annotations:{...write,destructiveHint:true},
  }, ({courseId,lessonId,editToken,changes}) => toolResult(async () => {
    if (Object.keys(changes).length === 0) throw new FieldError('Укажите хотя бы одно изменение.');
    const editor = await getLessonEditor(courseId,lessonId);
    if (!editor) throw new FieldError('Урок недоступен.');
    const updated = mergeLesson(editor.content,changes);
    const saved = await writeLesson(courseId,lessonId,lessonForm(updated,editToken),false);
    return {courseId,lessonId,editToken:saved.editToken,status:'draft',previewUrl:previewUrl(courseId,lessonId)};
  }));
  if (managerId) registerAdminOperations(server,managerId,platform,includeMail);
  if (managerId) registerNps(server,managerId,'admin',courseManagement);
  if (managerId && courseManagement) {
    const actor={id:managerId,role:'admin'} as const;
    registerCourseModules(server,actor,contentScope);
    registerReleaseTools(server,actor,contentScope,true);
  }
  if (managerId && includeAppearance) registerAppearanceTools(server,managerId);
  if (includeMail) {
    const meta={securitySchemes:[{type:'oauth2',scopes:[contentScope,mailScope]}]};
    const copy={subject:z.string().min(1).max(160),body:z.string().min(1).max(120000),format:z.enum(['text','html'])};
    server.registerTool('list_mail_templates',{description:'Найти шаблоны писем по теме и назначению: message, invite, access.',inputSchema:z.strictObject({}),_meta:meta,annotations:read},
      ()=>toolResult(async()=>(await listTemplates()).map(t=>({id:t.id,subject:t.subject,purpose:t.purpose,format:t.format,revision:t.revision}))));
    server.registerTool('get_mail_template',{description:'Прочитать исходный HTML или текст шаблона и revision для сохранения.',inputSchema:z.strictObject({id:z.uuid()}),_meta:meta,annotations:read},
      ({id})=>toolResult(()=>getTemplate(id)));
    const instructions='Подстановки {{имя}}, {{email}}, {{группа}}; {{курс}} только в письмах доступа. Используйте HTML-фрагмент с inline-стилями. Practico добавляет кнопку и персональные данные входа при отправке. После сохранения проверьте через get_mail_template.';
    server.registerTool('create_mail_template',{description:'Создать обычный шаблон письма. '+instructions,inputSchema:z.strictObject(copy),_meta:meta,annotations:write},
      input=>toolResult(()=>saveTemplate(input)));
    server.registerTool('update_mail_template',{description:'Изменить шаблон по текущей revision из get_mail_template. Изменения системного шаблона применяются к новым письмам. '+instructions,
      inputSchema:z.strictObject({...copy,id:z.uuid(),revision:z.uuid()}),_meta:meta,annotations:{...write,destructiveHint:true}},input=>toolResult(()=>saveTemplate(input)));
  }
  return server;
}, {legacy:'stateless',maxRequestBodySize:includeAppearance ? appearanceRequestLimit : undefined});

export const handleContentMcp = requireMcpAuth(auth, async (request, claims) => {
  if (typeof claims.sub !== 'string') return new Response(null,{status:403});
  const admin = await db.query('SELECT role FROM "user" WHERE id=$1 AND role IN (\'admin\',\'editor\') AND activated_at IS NOT NULL', [claims.sub]);
  if (!admin.rowCount) return new Response(null,{status:403});
  const scopes = admin.rows[0].role==='admin' && typeof claims.scope==='string' ? claims.scope.split(' ') : [];
  const transport = buildTransport(scopes.includes(mailScope),scopes.includes(appearanceScope),
    admin.rows[0].role==='admin' ? claims.sub : undefined,scopes.includes(courseManagementScope),scopes.includes(adminScope));
  return transport.fetch(request);
}, {resource:mcpResource, requiredScopes:[contentScope], challengeScopes:[contentScope,mailScope,appearanceScope,courseManagementScope,adminScope,'offline_access']});
