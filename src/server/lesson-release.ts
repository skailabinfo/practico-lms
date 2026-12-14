import type { PoolClient } from 'pg';
import { managesCourse, type CourseActor } from './course-settings.ts';
import { transaction } from './db.ts';
import { teachingCourse } from './teaching.ts';
import { FieldError, isUuid } from './validation.ts';

export const releaseModes = ['all','scheduled','manual'] as const;
export type ReleaseMode = typeof releaseModes[number];
export type ReleaseScope = 'course' | 'group';
export type ReleaseChoice = ReleaseMode | 'inherit';
export type ReleaseChange = { lessonId:string; opensAt?:string|null; manualOpen?:boolean };
export const releaseLabels:Record<ReleaseChoice,string> = {
  all:'Все сразу', scheduled:'По расписанию', manual:'Вручную', inherit:'Как в курсе',
};

type ScopeInfo = {
  courseId:string; courseTitle:string; groupName:string|null; mode:ReleaseChoice; courseMode:ReleaseMode; revision:number;
};
type Rule = {lessonId:string; position:number; title:string; published:boolean; opensAt:Date|null; manualOpen:boolean;
  courseOpensAt:Date|null; courseManualOpen:boolean};

async function scopeInfo(client:PoolClient,actor:CourseActor,scope:ReleaseScope,id:string,write:boolean,allowCourseManagement:boolean) {
  if (!isUuid(id) || !['admin','teacher'].includes(actor.role)) return null;
  const sql=scope==='course'
    ? `SELECT id AS "courseId",title AS "courseTitle",NULL AS "groupName",release_mode AS mode,release_mode AS "courseMode",release_version AS revision
       FROM courses WHERE id=$1 AND status<>'archived' `+(write?'FOR UPDATE':'FOR SHARE')
    : `SELECT c.id AS "courseId",c.title AS "courseTitle",g.name AS "groupName",COALESCE(a.release_mode,'inherit') AS mode,
         c.release_mode AS "courseMode",a.release_version AS revision
       FROM course_assignments a JOIN courses c ON c.id=a.course_id JOIN groups g ON g.id=a.group_id
       WHERE a.id=$1 AND a.status<>'archived' AND g.status<>'archived' AND c.status<>'archived' `+
       (write?'FOR SHARE OF c,g FOR UPDATE OF a':'FOR SHARE OF c,g,a');
  const info=(await client.query<ScopeInfo>(sql,[id])).rows[0];
  if (!info) return null;
  if (allowCourseManagement && await managesCourse(actor,info.courseId,client)) return info;
  return scope==='group' && actor.role==='teacher' && await teachingCourse(actor.id,id,client) ? info : null;
}

export function getReleaseSettings(actor:CourseActor,scope:ReleaseScope,id:string,allowCourseManagement=true) {
  return transaction(async client=>{
    const info=await scopeInfo(client,actor,scope,id,false,allowCourseManagement);
    if (!info) return null;
    const lessons=(await client.query<Rule>(`
      SELECT l.id AS "lessonId",l.position,COALESCE(r.title,NULLIF(btrim(d.title),''),'Без названия') AS title,l.published_revision_id IS NOT NULL AS published,
        CASE WHEN $2::uuid IS NULL THEN l.opens_at ELSE gr.opens_at END AS "opensAt",
        CASE WHEN $2::uuid IS NULL THEN l.manually_open ELSE COALESCE(gr.manually_open,false) END AS "manualOpen",
        l.opens_at AS "courseOpensAt",l.manually_open AS "courseManualOpen"
      FROM lessons l LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id
      LEFT JOIN lesson_drafts d ON d.lesson_id=l.id
      LEFT JOIN lesson_releases gr ON gr.lesson_id=l.id AND gr.assignment_id=$2
      WHERE l.course_id=$1 ORDER BY l.position,l.id`,[info.courseId,scope==='group'?id:null])).rows;
    return {...info,lessons};
  });
}

export function saveReleaseSettings(actor:CourseActor,scope:ReleaseScope,id:string,revision:number,mode:ReleaseChoice,rules:ReleaseChange[],allowCourseManagement=true) {
  return transaction(async client=>{
    const info=await scopeInfo(client,actor,scope,id,true,allowCourseManagement);
    if (!info) return false;
    if (info.revision!==revision) throw new FieldError('Настройки уже изменились. Проверьте текущие значения и сохраните еще раз.','revision');
    if (!(mode==='inherit' && scope==='group') && !releaseModes.includes(mode as ReleaseMode))
      throw new FieldError('Выберите режим открытия уроков.');
    if (mode==='inherit' && rules.length) throw new FieldError('Выберите собственный режим группы для изменения уроков.');
    if (rules.length) {
      const ids=rules.map(rule=>rule.lessonId);
      if (ids.some(id=>!isUuid(id)) || new Set(ids).size!==ids.length) throw new FieldError('Проверьте список уроков.');
      const found=await client.query('SELECT id FROM lessons WHERE course_id=$1 AND id=ANY($2::uuid[]) FOR KEY SHARE',[info.courseId,ids]);
      if (found.rowCount!==ids.length) throw new FieldError('Список уроков изменился. Обновите страницу.');
      for (const column of ['opens_at','manually_open'] as const) {
        const key=column==='opens_at'?'opensAt':'manualOpen';
        const changes=rules.filter(item=>item[key]!==undefined);
        if (!changes.length) continue;
        const rows='unnest($2::uuid[],$3::'+(column==='opens_at'?'timestamptz':'boolean')+'[]) AS v(lesson_id,value)';
        const params=[info.courseId,changes.map(i=>i.lessonId),changes.map(i=>i[key])];
        if (scope==='course') {
          await client.query('UPDATE lessons l SET '+column+'=v.value FROM '+rows+' WHERE l.id=v.lesson_id AND l.course_id=$1',params);
        } else {
          await client.query('INSERT INTO lesson_releases (course_id,assignment_id,lesson_id,'+column+') SELECT $1,$4,v.lesson_id,v.value FROM '+rows+
            ' ON CONFLICT (assignment_id,lesson_id) DO UPDATE SET '+column+'=EXCLUDED.'+column,[...params,id]);
        }
      }
    }
    const table=scope==='course'?'courses':'course_assignments';
    await client.query('UPDATE '+table+' SET release_mode=$2,release_version=release_version+1 WHERE id=$1',[id,mode==='inherit'?null:mode]);
    return true;
  });
}
