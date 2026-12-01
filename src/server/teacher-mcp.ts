import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { requireMcpAuth } from '@better-auth/mcp';
import { z } from 'zod';
import { quizLimits } from '../lib/quiz-format.ts';
import { auth, adminScope, contentScope, courseManagementScope, teacherMcpResource, teachingScope } from './auth.ts';
import { origin } from './config.ts';
import { availableIntervals, managedSlots, writeSlot } from './consultations.ts';
import { emptyTest, saveTest, testAttempts, testEditor, testList, testResult, type TestDraft } from './course-tests.ts';
import { db } from './db.ts';
import { dateInput, MOSCOW_TIME_ZONE } from './display.ts';
import { addTeacherFeedback, studentFeedback } from './feedback.ts';
import { privateRoster, resolveStudent, studentReference } from './mcp-students.ts';
import { homeworkDetail, homeworkLessons, homeworkList, reviewHomework, saveHomework, saveCourseHomework, teachingCourses } from './homework.ts';
import { registerReleaseTools } from './lesson-release-mcp.ts';
import { toolResult } from './mcp-result.ts';
import { registerCourseModules } from './course-modules-mcp.ts';
import { registerNps } from './nps-mcp.ts';
import { teacherMeetings } from './meetings.ts';
import { appendQuiz, buildQuiz, manualQuestion, publicQuiz, quizMaximum } from './quiz.ts';
import { markWritten, writtenAttempt, writtenInbox } from './written-reviews.ts';
import { activeCourseAssignment, teachingCourse } from './teaching.ts';
import { FieldError } from './validation.ts';

const instructions = 'Начни с list_my_groups. Для расписания занятий и Zoom используй list_my_classes. Для открытия уроков в своей группе используй get_lesson_release_settings и update_lesson_release_settings с ее assignmentId. Работай только с назначением assignmentId из этого списка и сверяй названия группы и курса перед записью. Для занятий указывай часовой пояс из list_my_classes. Для остальных действий используй время по Москве. Перед отменой записи укажи идентификатор бронирования и время и получи подтверждение преподавателя. Перед публикацией теста покажи вопросы и настройки из сохраненного черновика. Списки участников содержат только коды, действительные для вашей группы. Персональные данные, свободный текст участников и файлы доступны человеку внутри кабинета. Для письменных ответов используй list_written_reviews. Покажи ссылку из get_written_review преподавателю и сохраняй только выставленные им баллы. Для обезличенных оценок и причин используй get_nps_results.';
type Actor = {id:string;role:'admin'|'teacher'};
const _meta = {securitySchemes:[{type:'oauth2',scopes:[teachingScope]}]};
const read = {_meta,annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}};
const write = {_meta,annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}};
function permissions(actor:Actor) {
  const meta=actor.role==='admin' ? {securitySchemes:[{type:'oauth2',scopes:[contentScope,adminScope]}]} : _meta;
  return {
    read:{...read,_meta:meta}, write:{...write,_meta:meta},
    replace:{_meta:meta,annotations:{...write.annotations,destructiveHint:true}},
  };
}

async function teachingGroup(actor:Actor,id:string) {
  if (actor.role==='teacher') return groupFor(actor.id,id);
  const group=await activeCourseAssignment(id);
  if (!group) throw new FieldError('Группа недоступна.');
  return group;
}
const assignmentId = z.uuid().describe('Идентификатор назначения из list_my_groups');
const groupKey = {assignmentId};
const studentKey = {...groupKey,studentId:z.string().regex(/^st_[0-9a-f]{24}$/u).describe('Код участника для этой группы из list_group_students')};
const homeworkKey = {...groupKey,taskId:z.uuid()};
const testKey = {...groupKey,testId:z.uuid()};
const offset = z.number().int().nonnegative().default(0);
const requestId = z.uuid().describe('Новый UUID операции. При повторной отправке используй тот же идентификатор.');
const title = z.string().trim().min(1).max(160);
const groupUrl = (id:string)=>origin+'/teacher/'+id;
const testsUrl = (id:string)=>origin+'/manage-tests/'+id;

function pageOf<T>(items:T[],start:number,size=30) {
  const end=start+size;
  return {items:items.slice(start,end),total:items.length,nextOffset:end<items.length ? end : null};
}

function formOf(fields:Record<string,string|number|null>) {
  const form = new FormData();
  for (const [name,value] of Object.entries(fields)) form.set(name,value===null ? '' : String(value));
  return form;
}

async function groupFor(teacherId:string,id:string) {
  const group = await teachingCourse(teacherId,id);
  if (!group) throw new FieldError('Группа недоступна.');
  return group;
}

async function homeworkFor(actor:Actor,assignment:string,id:string) {
  const group=await teachingGroup(actor,assignment);
  if (!group.homework_enabled) throw new FieldError('Домашние задания выключены для группы.');
  const detail = await homeworkDetail(assignment,id);
  if (!detail) throw new FieldError('Задание недоступно.');
  return detail;
}

function registerHomework(server:McpServer,actor:Actor) {
  const {read,write,replace}=permissions(actor);
  function homeworkUrl(assignment:string,course:string,task:string,submission?:string) {
    return actor.role==='teacher' ? groupUrl(assignment)+'/'+task+(submission?'#submission-'+submission:'') : origin+'/admin/courses/'+course+'/homework/'+task;
  }
  const fields = {title,instructions:z.string().trim().min(1).max(16000),lessonId:z.uuid().nullable()};
  server.registerTool('list_homework',{
    ...read,description:'Найти задания выбранной группы и число работ на проверке.',
    inputSchema:z.strictObject({...groupKey,offset}),
  },({assignmentId,offset})=>toolResult(async()=>{
    const group=await teachingGroup(actor,assignmentId);
    if (!group.homework_enabled) throw new FieldError('Домашние задания выключены для группы.');
    const tasks=await homeworkList(assignmentId);
    return pageOf(tasks.map(task=>({taskId:task.id,title:task.title,lessonId:task.lesson_id,lessonNumber:task.lesson_position,
      canEdit:task.assignment_id===assignmentId,pending:task.pending,url:homeworkUrl(assignmentId,group.course_id,task.id)})),offset);
  }));
  server.registerTool('get_homework',{
    ...read,description:'Прочитать условие, привязку к уроку и версию задания для редактирования.',
    inputSchema:z.strictObject(homeworkKey),
  },({assignmentId,taskId})=>toolResult(async()=>{
    const {task}=await homeworkFor(actor,assignmentId,taskId);
    return {taskId,title:task.title,instructions:task.instructions,lessonId:task.lesson_id,revision:task.revision,
      canEdit:task.assignment_id===assignmentId,url:homeworkUrl(assignmentId,task.course_id,taskId)};
  }));
  server.registerTool('create_homework',{
    ...write,description:'Выдать домашнее задание назначенной группе. Идентификаторы уроков доступны в get_group.',
    inputSchema:z.strictObject({...groupKey,requestId,...fields,lessonId:fields.lessonId.default(null)}),
  },({assignmentId,requestId,title,instructions,lessonId})=>toolResult(async()=>{
    const group=await teachingGroup(actor,assignmentId);
    const form=formOf({request_id:requestId,assignment_id:assignmentId,title,instructions,lesson_id:lessonId});
    const id=actor.role==='admin' ? await saveCourseHomework(group.course_id,form,undefined,actor) : await saveHomework(actor.id,assignmentId,form);
    if (!id) throw new FieldError('Задание недоступно или отключено для группы.');
    return {taskId:id,url:homeworkUrl(assignmentId,group.course_id,id)};
  }));
  server.registerTool('update_homework',{
    ...replace,description:'Сохранить условие задания группы по текущей revision из get_homework. Передай полное условие и lessonId либо null.',
    inputSchema:z.strictObject({...homeworkKey,...fields,revision:z.number().int().positive()}),
  },({assignmentId,taskId,revision,title,instructions,lessonId})=>toolResult(async()=>{
    const group=await teachingGroup(actor,assignmentId);
    const {task}=await homeworkFor(actor,assignmentId,taskId);
    if (task.assignment_id!==assignmentId) throw new FieldError('Это задание всего курса.');
    const form=formOf({revision,title,instructions,lesson_id:lessonId});
    const id=actor.role==='admin' ? await saveCourseHomework(group.course_id,form,taskId,actor) : await saveHomework(actor.id,assignmentId,form,taskId);
    if (!id) throw new FieldError('Задание недоступно для редактирования.');
    return {taskId:id,url:homeworkUrl(assignmentId,group.course_id,id)};
  }));
  server.registerTool('list_homework_submissions',{
    ...read,description:'Найти работы на проверку и предыдущие попытки по заданию.',
    inputSchema:z.strictObject({...homeworkKey,status:z.enum(['pending','revision','accepted','all']).default('all'),offset}),
  },({assignmentId,taskId,status,offset})=>toolResult(async()=>{
    const {submissions}=await homeworkFor(actor,assignmentId,taskId);
    const rows=submissions.filter(row=>status==='all' || row.status===status);
    return {...pageOf(rows.map(row=>({submissionId:row.id,studentId:studentReference(actor.id,assignmentId,row.student_id),status:row.status,
      attempt:row.attempt,submittedAt:dateInput(row.submitted_at),fileCount:row.files.length})),offset),
      timeZone:MOSCOW_TIME_ZONE};
  }));
  server.registerTool('get_homework_submission',{
    ...read,description:'Проверить статус работы, наличие ответа, ссылки, комментария и число вложений. Содержимое работы доступно в кабинете.',
    inputSchema:z.strictObject({...homeworkKey,submissionId:z.uuid()}),
  },({assignmentId,taskId,submissionId})=>toolResult(async()=>{
    const {task,submissions}=await homeworkFor(actor,assignmentId,taskId);
    const row=submissions.find(item=>item.id===submissionId);
    if (!row) throw new FieldError('Работа недоступна.');
    return {submissionId,studentId:studentReference(actor.id,assignmentId,row.student_id),status:row.status,
      hasAnswer:Boolean(row.answer),hasWorkUrl:Boolean(row.work_url),hasFeedback:Boolean(row.feedback),fileCount:row.files.length,
      ...(actor.role==='teacher' ? {url:homeworkUrl(assignmentId,task.course_id,taskId,row.id)} : {taskUrl:homeworkUrl(assignmentId,task.course_id,taskId)}),
      submittedAt:dateInput(row.submitted_at),reviewedAt:dateInput(row.reviewed_at)||null,timeZone:MOSCOW_TIME_ZONE};
  }));
  if (actor.role==='teacher') server.registerTool('review_homework',{
    ...write,description:'Принять работу на проверке или вернуть на доработку. При revision укажи комментарий для участника.',
    inputSchema:z.strictObject({...homeworkKey,submissionId:z.uuid(),decision:z.enum(['accepted','revision']),feedback:z.string().max(4000).default('')}),
  },({assignmentId,taskId,submissionId,decision,feedback})=>toolResult(async()=>{
    const ok=await reviewHomework(actor.id,assignmentId,taskId,formOf({submission:submissionId,decision,feedback}));
    if (!ok) throw new FieldError('Работа недоступна.');
    return {submissionId,status:decision,url:groupUrl(assignmentId)+'/'+taskId+'#submission-'+submissionId};
  }));
}

const question = z.strictObject({
  prompt:z.string().max(quizLimits.prompt),
  kind:z.enum(['single','multiple','boolean','text','long','matching','exact']).optional(),
  options:z.array(z.string().max(quizLimits.answer)).max(quizLimits.choices).default([]),
  correct:z.string().regex(/^[0-7]?$/u).default('').describe('Индекс ответа с нуля строкой. Для boolean: 0 означает верно, 1 означает неверно.'),
  correctChoices:z.array(z.string().regex(/^[0-7]$/u)).max(quizLimits.choices).optional().describe('Для multiple передай индексы правильных вариантов строками.'),
  pairs:z.array(z.strictObject({left:z.string().max(quizLimits.answer),right:z.string().max(quizLimits.answer)})).min(2).max(quizLimits.choices).optional().describe('Пары для matching'),
  accepted:z.array(z.string().max(quizLimits.answer)).max(quizLimits.choices).optional().describe('Для exact укажи эталоны. Для text и long ответ проверяет преподаватель.'),
  explanation:z.string().max(quizLimits.explanation).default(''),
  points:z.number().int().min(1).max(quizLimits.points).optional(),
});
const quiz = z.array(question).max(quizLimits.questions);
const localDateTime = z.string().regex(/^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2})?$/u).describe('Московское время YYYY-MM-DDTHH:mm, пустая строка снимает ограничение');
const draftFields = z.strictObject({
  title,introduction:z.string().max(8000),quiz,passPercent:z.string().max(3).regex(/^\d*$/u).describe('Проходной балл строкой от 0 до 100'),
  attemptLimit:z.string().max(3).regex(/^\d*$/u).describe('Число попыток строкой от 1 до 100 или пустая строка для неограниченного числа'),
  opensAt:localDateTime,closesAt:localDateTime,shuffle:z.boolean(),showAnswers:z.boolean(),
});

function testForm(draft:TestDraft,requestId:string,editToken='') {
  const form=formOf({request_id:requestId,edit_token:editToken,title:draft.title,introduction:draft.introduction,
    pass_percent:draft.passPercent,attempt_limit:draft.attemptLimit,opens_at:draft.opensAt,closes_at:draft.closesAt});
  if (draft.shuffle) form.set('shuffle','on');
  if (draft.showAnswers) form.set('show_answers','on');
  appendQuiz(form,draft.quiz);
  return form;
}

function registerTests(server:McpServer,actor:Actor) {
  const {read,write,replace}=permissions(actor);
  async function entry(assignment:string,test:string) {
    await teachingGroup(actor,assignment);
    const editor=await testEditor(assignment,test);
    if (!editor) throw new FieldError('Тест недоступен.');
    return editor;
  }
  server.registerTool('list_tests',{
    ...read,description:'Список тестов назначенной группы с черновиками и опубликованными редакциями.',
    inputSchema:z.strictObject({...groupKey,offset}),
  },({assignmentId,offset})=>toolResult(async()=>{
    await teachingGroup(actor,assignmentId);
    return pageOf((await testList(assignmentId)).map(item=>({testId:item.id,title:item.title,version:item.version,hasDraftChanges:item.has_changes,
      state:item.version ? item.state : 'draft',url:testsUrl(assignmentId)+'/'+item.id})),offset);
  }));
  server.registerTool('get_test',{
    ...read,description:'Прочитать черновик, настройки, ответы и editToken для изменения или публикации теста.',
    inputSchema:z.strictObject(testKey),
  },({assignmentId,testId})=>toolResult(async()=>{
    const current=await entry(assignmentId,testId);
    return {testId,editToken:current.edit_token,version:current.version,hasDraftChanges:current.has_changes,draft:current.draft,
      timeZone:MOSCOW_TIME_ZONE,url:testsUrl(assignmentId)+'/'+testId};
  }));
  server.registerTool('preview_test',{
    ...read,description:'Проверить предложенные вопросы и показать формат, который видит участник. Поддерживает выбор, соответствие, письменные ответы на проверку и автопроверку по образцу.',
    inputSchema:z.strictObject({...groupKey,quiz}),
  },({assignmentId,quiz})=>toolResult(async()=>{
    await teachingGroup(actor,assignmentId);
    const questions=buildQuiz(quiz);
    if (!questions.length) throw new FieldError('Добавьте хотя бы один вопрос.');
    return {questions:publicQuiz(questions),maximum:quizMaximum(questions)};
  }));
  server.registerTool('create_test',{
    ...write,description:'Создать черновик теста группы. Можно передать вопросы, порог, время открытия и закрытия, лимит попыток, перемешивание и показ разбора.',
    inputSchema:z.strictObject({...groupKey,requestId,draft:draftFields.partial().required({title:true})}),
  },({assignmentId,requestId,draft})=>toolResult(async()=>{
    const id=await saveTest({...actor,assignedGroupsOnly:true},assignmentId,null,testForm({...emptyTest,...draft},requestId),false);
    if (!id) throw new FieldError('Тест недоступен.');
    return {testId:id,url:testsUrl(assignmentId)+'/'+id};
  }));
  server.registerTool('update_test',{
    ...replace,description:'Изменить черновик по editToken из get_test. Передай изменяемые поля. При замене вопросов передай весь список.',
    inputSchema:z.strictObject({...testKey,editToken:z.uuid(),changes:draftFields.partial()}),
  },({assignmentId,testId,editToken,changes})=>toolResult(async()=>{
    if (!Object.keys(changes).length) throw new FieldError('Укажите хотя бы одно изменение.');
    const {draft}=await entry(assignmentId,testId);
    const id=await saveTest({...actor,assignedGroupsOnly:true},assignmentId,testId,testForm({...draft,...changes},testId,editToken),false);
    if (!id) throw new FieldError('Тест недоступен.');
    return {testId:id,url:testsUrl(assignmentId)+'/'+id};
  }));
  server.registerTool('publish_test',{
    ...write,description:'Опубликовать сохраненный черновик теста выбранной группы. Возьми актуальный editToken из get_test. Прежние попытки сохраняют свою редакцию.',
    inputSchema:z.strictObject({...testKey,editToken:z.uuid()}),
  },({assignmentId,testId,editToken})=>toolResult(async()=>{
    const {draft}=await entry(assignmentId,testId);
    const id=await saveTest({...actor,assignedGroupsOnly:true},assignmentId,testId,testForm(draft,testId,editToken),true);
    if (!id) throw new FieldError('Тест недоступен.');
    return {testId:id,published:true,url:testsUrl(assignmentId)+'/'+id};
  }));
  const reviewKey={...groupKey,kind:z.enum(['quiz','test']),attemptId:z.uuid()};
  const reviewUrl=(kind:string,id:string)=>origin+'/manage-tests/reviews?kind='+kind+'&attempt='+id;
  async function scopedReview(assignment:string,kind:string,id:string) {
    await teachingGroup(actor,assignment);
    const attempt=await writtenAttempt(actor,kind,id);
    if (!attempt || attempt.assignment_id!==assignment) throw new FieldError('Попытка недоступна.');
    return attempt;
  }
  server.registerTool('list_written_reviews',{
    ...read,description:'Письменные ответы квизов и тестов группы. Возвращает статус и ссылку на попытку в кабинете.',
    inputSchema:z.strictObject({...groupKey,status:z.enum(['pending','reviewed']).default('pending'),offset}),
  },({assignmentId,status,offset})=>toolResult(async()=>{
    await teachingGroup(actor,assignmentId);
    const rows=await writtenInbox(actor,status==='pending',assignmentId);
    return pageOf(rows.map(row=>({kind:row.kind,attemptId:row.id,title:row.title,needsReview:row.needs_review,
      submittedAt:dateInput(row.submitted_at),url:reviewUrl(row.kind,row.id)})),offset);
  }));
  server.registerTool('get_written_review',{
    ...read,description:'Получить вопросы, максимальные баллы и личную ссылку для чтения ответов преподавателем в кабинете.',
    inputSchema:z.strictObject(reviewKey),
  },({assignmentId,kind,attemptId})=>toolResult(async()=>{
    const attempt=await scopedReview(assignmentId,kind,attemptId);
    return {title:attempt.title,needsReview:attempt.needs_review,maximum:attempt.maximum,score:attempt.needs_review?null:attempt.score,
      questions:attempt.quiz.filter(manualQuestion).map(q=>({id:q.id,prompt:q.prompt,maximum:q.points ?? 1,awarded:attempt.manual_marks[q.id]?.points ?? null})),
      url:reviewUrl(kind,attemptId)};
  }));
  server.registerTool('grade_written_review',{
    ...write,description:'Сохранить баллы и комментарии, которые преподаватель выставил после чтения работы в кабинете. Требуются оценки всех письменных вопросов.',
    inputSchema:z.strictObject({...reviewKey,marks:z.array(z.strictObject({id:z.uuid(),points:z.int().min(0).max(quizLimits.points),
      comment:z.string().max(2000).optional()})).min(1).max(quizLimits.questions)}),
  },({assignmentId,kind,attemptId,marks})=>toolResult(async()=>{
    const attempt=await scopedReview(assignmentId,kind,attemptId);
    const questions=attempt.quiz.filter(manualQuestion);
    if (marks.length!==questions.length || questions.some(q=>!marks.some(mark=>mark.id===q.id))) throw new FieldError('Выставьте баллы за каждый письменный вопрос.');
    const form=new FormData();
    for (const mark of marks) {
      form.set('points-'+mark.id,String(mark.points));
      if (mark.comment) form.set('comment-'+mark.id,mark.comment);
    }
    if (!await markWritten(actor,kind,attemptId,form)) throw new FieldError('Попытка недоступна.');
    return {attemptId,reviewed:true,url:reviewUrl(kind,attemptId)};
  }));
  server.registerTool('list_test_results',{
    ...read,description:'Список попыток опубликованного теста группы с баллами, версией и результатом.',
    inputSchema:z.strictObject({...testKey,offset}),
  },({assignmentId,testId,offset})=>toolResult(async()=>{
    if (!(await entry(assignmentId,testId)).version) throw new FieldError('Тест еще не опубликован.');
    const attempts=await testAttempts(assignmentId,testId);
    return {...pageOf(attempts.map(item=>({attemptId:item.id,studentId:studentReference(actor.id,assignmentId,item.student_id),version:item.version,
      score:item.needs_review?null:item.score,maximum:item.maximum,needsReview:item.needs_review,passed:item.needs_review?null:item.passed,submittedAt:dateInput(item.submitted_at)})),offset),timeZone:MOSCOW_TIME_ZONE,
      url:testsUrl(assignmentId)+'/'+testId+'?view=results'};
  }));
  server.registerTool('get_test_result',{
    ...read,description:'Баллы, верность решения и пояснения по вопросам попытки. Свободные ответы участника доступны человеку в кабинете.',
    inputSchema:z.strictObject({...testKey,attemptId:z.uuid()}),
  },({assignmentId,testId,attemptId})=>toolResult(async()=>{
    await teachingGroup(actor,assignmentId);
    const result=await testResult(assignmentId,testId,attemptId);
    if (!result) throw new FieldError('Результат недоступен.');
    return {attemptId,studentId:studentReference(actor.id,assignmentId,result.student_id),version:result.version,score:result.needs_review?null:result.score,needsReview:result.needs_review,maximum:result.maximum,
      passed:result.needs_review?null:result.passed,passPercent:result.pass_percent,submittedAt:dateInput(result.submitted_at),timeZone:MOSCOW_TIME_ZONE,
      questions:result.items.map(q=>({prompt:q.prompt,correct:q.manual && !q.mark?null:q.correct,correctText:q.correctText,explanation:q.explanation})),url:testsUrl(assignmentId)+'/'+testId+'?attempt='+attemptId};
  }));
}

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);
const availability = {
  ...groupKey,durationMinutes:z.number().int().positive(),
  windows:z.array(z.strictObject({date:z.iso.date(),from:time,until:time})).min(1).max(2000)
    .describe('Интервалы по Москве: дата YYYY-MM-DD, начало и конец HH:mm. 00:00 в конце означает полночь следующего дня.'),
};

function availabilityForm(input:{durationMinutes:number;windows:{date:string;from:string;until:string}[]},zoomUrl='') {
  const form=formOf({action:'add-availability',duration:input.durationMinutes,slot_zoom:zoomUrl});
  for (const window of input.windows) {
    form.append('window_date',window.date);
    form.append('window_from',window.from);
    form.append('window_until',window.until);
  }
  return form;
}

function registerConsultations(server:McpServer,actor:Actor) {
  const {read,write,replace}=permissions(actor);
  const url=(assignment:string,course:string)=>actor.role==='teacher' ? groupUrl(assignment)+'/consultations'
    : origin+'/admin/courses/'+course+'/calendar?assignment='+assignment+'&view=consultations';
  server.registerTool('list_consultation_slots',{
    ...read,description:'Свои консультации выбранной группы, свободное время, записи и история. Все времена московские.',
    inputSchema:z.strictObject({...groupKey,period:z.enum(['upcoming','past','all']).default('upcoming'),offset}),
  },({assignmentId,period,offset})=>toolResult(async()=>{
    const group=await teachingGroup(actor,assignmentId);
    const now=Date.now();
    const slots=(await managedSlots(group.group_id,actor.role==='teacher' ? actor.id : undefined)).filter(slot=>{
      const past=Boolean(slot.closed_at) || +slot.ends_at<=now;
      return period==='all' || past===(period==='past');
    });
    if (period==='past') slots.reverse();
    return {...pageOf(slots.map(slot=>({slotId:slot.id,bookingId:slot.booking_id,booked:Boolean(slot.booking_id),
      startsAt:dateInput(slot.starts_at),endsAt:dateInput(slot.ends_at),closed:Boolean(slot.closed_at),canClose:!slot.closed_at && +slot.starts_at>now,
      calendarBlock:slot.calendarBlock??null})),offset),timeZone:MOSCOW_TIME_ZONE,url:url(assignmentId,group.course_id)};
  }));
  server.registerTool('preview_consultation_slots',{
    ...read,description:'Проверить интервалы перед открытием записи, учесть подключенный Google Календарь и разбить свободное время на слоты.',
    inputSchema:z.strictObject({...availability,offset}),
  },({assignmentId,offset,...input})=>toolResult(async()=>{
    await teachingGroup(actor,assignmentId);
    const {slots,remainder}=await availableIntervals(actor.id,availabilityForm(input));
    return {...pageOf(slots.map(slot=>({startsAt:dateInput(slot.starts_at),endsAt:dateInput(slot.ends_at)})),offset),
      unusedMinutes:remainder,timeZone:MOSCOW_TIME_ZONE};
  }));
  server.registerTool('open_consultation_slots',{
    ...write,description:'Открыть время записи выбранной группы после проверки пересечений и Google Календаря. Можно указать свою ссылку Zoom.',
    inputSchema:z.strictObject({...availability,zoomUrl:z.string().max(1000).default('')}),
  },({assignmentId,zoomUrl,...input})=>toolResult(async()=>{
    const group=await teachingGroup(actor,assignmentId);
    const count=await writeSlot(actor.id,group.group_id,availabilityForm(input,zoomUrl),actor.role==='teacher' ? assignmentId : undefined);
    if (typeof count!=='number') throw new FieldError('Группа недоступна.');
    return {opened:count,url:url(assignmentId,group.course_id)};
  }));
  server.registerTool('close_consultation_slot',{
    ...replace,description:'Закрыть свое будущее время без записи. Для забронированного времени требуется отмена консультации.',
    inputSchema:z.strictObject({...groupKey,slotId:z.uuid()}),
  },({assignmentId,slotId})=>toolResult(async()=>{
    const group=await teachingGroup(actor,assignmentId);
    const result=await writeSlot(actor.id,group.group_id,formOf({action:'close-slot',slot_id:slotId}),actor.role==='teacher' ? assignmentId : undefined);
    if (result===false) throw new FieldError('Время недоступно.');
    return {slotId,closed:true,url:url(assignmentId,group.course_id)};
  }));
  server.registerTool('cancel_consultation',{
    ...replace,description:'Отменить свою запись участника и закрыть время. Покажи преподавателю номер записи и время, получи подтверждение и передай актуальные slotId и bookingId.',
    inputSchema:z.strictObject({...groupKey,slotId:z.uuid(),bookingId:z.uuid(),confirmed:z.literal(true)}),
  },({assignmentId,slotId,bookingId})=>toolResult(async()=>{
    const group=await teachingGroup(actor,assignmentId);
    const result=await writeSlot(actor.id,group.group_id,formOf({action:'cancel-slot-booking',slot_id:slotId,booking_id:bookingId}),actor.role==='teacher' ? assignmentId : undefined);
    if (result===false) throw new FieldError('Запись недоступна.');
    return {slotId,bookingId,cancelled:true,url:url(assignmentId,group.course_id)};
  }));
}

export function registerAdminTeaching(server:McpServer,adminId:string) {
  const actor={id:adminId,role:'admin'} as const;
  registerHomework(server,actor);
  registerTests(server,actor);
  registerConsultations(server,actor);
}

function buildTeacherServer(teacherId:string,courseManagement:boolean) {
  const actor={id:teacherId,role:'teacher'} as const;
  const server=new McpServer({name:'practico-teacher',version:'1.2.0'},{instructions:instructions+(courseManagement ? ' Настройки курсов с отдельным назначением администратора доступны в get_course_modules.' : '')});
  server.registerTool('list_my_groups',{
    ...read,description:'Курсы и группы, назначенные текущему преподавателю. Начни работу с этого списка.',
    inputSchema:z.strictObject({offset}),
  },({offset})=>toolResult(async()=>pageOf((await teachingCourses(teacherId)).map(row=>({
    assignmentId:row.id,course:row.title,group:row.group_name,pendingHomework:row.pending,url:groupUrl(row.id),
  })),offset)));
  server.registerTool('get_group',{
    ...read,description:'Название курса и группы, доступность домашних заданий, опубликованные уроки и ссылки на разделы кабинета.',
    inputSchema:z.strictObject(groupKey),
  },({assignmentId})=>toolResult(async()=>{
    const group=await groupFor(teacherId,assignmentId);
    const lessons=await homeworkLessons(group.course_id);
    return {assignmentId,course:group.title,group:group.group_name,homeworkEnabled:group.homework_enabled,lessons,
      urls:{students:groupUrl(assignmentId)+'/students',homework:group.homework_enabled ? groupUrl(assignmentId) : null,
        tests:testsUrl(assignmentId),consultations:groupUrl(assignmentId)+'/consultations'}};
  }));
  server.registerTool('list_my_classes',{
    ...read,description:'Личное расписание преподавателя по всем его группам или по одному назначению. Время каждого занятия в его timeZone. Для прошедших и отмененных занятий выбери archive.',
    inputSchema:z.strictObject({assignmentId:assignmentId.optional(),period:z.enum(['upcoming','archive','all']).default('upcoming'),offset}),
  },({assignmentId,period,offset})=>toolResult(async filter=>{
    if (assignmentId) await groupFor(teacherId,assignmentId);
    const meetings=await teacherMeetings(teacherId,period,assignmentId);
    const zones=new Set(meetings.map(m=>m.calendar_timezone));
    return {...pageOf(meetings.map(meeting=>({
      meetingId:meeting.id,assignmentId:meeting.assignment_id,title:meeting.title,course:meeting.course_title,group:meeting.group_name,
      lesson:meeting.lesson_title,timeZone:meeting.calendar_timezone,startsAt:dateInput(meeting.starts_at,meeting.calendar_timezone),endsAt:dateInput(meeting.ends_at,meeting.calendar_timezone),state:meeting.state,
      zoomUrl:meeting.zoom_url && filter(meeting.zoom_url)===meeting.zoom_url ? meeting.zoom_url : null,
      url:origin+'/teacher/schedule'+(meeting.state==='ended' || meeting.state==='cancelled' ? '?view=archive' : '')+'#meeting-'+meeting.id,
    })),offset),timeZone:zones.size>1?null:meetings[0]?.calendar_timezone ?? null};
  }));
  server.registerTool('list_group_students',{
    ...read,description:'Коды участников назначенной группы и число комментариев. Поиск по коду из этого списка.',
    inputSchema:z.strictObject({...groupKey,query:z.string().trim().max(254).default(''),offset}),
  },({assignmentId,query,offset})=>toolResult(async()=>{
    await groupFor(teacherId,assignmentId);
    const roster=await privateRoster(teacherId,assignmentId);
    return pageOf(roster.filter(row=>!query || row.studentId===query).map(({studentId,comments})=>({studentId,comments})),offset);
  }));
  server.registerTool('get_student_feedback',{
    ...read,description:'История обратной связи по коду участника. Возвращает даты, вид записи и связь с заданием.',
    inputSchema:z.strictObject({...studentKey,offset}),
  },({assignmentId,studentId,offset})=>toolResult(async()=>{
    await groupFor(teacherId,assignmentId);
    const internalId=await resolveStudent(teacherId,assignmentId,studentId);
    const rows=await studentFeedback(assignmentId,internalId);
    return {student:{studentId},feedback:pageOf(rows.map(row=>({id:row.id,kind:row.homework_id?'homework':'feedback',
      taskId:row.homework_id,createdAt:dateInput(row.created_at)})),offset,10),timeZone:MOSCOW_TIME_ZONE};
  }));
  server.registerTool('add_student_feedback',{
    ...write,description:'Сохранить личный комментарий преподавателя, доступный участнику выбранной группы.',
    inputSchema:z.strictObject({...studentKey,requestId,subject:title,message:z.string().trim().min(1).max(8000)}),
  },({assignmentId,studentId,requestId,subject,message})=>toolResult(async()=>{
    const internalId=await resolveStudent(teacherId,assignmentId,studentId);
    const id=await addTeacherFeedback(teacherId,assignmentId,internalId,formOf({request_id:requestId,subject,message}));
    if (!id) throw new FieldError('Участник недоступен.');
    return {feedbackId:id,studentId};
  }));
  registerReleaseTools(server,actor,teachingScope,courseManagement);
  if (courseManagement) registerCourseModules(server,actor,teachingScope);
  registerNps(server,teacherId,'teacher',true);
  registerHomework(server,actor);
  registerTests(server,actor);
  registerConsultations(server,actor);
  return server;
}

export const handleTeacherMcp=requireMcpAuth(auth,async(request,claims)=>{
  if (typeof claims.sub!=='string') return new Response(null,{status:403});
  const teacherId=claims.sub;
  const teacher=await db.query("SELECT 1 FROM \"user\" WHERE id=$1 AND role='teacher' AND activated_at IS NOT NULL",[teacherId]);
  if (!teacher.rowCount) return new Response(null,{status:403});
  return createMcpHandler(()=>buildTeacherServer(teacherId,typeof claims.scope==='string' && claims.scope.split(' ').includes(courseManagementScope)),{legacy:'stateless'}).fetch(request);
},{resource:teacherMcpResource,requiredScopes:[teachingScope],challengeScopes:[teachingScope,courseManagementScope,'offline_access']});
