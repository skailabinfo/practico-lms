import type { McpServer } from '@modelcontextprotocol/server';
import { npsReasons } from '../lib/nps-reasons.ts';
import { origin } from './config.ts';
import { z } from 'zod';
import { contentScope, courseManagementScope, teachingScope } from './auth.ts';
import { toolResult } from './mcp-result.ts';
import { saveSurvey, surveyLibrary, surveySettings } from './nps.ts';
import { npsResults, reportPageSize } from './nps-results.ts';
import { FieldError } from './validation.ts';

export function registerNps(server:McpServer,id:string,role:'admin'|'teacher',authorized:boolean) {
  const scopes=role==='admin'?[contentScope,courseManagementScope]:[teachingScope];
  const meta={securitySchemes:[{type:'oauth2',scopes}]};
  const read={_meta:meta,annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}};
  // Older clients initially request only content:write. Advertise the tools, then request consent before any read or write.
  const invoke=(run:()=>Promise<unknown>)=>authorized ? toolResult(run) : {
    isError:true,content:[{type:'text' as const,text:'Подтвердите разрешение на управление курсами для работы с NPS.'}],
    _meta:{'mcp/www_authenticate':[
      `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${scopes.join(' ')}", error="insufficient_scope", error_description="Course management consent required"`,
    ]},
  };
  server.registerTool('get_nps_results',{
    ...read,description:(role==='admin'?'Индекс NPS и ответы по всем курсам.':'Индекс NPS и ответы, адресованные преподавателю в действующих назначениях.')+
      ' Возвращает каждую оценку и выбранную причину, по 25 на странице. Оригиналы комментариев доступны человеку в кабинете. Для всех ответов продолжай до total.',
    inputSchema:z.strictObject({courseId:z.uuid().optional(),assignmentId:z.uuid().optional(),surveyId:z.uuid().optional(),...(role==='admin'?{teacherId:z.string().min(1).max(160).optional()}:{}),page:z.int().min(1).max(1000000).default(1)}),
  },filters=>invoke(async()=>{
    const report=await npsResults(id,{...filters,teacherId:typeof filters.teacherId==='string'?filters.teacherId:undefined},'mcp');
    return {...report,teachers:report.teachers.map(t=>({id:t.id})),reasonLabels:npsReasons,
      nextPage:filters.page*reportPageSize<report.total ? filters.page+1 : null};
  }));
  if (role!=='admin') return;
  server.registerTool('list_nps_surveys',{
    ...read,description:'Настройки, идентификаторы, revision и число ответов NPS-опросов курса.',inputSchema:z.strictObject({courseId:z.uuid()}),
  },({courseId})=>invoke(async()=>(await surveyLibrary(courseId)).map(s=>({
    id:s.id,course_id:s.course_id,lesson_id:s.lesson_id,assignment_id:s.assignment_id,meeting_id:s.meeting_id,revision:s.revision,
    title:s.title,question:s.question,low_label:s.low_label,high_label:s.high_label,comment_mode:s.comment_mode,
    comment_prompt:s.comment_prompt,named:false,is_open:s.is_open,responses:s.responses,
  }))));
  server.registerTool('save_nps_survey',{
    _meta:meta,annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false},
    description:'Создать или изменить опрос без подписей. Для создания передайте новый UUID, revision 0 и полные настройки. Для изменения возьмите revision и привязку из list_nps_surveys. isOpen открывает или закрывает прием.',
    inputSchema:z.strictObject({
      surveyId:z.uuid(),courseId:z.uuid(),revision:z.int().nonnegative(),lessonId:z.uuid().nullable(),assignmentId:z.uuid().nullable(),meetingId:z.uuid().nullable().optional(),
      title:z.string().min(1).max(160),question:z.string().min(1).max(500),lowLabel:z.string().min(1).max(80),
      highLabel:z.string().min(1).max(80),commentMode:z.enum(['optional','required','off']),commentPrompt:z.string().max(240),
      named:z.literal(false).optional().describe('Совместимость со старыми клиентами. Ответы всегда без подписи.'),isOpen:z.boolean(),
    }),
  },input=>invoke(async()=>{
    const form=new FormData();
    for (const [key,value] of Object.entries({title:input.title,question:input.question,low_label:input.lowLabel,high_label:input.highLabel,
      comment_mode:input.commentMode,comment_prompt:input.commentPrompt})) form.set(key,value);
    if (input.isOpen) form.set('is_open','on');
    const saved=await saveSurvey(id,input.surveyId,input.courseId,input.revision,input.lessonId,input.assignmentId,surveySettings(form),input.meetingId ?? null);
    if (!saved) throw new FieldError('Опрос недоступен.');
    return {surveyId:saved};
  }));
}
