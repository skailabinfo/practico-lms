import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { inProgramOrder } from '../lib/program-order.ts';
import { getCourse } from './admin.ts';
import { managesCourse, type CourseActor } from './course-settings.ts';
import { db, transaction } from './db.ts';
import { displayDate } from './display.ts';
import { field, FieldError } from './validation.ts';

export type ActivityKind = 'lesson'|'video'|'notes'|'quiz'|'workshop'|'homework'|'test'|'nps';
export type ProgramItem = {key:string;kind:ActivityKind;id:string;title:string;detail:string;href:string;remove?:string};
export type ProgramSection = {id:string;items:ProgramItem[];stamp:string};
type Resource = {kind:'workshop'|'homework'|'test'|'nps';id:string;lesson_id:string|null;title:string;group_name:string|null;
  assignment_id:string|null;detail:string|null;starts_at:Date|null;calendar_timezone:string|null};
const materialTitles={video:'Видео',notes:'Конспект',quiz:'Квиз урока'} as const;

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
      NULL::text AS detail,m.starts_at,a.calendar_timezone
      FROM course_meetings m JOIN course_assignments a ON a.id=m.assignment_id JOIN groups g ON g.id=a.group_id
      WHERE a.course_id=$1 AND a.status<>'archived' AND g.status='active' AND m.cancelled_at IS NULL
    UNION ALL
    SELECT 'homework',h.id,h.lesson_id,h.title,g.name,h.assignment_id,NULL,NULL,NULL
      FROM homework_tasks h LEFT JOIN course_assignments a ON a.id=h.assignment_id LEFT JOIN groups g ON g.id=a.group_id WHERE h.course_id=$1
    UNION ALL
    SELECT 'test',t.id,t.lesson_id,t.draft->>'title',g.name,a.id,CASE WHEN t.published_revision_id IS NULL THEN 'Черновик' WHEN t.edit_token<>t.published_revision_id THEN 'Есть неопубликованные правки' ELSE 'Опубликован' END,NULL,NULL
      FROM course_tests t JOIN course_assignments a ON a.id=t.assignment_id JOIN groups g ON g.id=a.group_id WHERE a.course_id=$1
    UNION ALL
    SELECT 'nps',s.id,COALESCE(s.lesson_id,m.lesson_id),s.title,g.name,s.assignment_id,
      concat_ws(' · ',m.title,CASE WHEN s.is_open THEN 'Прием открыт' ELSE 'Прием закрыт' END),NULL,NULL
      FROM nps_surveys s LEFT JOIN course_meetings m ON m.id=s.meeting_id LEFT JOIN course_assignments a ON a.id=s.assignment_id
      LEFT JOIN groups g ON g.id=a.group_id WHERE $2 AND s.course_id=$1 AND (m.id IS NULL OR m.cancelled_at IS NULL)
    ORDER BY starts_at NULLS LAST,kind,title,id`,[courseId,admin])).rows : [];
  const children=new Map<string,ProgramItem[]>();
  const root:ProgramItem[]=data.lessons.map(l=>({id:l.id,key:'lesson:'+l.id,kind:'lesson',title:l.editor_title,detail:'Урок '+l.position,href:base+'/lessons/'+l.id}));
  for (const lesson of data.lessons) {
    const path=base+'/lessons/'+lesson.id;
    const available={video:lesson.has_video,notes:lesson.has_notes,quiz:lesson.editor_quiz};
    const items:ProgramItem[]=[];
    for (const kind of ['video','notes','quiz'] as const) {
      if (available[kind]) items.push({key:kind,id:lesson.id,kind,title:materialTitles[kind],detail:'',
        href:path+'?material='+kind+'&from=program',remove:path+'?material='+kind+'&remove=1&from=program'});
    }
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
    list?.push({key,id:r.id,kind:r.kind,title:r.title,href,remove,
      detail:[r.group_name ?? 'Все группы',r.starts_at ? displayDate(r.starts_at,r.calendar_timezone ?? undefined) : r.detail].filter(Boolean).join(' · ')});
  }
  return {...data,root:section('course',root,data.course.program_order),sections:new Map(data.lessons.map(l=>[l.id,section(l.id,children.get(l.id)!,l.program_order)]))};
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
