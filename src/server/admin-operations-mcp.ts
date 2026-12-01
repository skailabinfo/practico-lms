import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { activateAssignment, addMembers, assignCourse, changeConsultationLimit, createGroup, getGroup, listGroups, publishCourse, resendInvite, revokeMember } from './admin.ts';
import { adminScope, contentScope, mailScope } from './auth.ts';
import { origin } from './config.ts';
import { setConsultationRoom } from './consultations.ts';
import { setCourseManager } from './course-settings.ts';
import { db } from './db.ts';
import { deleteConfirmed, deletionPreview } from './deletion.ts';
import { listEnrollmentKeys, revokeEnrollmentKey } from './enrollment-api.ts';
import { calendarSettings, disconnectCalendar } from './google-calendar.ts';
import { mcpConnections } from './oauth-form.ts';
import { courseHomework, saveCourseHomework } from './homework.ts';
import { setAssignmentHomework } from './homework-access.ts';
import { getLessonEditor, lessonForm, writeLesson } from './lesson-editor.ts';
import { dispatch, mailHistory, prepareDispatch, type MailAudience } from './mail-dispatch.ts';
import { deleteTemplate } from './mail-templates.ts';
import { meetingTeachers, scheduledMeetings, setScheduleZone, writeMeeting } from './meetings.ts';
import { groupMembers, participantLearning } from './participants.ts';
import { toolResult } from './mcp-result.ts';
import { studentReference } from './mcp-students.ts';
import { changeTeachingAssignment, inviteTeamMember, resendTeamInvitation } from './team.ts';
import { registerAdminTeaching } from './teacher-mcp.ts';
import { FieldError } from './validation.ts';

const id=z.uuid();
const group={groupId:id};
const member={...group,studentRef:z.string().regex(/^st_[0-9a-f]{24}$/u)};
const confirm=z.literal(true).describe('Передайте после подтверждения конкретного действия пользователем.');
const course={courseId:id};
const assignment={...group,assignmentId:id};
const title=z.string().trim().min(1).max(160);
const staffId=z.string().min(1).max(160);
const access=[contentScope,adminScope];
const meta={securitySchemes:[{type:'oauth2',scopes:access}]};
const read={_meta:meta,annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}};
const write={_meta:meta,annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}};
const replace={...write,annotations:{...write.annotations,destructiveHint:true}};
const external={...replace,annotations:{...replace.annotations,openWorldHint:true}};
const audience=z.discriminatedUnion('mode',[
  z.strictObject({mode:z.literal('group'),groupId:id}),
  z.strictObject({mode:z.literal('people'),people:z.array(z.strictObject(member)).min(1).max(500)}),
]);
const target=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.enum(['group','course','lesson']),id}),
  z.strictObject({kind:z.literal('participant'),...member}),
]);

function formOf(values:Record<string,string|number|null|undefined>) {
  const form=new FormData();
  for (const [key,value] of Object.entries(values)) if (value!==undefined) form.set(key,String(value??''));
  return form;
}
async function memberFor(actor:string,group:string,ref:string) {
  const person=(await groupMembers(group)).find(m=>studentReference(actor,group,m.id)===ref);
  if (!person) throw new FieldError('Участник недоступен.');
  return person;
}

export function registerAdminOperations(server:McpServer,adminId:string,authorized:boolean,mail:boolean) {
  server.registerTool('get_admin_capabilities',{...read,description:'Получить список разделов, разрешения администратора и личные ссылки для ввода данных в кабинете. Для расширения подключения подтвердите platform:manage.',
    inputSchema:z.strictObject({})},()=>authorized ? toolResult(async()=>({
      sections:['courses','lessons','groups','participants','team','homework','tests','schedule','consultations','integrations','integration_keys'],mail,
      privateForms:{participants:origin+'/admin/groups/participants',newStaff:origin+'/admin/team',issueSecretKey:origin+'/admin/api-keys',
        googleCalendar:origin+'/admin/profile?tab=integrations#google-calendar',password:origin+'/admin/profile'},
    })) : {isError:true,content:[{type:'text',text:'Подтвердите разрешение platform:manage для администрирования.'}],
      _meta:{'mcp/www_authenticate':[`Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${access.join(' ')}", error="insufficient_scope"`]}});
  if (!authorized) return;
  const actor={id:adminId,role:'admin'} as const;
  registerAdminTeaching(server,adminId);
  server.registerTool('publish_lesson',{...replace,description:'Опубликовать проверенный черновик урока по его editToken из get_lesson.',
    inputSchema:z.strictObject({...course,lessonId:id,editToken:id,confirmed:confirm})},({courseId,lessonId,editToken})=>toolResult(async()=>{
      const item=await getLessonEditor(courseId,lessonId);
      if (!item?.hasDraft || item.editToken!==editToken) throw new FieldError('Черновик изменился. Прочитайте урок еще раз.');
      await writeLesson(courseId,lessonId,lessonForm(item.content,editToken),true,actor);
      return {lessonId,published:true};
    }));
  server.registerTool('publish_course',{...replace,description:'Опубликовать курс с опубликованным уроком.',
    inputSchema:z.strictObject({...course,confirmed:confirm})},({courseId})=>toolResult(async()=>{await publishCourse(courseId,actor);return {courseId,published:true};}));
  server.registerTool('list_groups',{...read,description:'Найти группы по названию.',
    inputSchema:z.strictObject({query:z.string().max(160).default('')})},({query})=>toolResult(async()=>(await listGroups(query)).map(g=>({groupId:g.id,title:g.name,status:g.status}))));
  server.registerTool('create_group',{...write,description:'Создать учебную группу.',
    inputSchema:z.strictObject({title})},({title})=>toolResult(async()=>({groupId:(await createGroup(formOf({name:title}))).id})));
  server.registerTool('get_group',{...read,description:'Назначения курсов, статусы доступа, обезличенный список участников и адрес формы добавления или импорта.',
    inputSchema:z.strictObject({...group,offset:z.int().nonnegative().default(0)})},({groupId,offset})=>toolResult(async()=>{
      const data=await getGroup(groupId);
      if (!data) throw new FieldError('Группа недоступна.');
      const members=data.members.map(m=>({studentRef:studentReference(adminId,groupId,m.id),activated:Boolean(m.activated_at),revoked:Boolean(m.revoked_at),
        consultationLimit:m.consultation_limit,mailStatus:m.mail_status})).sort((a,b)=>a.studentRef.localeCompare(b.studentRef));
      return {groupId,title:data.group.name,assignments:data.assignments,members:members.slice(offset,offset+50),total:members.length,
        nextOffset:offset+50<members.length?offset+50:null,privateForm:origin+'/admin/groups/'+groupId,
        privateCsvUrl:origin+'/admin/groups/'+groupId+'/members.csv'};
    }));
  server.registerTool('assign_course',{...write,description:'Назначить группе опубликованный курс. Затем можно открыть доступ.',
    inputSchema:z.strictObject({...group,...course})},({groupId,courseId})=>toolResult(()=>assignCourse(groupId,courseId)));
  server.registerTool('activate_assignment',{...external,description:'Открыть курс группе. Участникам будут поставлены в очередь приглашения.',
    inputSchema:z.strictObject({...assignment,confirmed:confirm})},({groupId,assignmentId})=>toolResult(async()=>{await activateAssignment(groupId,assignmentId);return {assignmentId,active:true};}));
  server.registerTool('get_participant_progress',{...read,description:'Прогресс по курсам и результаты квизов по коду участника в группе.',
    inputSchema:z.strictObject(member)},({groupId,studentRef})=>toolResult(async()=>{
      const m=await memberFor(adminId,groupId,studentRef);
      const {courses,attempts}=await participantLearning(groupId,m.id);
      return {studentRef,courses:courses.map(c=>({title:c.course_title,total:c.total,completed:c.completed})),
        quizzes:attempts.map(a=>({lesson:a.title,course:a.course_title,score:a.score,maximum:a.maximum,version:a.version}))};
    }));
  server.registerTool('set_consultation_limit',{...replace,description:'Изменить количество консультаций участника в группе.',
    inputSchema:z.strictObject({...member,limit:z.int().nonnegative()})},({groupId,studentRef,limit})=>toolResult(async()=>{
      await changeConsultationLimit(groupId,(await memberFor(adminId,groupId,studentRef)).id,formOf({consultation_limit:limit}));return {studentRef,limit};
    }));
  server.registerTool('enroll_existing_participant',{...external,description:'Добавить участника по коду из исходной группы в другую группу. Открытый курс может отправить приглашение.',
    inputSchema:z.strictObject({...member,targetGroupId:id,limit:z.int().nonnegative().default(0),confirmed:confirm})},({groupId,studentRef,targetGroupId,limit})=>toolResult(async()=>{
      const m=await memberFor(adminId,groupId,studentRef);
      const added=await addMembers(targetGroupId,[{email:m.email,name:m.name,limit}]);
      return {added,studentRef:studentReference(adminId,targetGroupId,m.id)};
    }));
  server.registerTool('revoke_group_access',{...replace,description:'Отозвать доступ участника к группе.',
    inputSchema:z.strictObject({...member,confirmed:confirm})},({groupId,studentRef})=>toolResult(async()=>{
      await revokeMember(groupId,(await memberFor(adminId,groupId,studentRef)).id);return {revoked:true};
    }));
  server.registerTool('resend_participant_access',{...external,description:'Поставить повторное приглашение или ссылку на курс в очередь почты.',
    inputSchema:z.strictObject({...member,confirmed:confirm})},({groupId,studentRef})=>toolResult(async()=>{
      await resendInvite(groupId,(await memberFor(adminId,groupId,studentRef)).id);return {queued:true};
    }));
  server.registerTool('list_team',{...read,description:'Сотрудники и назначенные преподавателям группы. Контактные данные не возвращаются.',
    inputSchema:z.strictObject({})},()=>toolResult(async()=>(await db.query(`SELECT u.id,u.name,u.role,u.activated_at IS NOT NULL AS active,
      ARRAY(SELECT t.assignment_id FROM teaching_assignments t WHERE t.teacher_id=u.id ORDER BY t.assignment_id) AS assignments,
      ARRAY(SELECT m.course_id FROM course_managers m WHERE m.teacher_id=u.id ORDER BY m.course_id) AS managed_courses
      FROM "user" u WHERE role IN ('teacher','editor','admin') ORDER BY u.role,u.id`)).rows));
  server.registerTool('invite_staff',{...external,description:'Пригласить сотрудника по рабочему адресу с ролью преподавателя или редактора.',
    inputSchema:z.strictObject({name:title,workEmail:z.email().max(254),role:z.enum(['teacher','editor']),assignmentIds:z.array(id).max(500).default([]),confirmed:confirm})},
    ({name,workEmail,role,assignmentIds})=>toolResult(async()=>{
      const form=formOf({name,email:workEmail,role});for (const assignment of assignmentIds) form.append('assignment',assignment);
      return {staffId:await inviteTeamMember(form),queued:true};
    }));
  server.registerTool('resend_staff_invitation',{...external,description:'Повторно пригласить сотрудника, который еще не активировал аккаунт.',
    inputSchema:z.strictObject({staffId,confirmed:confirm})},({staffId})=>toolResult(async()=>{await resendTeamInvitation(staffId);return {queued:true};}));
  server.registerTool('set_teacher_assignment',{...replace,description:'Назначить преподавателя на группу курса или снять назначение.',
    inputSchema:z.strictObject({teacherId:staffId,assignmentId:id,enabled:z.boolean(),confirmed:confirm})},({teacherId,assignmentId,enabled})=>toolResult(async()=>{
      await changeTeachingAssignment(formOf({id:teacherId,assignment:assignmentId}),enabled);return {teacherId,assignmentId,enabled};
    }));
  server.registerTool('set_course_manager',{...replace,description:'Выдать или снять отдельные права администратора курса у преподавателя.',
    inputSchema:z.strictObject({...course,teacherId:staffId,enabled:z.boolean(),confirmed:confirm})},({courseId,teacherId,enabled})=>toolResult(async()=>{
      if (!await setCourseManager(actor,courseId,teacherId,enabled)) throw new FieldError('Курс недоступен.');return {courseId,teacherId,enabled};
    }));
  server.registerTool('list_course_homework',{...read,description:'Все задания курса, их текущие revision и привязки к уроку и группе.',
    inputSchema:z.strictObject(course)},({courseId})=>toolResult(async()=>(await courseHomework(courseId)).map(t=>({
      id:t.id,courseId:t.course_id,assignmentId:t.assignment_id,lessonId:t.lesson_id,title:t.title,instructions:t.instructions,revision:t.revision,
    }))));
  server.registerTool('save_course_homework',{...replace,description:'Создать задание курса или группы с новым taskId и revision 0. Для изменения передайте текущую revision.',
    inputSchema:z.strictObject({...course,taskId:id,revision:z.int().nonnegative(),assignmentId:id.nullable(),lessonId:id.nullable(),title,instructions:z.string().min(1).max(16000)})},
    ({courseId,taskId,revision,assignmentId,lessonId,title,instructions})=>toolResult(async()=>{
      if (revision && (await courseHomework(courseId,taskId))[0]?.assignment_id!==assignmentId) throw new FieldError('Проверьте назначение задания.');
      const saved=await saveCourseHomework(courseId,formOf({request_id:taskId,revision,assignment_id:assignmentId,lesson_id:lessonId,title,instructions}),revision ? taskId : undefined,actor);
      if (!saved) throw new FieldError('Задание недоступно.');return {taskId:saved,url:origin+'/admin/courses/'+courseId+'/homework/'+saved};
    }));
  server.registerTool('set_group_homework_access',{...replace,description:'Открыть, скрыть или наследовать домашние задания в группе курса.',
    inputSchema:z.strictObject({...course,assignmentId:id,mode:z.enum(['on','off','inherit'])})},({courseId,assignmentId,mode})=>toolResult(async()=>{
      if (!await setAssignmentHomework('course',courseId,formOf({assignment_id:assignmentId,homework:mode}),actor)) throw new FieldError('Назначение недоступно.');
      return {assignmentId,mode};
    }));
  server.registerTool('get_group_schedule',{...read,description:'Часовой пояс, встречи, ссылки подключения и доступные для назначения преподаватели группы курса.',
    inputSchema:z.strictObject({assignmentId:id})},({assignmentId})=>toolResult(async filter=>{
      const [meetings,teachers,assignment]=await Promise.all([scheduledMeetings(assignmentId),meetingTeachers(assignmentId),
        db.query<{calendar_timezone:string}>('SELECT calendar_timezone FROM course_assignments WHERE id=$1',[assignmentId])]);
      return {timeZone:assignment.rows[0]?.calendar_timezone ?? null,meetings:meetings.map(m=>({...m,zoom_url:m.zoom_url && filter(m.zoom_url)===m.zoom_url ? m.zoom_url : null})),teachers:teachers.map(({id,name})=>({id,name}))};
    }));
  server.registerTool('set_group_schedule_timezone',{...replace,description:'Сменить часовой пояс календаря курса для одной группы. Время уже запланированных встреч сохраняется.',
    inputSchema:z.strictObject({...course,assignmentId:id,timeZone:z.string().max(80),previousTimeZone:z.string().max(80)})},
    ({courseId,assignmentId,timeZone,previousTimeZone})=>toolResult(async()=>{
      await setScheduleZone(courseId,assignmentId,actor,timeZone,previousTimeZone);
      return {assignmentId,timeZone};
    }));
  server.registerTool('save_meeting',{...replace,description:'Добавить или изменить встречу группы. Время YYYY-MM-DDTHH:mm. Передайте timeZone из get_group_schedule. При пропуске используется московское время. Для изменения передайте meetingId.',
    inputSchema:z.strictObject({...course,assignmentId:id,meetingId:id.optional(),lessonId:id.nullable(),teacherId:staffId.nullable(),title,startsAt:z.string().max(16),endsAt:z.string().max(16),zoomUrl:z.string().max(1000),timeZone:z.string().max(80).optional()})},
    ({courseId,assignmentId,meetingId,lessonId,teacherId,title,startsAt,endsAt,zoomUrl,timeZone})=>toolResult(async()=>{
      await writeMeeting(courseId,formOf({action:'save',assignment_id:assignmentId,meeting_id:meetingId,lesson_id:lessonId,teacher_id:teacherId,...(timeZone?{calendar_timezone:timeZone}:{}),title,starts_at:startsAt,ends_at:endsAt,zoom_url:zoomUrl}),actor);
      return {assignmentId,url:origin+'/admin/courses/'+courseId+'/calendar?assignment='+assignmentId};
    }));
  server.registerTool('cancel_meeting',{...replace,description:'Отменить выбранную встречу в расписании группы.',
    inputSchema:z.strictObject({...course,assignmentId:id,meetingId:id,confirmed:confirm})},({courseId,assignmentId,meetingId})=>toolResult(async()=>{
      await writeMeeting(courseId,formOf({action:'cancel',assignment_id:assignmentId,meeting_id:meetingId}),actor);return {meetingId,cancelled:true};
    }));
  server.registerTool('set_consultation_room',{...replace,description:'Назначить постоянную ссылку Zoom группы для консультаций администратора.',
    inputSchema:z.strictObject({...group,zoomUrl:z.string().max(1000)})},({groupId,zoomUrl})=>toolResult(async()=>{await setConsultationRoom(groupId,formOf({room_url:zoomUrl}));return {groupId};}));
  async function targetId(t:z.infer<typeof target>) {return t.kind==='participant' ? (await memberFor(adminId,t.groupId,t.studentRef)).id : t.id;}
  server.registerTool('preview_deletion',{...read,description:'Проверить последствия удаления курса, группы, урока или участника. Вернуть stamp для подтверждения.',
    inputSchema:z.strictObject({target})},({target})=>toolResult(async()=>{
      const preview=await deletionPreview(target.kind,await targetId(target));if (!preview) throw new FieldError('Объект недоступен.');
      return {target,consequence:preview.consequence,counts:preview.counts,stamp:preview.stamp};
    }));
  server.registerTool('confirm_deletion',{...replace,description:'Удалить объект после проверки последствий. Передайте stamp из preview_deletion.',
    inputSchema:z.strictObject({target,stamp:z.string().regex(/^[a-f0-9]{64}$/u),confirmed:confirm})},({target,stamp})=>toolResult(async()=>{
      const {state}=await deleteConfirmed(target.kind,await targetId(target),stamp);return {state};
    }));
  server.registerTool('get_admin_integrations',{...read,description:'Посмотреть состояние своего Google Календаря и список подключенных MCP-клиентов.',
    inputSchema:z.strictObject({})},()=>toolResult(async()=>{
      const [calendar,clients]=await Promise.all([calendarSettings(adminId),mcpConnections(adminId,contentScope)]);
      return {calendar:{configured:Boolean(calendar.client_id),connected:calendar.connected,needsReconnect:Boolean(calendar.needs_reconnect)},
        clients:clients.map(client=>client.name),privateForm:origin+'/admin/profile?tab=integrations'};
    }));
  server.registerTool('disconnect_my_calendar',{...replace,description:'Отвязать свой Google Календарь от проверки доступности консультаций.',
    inputSchema:z.strictObject({confirmed:confirm})},()=>toolResult(async()=>{
      await disconnectCalendar(adminId);
      return {connected:false};
    }));
  server.registerTool('list_enrollment_keys',{...read,description:'Посмотреть назначения и состояние ключей зачисления. Для выпуска секрета откройте privateForms.issueSecretKey.',
    inputSchema:z.strictObject({})},()=>toolResult(async()=>(await listEnrollmentKeys()).map(k=>({keyId:k.id,name:k.name,groupId:k.group_id,courseId:k.course_id,scope:k.assignment_id?'course':k.group_id?'group':'profile',revoked:Boolean(k.revoked_at),lastUsed:k.last_used_at,limit:k.consultation_limit}))));
  server.registerTool('revoke_enrollment_key',{...replace,description:'Отозвать ключ автоматического зачисления.',
    inputSchema:z.strictObject({keyId:id,confirmed:confirm})},({keyId})=>toolResult(async()=>{await revokeEnrollmentKey(keyId);return {keyId,revoked:true};}));
  if (!mail) return;
  const mailMeta={securitySchemes:[{type:'oauth2',scopes:[...access,mailScope]}]};
  async function resolveAudience(input:z.infer<typeof audience>):Promise<MailAudience> {
    if (input.mode==='group') return input;
    return {mode:'people',people:await Promise.all(input.people.map(async p=>({groupId:p.groupId,userId:(await memberFor(adminId,p.groupId,p.studentRef)).id})))};
  }
  server.registerTool('list_mail_history',{...read,_meta:mailMeta,description:'Последние 100 отправок и автоматических приглашений. Вернуть только тему, группы, дату и количество писем по статусам.',
    inputSchema:z.strictObject({})},()=>toolResult(async()=>(await mailHistory()).map(h=>({
      subject:h.subject,groups:h.name,purpose:h.purpose,createdAt:h.created_at,total:h.total,sent:h.sent,
      queued:h.total-h.sent-h.failed-h.cancelled,failed:h.failed,cancelled:h.cancelled,
    }))));
  server.registerTool('preview_mail_dispatch',{...read,_meta:mailMeta,description:'Проверить аудиторию письма. Вернуть тему, число получателей, число пропущенных и версию списка.',
    inputSchema:z.strictObject({templateId:id,audience})},({templateId,audience})=>toolResult(async()=>{
      const p=await prepareDispatch(templateId,await resolveAudience(audience));return {subject:p.template.subject,purpose:p.template.purpose,count:p.recipients.length,excluded:p.excluded,version:p.version};
    }));
  server.registerTool('send_mail',{...external,_meta:mailMeta,description:'Поставить письма в очередь после подтверждения предпросмотра. При повторе используйте тот же requestId.',
    inputSchema:z.strictObject({templateId:id,audience,requestId:id,version:z.string().regex(/^[a-f0-9]{64}$/u),confirmed:confirm})},({templateId,audience,requestId,version})=>toolResult(async()=>{
      await dispatch(templateId,await resolveAudience(audience),requestId,version);return {requestId,queued:true};
    }));
  server.registerTool('delete_mail_template',{...replace,_meta:mailMeta,description:'Удалить пользовательский шаблон по его revision.',
    inputSchema:z.strictObject({id,revision:id,confirmed:confirm})},({id,revision})=>toolResult(async()=>{await deleteTemplate(id,revision);return {id,deleted:true};}));
}
