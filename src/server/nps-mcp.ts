import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { contentScope, courseManagementScope, teachingScope } from './auth.ts';
import { toolResult } from './mcp-result.ts';
import { saveSurvey, surveyLibrary, surveySettings } from './nps.ts';
import { npsResults } from './nps-results.ts';
import { FieldError } from './validation.ts';

export function registerNps(server:McpServer,id:string,role:'admin'|'teacher') {
  const scopes=role==='admin'?[contentScope,courseManagementScope]:[teachingScope];
  const meta={securitySchemes:[{type:'oauth2',scopes}]};
  const read={_meta:meta,annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}};
  server.registerTool('get_nps_results',{
    ...read,description:role==='admin'?'Индекс NPS, распределение оценок и отзывы студентов по всем курсам, включая опросы без преподавателя.':'Индекс NPS и отзывы, адресованные лично преподавателю в действующих назначениях.',
    inputSchema:z.strictObject({courseId:z.uuid().optional(),assignmentId:z.uuid().optional(),surveyId:z.uuid().optional(),...(role==='admin'?{teacherId:z.string().min(1).max(160).optional()}:{}),page:z.int().min(1).max(1000000).default(1)}),
  },filters=>toolResult(()=>npsResults(id,{...filters,teacherId:typeof filters.teacherId==='string'?filters.teacherId:undefined})));
  if (role!=='admin') return;
  server.registerTool('list_nps_surveys',{
    ...read,description:'Настройки, идентификаторы, revision и число ответов NPS-опросов курса.',inputSchema:z.strictObject({courseId:z.uuid()}),
  },({courseId})=>toolResult(()=>surveyLibrary(courseId)));
  server.registerTool('save_nps_survey',{
    _meta:meta,annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false},
    description:'Создать или изменить NPS-опрос. Для создания передайте новый UUID, revision 0 и полные настройки. Для изменения используйте текущую revision, lessonId, meetingId и assignmentId из list_nps_surveys. isOpen открывает или закрывает прием. named показывает имя только в будущих ответах.',
    inputSchema:z.strictObject({
      surveyId:z.uuid(),courseId:z.uuid(),revision:z.int().nonnegative(),lessonId:z.uuid().nullable(),assignmentId:z.uuid().nullable(),meetingId:z.uuid().nullable().optional(),
      title:z.string().min(1).max(160),question:z.string().min(1).max(500),lowLabel:z.string().min(1).max(80),
      highLabel:z.string().min(1).max(80),commentMode:z.enum(['optional','required','off']),commentPrompt:z.string().max(240),
      named:z.boolean(),isOpen:z.boolean(),
    }),
  },input=>toolResult(async()=>{
    const form=new FormData();
    for (const [key,value] of Object.entries({title:input.title,question:input.question,low_label:input.lowLabel,high_label:input.highLabel,
      comment_mode:input.commentMode,comment_prompt:input.commentPrompt})) form.set(key,value);
    if (input.named) form.set('named','on');
    if (input.isOpen) form.set('is_open','on');
    const saved=await saveSurvey(id,input.surveyId,input.courseId,input.revision,input.lessonId,input.assignmentId,surveySettings(form),input.meetingId ?? null);
    if (!saved) throw new FieldError('Опрос недоступен.');
    return {surveyId:saved};
  }));
}
