import type { NpsReason } from '../lib/nps-reasons.ts';
import { db } from './db.ts';
import { isUuid } from './validation.ts';

export type NpsFilters={courseId?:string;assignmentId?:string;surveyId?:string;teacherId?:string;page:number};
type Choice={id:string;name:string};
type ResponseRow={
  course:string;group_name:string;survey:string;question:string;lesson:string|null;teacher:string|null;
  reason:NpsReason|null;score:number;comment:string;submitted_at:string;
};
type McpRow={courseId:string;assignmentId:string;surveyId:string;teacherId:string|null;score:number;reason:NpsReason|null;hasComment:boolean};
type Report<Row>={
  total:number;promoters:number;passives:number;detractors:number;nps:number|null;items:Row[];
  courses:Choice[];groups:Choice[];surveys:Choice[];teachers:Choice[];
};
export const reportPageSize=25;
export function npsFilters(query:URLSearchParams):NpsFilters|null {
  const filters:NpsFilters={page:Number(query.get('page') || 1)};
  if (!Number.isSafeInteger(filters.page) || filters.page<1 || filters.page>1000000) return null;
  for (const [param,key] of [['course','courseId'],['group','assignmentId'],['survey','surveyId']] as const) {
    const value=query.get(param);
    if (!value) continue;
    if (!isUuid(value)) return null;
    filters[key]=value;
  }
  const teacher=query.get('teacher');
  if (teacher && teacher.length>160) return null;
  if (teacher) filters.teacherId=teacher;
  return filters;
}

export function npsResults(actorId:string,filters:NpsFilters):Promise<Report<ResponseRow>>;
export function npsResults(actorId:string,filters:NpsFilters,channel:'mcp'):Promise<Report<McpRow>>;
export async function npsResults(actorId:string,filters:NpsFilters,channel:'cabinet'|'mcp'='cabinet') {
  // The MCP projection never selects a respondent, raw comment, timestamp or free-text question for a reply.
  const item=channel==='mcp'
    ? `json_build_object('courseId',course_id,'assignmentId',assignment_id,'surveyId',survey_id,'teacherId',teacher_id,
        'score',score,'reason',reason,'hasComment',has_comment)`
    : `json_build_object('survey',survey,'course',course,'group_name',group_name,'lesson',lesson,'question',question,
        'teacher',teacher,'score',score,'reason',reason,'comment',comment,'submitted_at',submitted_at)`;
  const {rows:[report]}=await db.query<Report<ResponseRow>|Report<McpRow>>(`WITH visible AS (
    SELECT n.survey_id,s.title AS survey,n.assignment_id,n.course_id,c.title AS course,g.name AS group_name,
      COALESCE(e.title,r.title) AS lesson,n.question,n.score,n.reason,n.comment<>'' AS has_comment,
      ${channel==='cabinet'?'n.comment':"''::text"} AS comment,n.submitted_at,n.student_id,n.teacher_id,t.name AS teacher
    FROM nps_responses n JOIN nps_surveys s ON s.id=n.survey_id JOIN courses c ON c.id=n.course_id
    JOIN course_assignments a ON a.id=n.assignment_id JOIN groups g ON g.id=a.group_id
    LEFT JOIN course_meetings e ON e.id=s.meeting_id LEFT JOIN lessons l ON l.id=s.lesson_id LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id
    LEFT JOIN "user" t ON t.id=n.teacher_id JOIN "user" actor ON actor.id=$1 AND actor.activated_at IS NOT NULL
    WHERE actor.role='admin' OR (actor.role='teacher' AND n.teacher_id=actor.id AND
      c.status='published' AND a.status='active' AND g.status='active' AND
      (EXISTS(SELECT 1 FROM teaching_assignments ta WHERE ta.teacher_id=actor.id AND ta.assignment_id=a.id) OR
       EXISTS(SELECT 1 FROM course_managers cm WHERE cm.teacher_id=actor.id AND cm.course_id=c.id)))
  ), filtered AS (
    SELECT * FROM visible WHERE ($2::uuid IS NULL OR course_id=$2)
      AND ($3::uuid IS NULL OR assignment_id=$3) AND ($4::uuid IS NULL OR survey_id=$4)
      AND ($7::text IS NULL OR COALESCE(teacher_id,'unassigned')=$7)
  ), totals AS (
    SELECT count(*)::int AS total,count(*) FILTER(WHERE score>=9)::int AS promoters,
      count(*) FILTER(WHERE score IN (7,8))::int AS passives,count(*) FILTER(WHERE score<=6)::int AS detractors FROM filtered
  ), page AS (
    SELECT * FROM filtered ORDER BY submitted_at DESC,survey_id,student_id LIMIT $5 OFFSET $6
  ) SELECT totals.*,round(100.0*(promoters-detractors)/NULLIF(total,0))::int AS nps,
    COALESCE((SELECT json_agg(${item} ORDER BY submitted_at DESC,survey_id,student_id) FROM page),'[]') AS items,
    COALESCE((SELECT json_agg(o ORDER BY o.name,o.id) FROM (SELECT DISTINCT course_id AS id,course AS name FROM visible) o),'[]') AS courses,
    COALESCE((SELECT json_agg(o ORDER BY o.name,o.id) FROM (SELECT DISTINCT assignment_id AS id,group_name AS name FROM visible
      WHERE ($2::uuid IS NULL OR course_id=$2)) o),'[]') AS groups,
    COALESCE((SELECT json_agg(o ORDER BY o.name,o.id) FROM (SELECT DISTINCT COALESCE(teacher_id,'unassigned') AS id,
      COALESCE(teacher,'Без преподавателя') AS name FROM visible WHERE ($2::uuid IS NULL OR course_id=$2)) o),'[]') AS teachers,
    COALESCE((SELECT json_agg(o ORDER BY o.name,o.id) FROM (SELECT DISTINCT survey_id AS id,survey AS name FROM visible
      WHERE ($2::uuid IS NULL OR course_id=$2)) o),'[]') AS surveys FROM totals`,
    [actorId,filters.courseId ?? null,filters.assignmentId ?? null,filters.surveyId ?? null,reportPageSize,(filters.page-1)*reportPageSize,filters.teacherId ?? null]);
  return report;
}
