import { fileDetail, type MaterialFile } from '../lib/program-files.ts';
import { courseFiles, editLessonResources, lockProgramManagement } from './program-files.ts';
import { testCourse } from './course-tests.ts';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { inProgramOrder } from '../lib/program-order.ts';
import { getCourse } from './admin.ts';
import { managesCourse, type CourseActor } from './course-settings.ts';
import { db, transaction } from './db.ts';
import { displayDate } from './display.ts';
import { field, FieldError, isUuid, readText } from './validation.ts';

export type ActivityKind = 'lesson'|'video'|'notes'|'quiz'|'workshop'|'homework'|'test'|'nps'|'file';
export type ProgramItem = {key:string;kind:ActivityKind;id:string;title:string;detail:string;href:string;remove?:string;token?:string};
export type ProgramSection = {id:string;items:ProgramItem[];stamp:string};
type Resource = {kind:'workshop'|'homework'|'test'|'nps';id:string;lesson_id:string|null;title:string;group_name:string|null;
  token:string; assignment_id:string|null;detail:string|null;starts_at:Date|null;calendar_timezone:string|null};
export const materialTitles={video:'Видео',notes:'Конспект',quiz:'Квиз урока'} as const;

export function programAnchor(kind:ActivityKind,id:string) {
  if (kind==='lesson') return 'lesson-'+id;
  return Object.hasOwn(materialTitles,kind) ? 'item-'+id+'-'+kind : 'item-'+kind+'-'+id;
}

function fileItem(base:string,file:MaterialFile,token:string,lesson?:string):ProgramItem {
  return {kind:'file',key:'file:'+file.id,id:file.id,title:file.title,detail:fileDetail(file),token,
    href:base+'/files/'+file.id,remove:base+'?removeFile='+file.id+(lesson?'&lesson='+lesson:'')+'#remove-file'};
}

function section(id:string,items:ProgramItem[],order:string[]):ProgramSection {
  const sorted=inProgramOrder(items,order,item=>item.key);
  return {id,items:sorted,stamp:createHash('sha256').update(JSON.stringify(sorted.map(item=>item.key))).digest('hex')};
}

export async function courseProgram(courseId:string,actor:CourseActor,connection:Pick<PoolClient,'query'>=db) {
  const data=await getCourse(courseId,connection);
  if (!data) return null;
  const base='/admin/courses/'+courseId;
  const admin=actor.role==='admin';
  const manager=admin || actor.role==='teacher';
  const resources=manager ? (await connection.query<Resource>(`
    SELECT 'workshop' AS kind,m.id,m.lesson_id,m.title,g.name AS group_name,a.id AS assignment_id,
      NULL::text AS detail,m.starts_at,a.calendar_timezone,m.title AS token
      FROM course_meetings m JOIN course_assignments a ON a.id=m.assignment_id JOIN groups g ON g.id=a.group_id
      WHERE a.course_id=$1 AND a.status<>'archived' AND g.status='active' AND m.cancelled_at IS NULL
    UNION ALL
    SELECT 'homework',h.id,h.lesson_id,h.title,g.name,h.assignment_id,NULL,NULL,NULL,h.revision::text
      FROM homework_tasks h LEFT JOIN course_assignments a ON a.id=h.assignment_id LEFT JOIN groups g ON g.id=a.group_id WHERE h.course_id=$1
    UNION ALL
    SELECT 'test',t.id,t.lesson_id,t.draft->>'title',g.name,a.id,CASE WHEN t.published_revision_id IS NULL THEN 'Черновик' WHEN t.edit_token<>t.published_revision_id THEN 'Есть неопубликованные правки' ELSE 'Опубликован' END,NULL,NULL,t.edit_token::text
      FROM course_tests t JOIN course_assignments a ON a.id=t.assignment_id JOIN groups g ON g.id=a.group_id WHERE a.course_id=$1
    UNION ALL
    SELECT 'nps',s.id,COALESCE(s.lesson_id,m.lesson_id),s.title,g.name,s.assignment_id,
      concat_ws(' · ',m.title,CASE WHEN s.is_open THEN 'Прием открыт' ELSE 'Прием закрыт' END),NULL,NULL,s.revision::text
      FROM nps_surveys s LEFT JOIN course_meetings m ON m.id=s.meeting_id LEFT JOIN course_assignments a ON a.id=s.assignment_id
      LEFT JOIN groups g ON g.id=a.group_id WHERE $2 AND s.course_id=$1 AND (m.id IS NULL OR m.cancelled_at IS NULL)
    ORDER BY starts_at NULLS LAST,kind,title,id`,[courseId,admin])).rows : [];
  const children=new Map<string,ProgramItem[]>();
  const root:ProgramItem[]=data.lessons.map(l=>({id:l.id,key:'lesson:'+l.id,kind:'lesson',title:l.editor_title,detail:'Урок '+l.position,href:base+'/lessons/'+l.id}));
  for (const file of await courseFiles(courseId,connection)) root.push(fileItem(base,file,file.title));
  for (const lesson of data.lessons) {
    const path=base+'/lessons/'+lesson.id;
    const available={video:lesson.has_video,notes:lesson.has_notes,quiz:lesson.editor_quiz};
    const items:ProgramItem[]=[];
    for (const kind of ['video','notes','quiz'] as const) {
      if (available[kind]) items.push({key:kind,id:lesson.id,kind,title:lesson.resources.titles?.[kind] ?? materialTitles[kind],detail:lesson.resources.titles?.[kind] ? materialTitles[kind] : '',token:lesson.edit_token,
        href:path+'?material='+kind+'&from=program',remove:path+'?material='+kind+'&remove=1&from=program'});
    }
    for (const file of lesson.resources.files ?? []) items.push(fileItem(base,file,lesson.edit_token,lesson.id));
    children.set(lesson.id,items);
  }
  for (const r of resources) {
    const href=r.kind==='workshop' ? base+'/calendar?assignment='+r.assignment_id+'&edit='+r.id+'&from=program'
      : r.kind==='homework' ? base+'/homework/'+r.id+'?from=program'
      : r.kind==='test' ? '/manage-tests/'+r.assignment_id+'/'+r.id+'?from=program'
      : '/admin/feedback/surveys/'+r.id+'?from=program';
    const key=r.kind+':'+r.id;
    const remove=r.kind==='workshop' ? base+'?cancelMeeting='+r.id+'#meeting-confirm' : admin ? '/admin/delete/'+r.kind+'/'+r.id : undefined;
    const list=r.lesson_id ? children.get(r.lesson_id) : root;
    list?.push({key,id:r.id,kind:r.kind,title:r.title,token:r.token,href,remove,
      detail:[r.group_name ?? 'Все группы',r.starts_at ? displayDate(r.starts_at,r.calendar_timezone ?? undefined) : r.detail].filter(Boolean).join(' · ')});
  }
  return {...data,root:section('course',root,data.course.program_order),sections:new Map(data.lessons.map(l=>[l.id,section(l.id,children.get(l.id)!,l.program_order)]))};
}

export async function renameProgramActivity(courseId:string,actor:CourseActor,kind:string,id:string,form:FormData) {
  const title=readText(form,'title','Название материала');
  const token=field(form,'edit_token');
  if (kind==='video' || kind==='notes' || kind==='quiz') {
    await editLessonResources(courseId,id,actor,form,async(_client,resources)=>
      (resources.titles?.[kind] ?? materialTitles[kind])===title ? resources : {...resources,titles:{...resources.titles,[kind]:title}},kind);
    return true;
  }
  if (kind!=='homework' && kind!=='nps' && kind!=='test') return false;
  if (actor.role!=='admin' && (actor.role!=='teacher' || kind==='nps')) return false;
  return transaction(async client=>{
    await lockProgramManagement(client,courseId,actor);
    let updated;
    if (kind==='test') {
      const {rows:[test]}=await client.query<{assignment_id:string}>(`SELECT t.assignment_id FROM course_tests t
        JOIN course_assignments a ON a.id=t.assignment_id WHERE t.id=$1 AND a.course_id=$2`,[id,courseId]);
      if (!test || !await testCourse(actor,test.assignment_id,client) || !isUuid(token)) return false;
      updated=await client.query(`UPDATE course_tests SET draft=jsonb_set(draft,'{title}',to_jsonb($2::text)),edit_token=CASE WHEN draft->>'title'=$2 THEN edit_token ELSE gen_random_uuid() END,
        updated_at=CASE WHEN draft->>'title'=$2 THEN updated_at ELSE now() END
        WHERE id=$1 AND edit_token=$3`,[id,title,token]);
    } else if (kind==='homework') {
      updated=await client.query('UPDATE homework_tasks SET title=$2,revision=revision+CASE WHEN title=$2 THEN 0 ELSE 1 END WHERE id=$1 AND course_id=$3 AND revision::text=$4',[id,title,courseId,token]);
    } else {
      updated=await client.query('UPDATE nps_surveys SET title=$2,revision=revision+CASE WHEN title=$2 THEN 0 ELSE 1 END WHERE id=$1 AND course_id=$3 AND revision::text=$4',[id,title,courseId,token]);
    }
    if (!updated.rowCount) throw new FieldError('Материал изменился. Проверьте актуальное название.','edit_token');
    return true;
  });
}

export async function moveProgramItem(courseId:string,actor:CourseActor,form:FormData) {
  return transaction(async client=>{
    const locked=await client.query("SELECT id FROM courses WHERE id=$1 AND status<>'archived' FOR UPDATE",[courseId]);
    if (!locked.rowCount || !await managesCourse(actor,courseId,client)) return null;
    // Include administrator-only forms when merging a course manager's change.
    const outline=await courseProgram(courseId,{...actor,role:'admin'},client);
    if (!outline) return null;
    const parent=field(form,'section');
    const group=parent==='course' ? outline.root : outline.sections.get(parent);
    if (!group) return null;
    const items=group.items.filter(item=>actor.role==='admin' || item.kind!=='nps');
    if (section(parent,items,[]).stamp!==field(form,'stamp')) throw new FieldError('Программа изменилась. Проверьте порядок и повторите перемещение.','order');
    const keys=items.map(item=>item.key);
    const from=keys.indexOf(field(form,'item'));
    const action=field(form,'direction');
    const target=keys.indexOf(field(form,'target'));
    if (from<0 || !['up','down','before','after'].includes(action)) return null;
    if ((action==='before' || action==='after') && (target<0 || target===from)) return null;
    const to=action==='up' ? from-1 : action==='down' ? from+1 : target-(from<target ? 1 : 0)+(action==='after'?1:0);
    if (to<0 || to>=keys.length) return null;
    keys.splice(to,0,...keys.splice(from,1));
    let i=0;
    const order=group.items.map(item=>actor.role==='admin' || item.kind!=='nps' ? keys[i++] : item.key);
    if (parent==='course') {
      await client.query('UPDATE courses SET program_order=$2 WHERE id=$1',[courseId,order]);
      const lessonIds=order.filter(key=>key.startsWith('lesson:')).map(key=>key.slice(7));
      if (lessonIds.some((id,index)=>id!==outline.lessons[index].id)) {
        const offset=Math.max(...outline.lessons.map(l=>l.position),0);
        await client.query('UPDATE lessons SET position=position+$2 WHERE course_id=$1',[courseId,offset]);
        await client.query(`UPDATE lessons l SET position=p.ord::int FROM unnest($2::uuid[]) WITH ORDINALITY p(id,ord)
          WHERE l.course_id=$1 AND l.id=p.id`,[courseId,lessonIds]);
      }
    } else {
      await client.query('UPDATE lessons SET program_order=$3 WHERE id=$1 AND course_id=$2',[parent,courseId,order]);
    }
    return parent;
  });
}
