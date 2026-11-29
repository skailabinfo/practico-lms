import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { courseManagementScope } from './auth.ts';
import type { CourseActor } from './course-settings.ts';
import { getReleaseSettings, saveReleaseSettings } from './lesson-release.ts';
import { toolResult } from './mcp-result.ts';
import { FieldError } from './validation.ts';

export function registerReleaseTools(server:McpServer,actor:CourseActor,roleScope:string,courseAccess:boolean) {
  const target={
    scope:(courseAccess?z.enum(['course','group']):z.literal('group')).describe('course — общие правила, group — правила отдельной группы.'),
    id:z.uuid().describe('Для course передай courseId, для group — assignmentId.'),
  };
  const _meta={securitySchemes:[{type:'oauth2',scopes:actor.role==='admin'?[roleScope,courseManagementScope]:[roleScope]}]};
  const unavailable=()=>new FieldError('Настройки открытия уроков недоступны.');
  server.registerTool('get_lesson_release_settings',{
    _meta,annotations:{readOnlyHint:true,openWorldHint:false},
    description:'Прочитать режим и правила открытия уроков. В режиме inherit у группы применяются courseMode, courseOpensAt и courseManualOpen. Сохрани revision для изменений.',
    inputSchema:z.strictObject(target),
  },({scope,id})=>toolResult(async()=>{
    const settings=await getReleaseSettings(actor,scope,id,courseAccess);
    if (!settings) throw unavailable();
    return settings;
  }));
  server.registerTool('update_lesson_release_settings',{
    _meta,annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false},
    description:'Настроить доступ к опубликованным урокам. all открывает все сразу, scheduled использует opensAt, manual использует manualOpen. inherit у группы возвращает правила курса. Передавай только изменения. Пустая дата оставляет урок закрытым.',
    inputSchema:z.strictObject({...target,revision:z.number().int().nonnegative(),mode:z.enum(['all','scheduled','manual','inherit']),
      lessons:z.array(z.strictObject({lessonId:z.uuid(),opensAt:z.iso.datetime({offset:true}).nullable().optional().describe('Дата и время ISO 8601 с часовым поясом.'),
        manualOpen:z.boolean().optional()})).default([])}),
  },({scope,id,revision,mode,lessons})=>toolResult(async()=>{
    if (!await saveReleaseSettings(actor,scope,id,revision,mode,lessons,courseAccess)) throw unavailable();
    return {scope,id,mode,revision:revision+1};
  }));
}
