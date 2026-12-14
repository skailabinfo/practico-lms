import type { PoolClient } from 'pg';
import { db } from './db.ts';
import { homeworkAccess } from './homework-access.ts';

export type TeachingCourse = {calendar_timezone:string;id:string; course_id:string; group_id:string; title:string; group_name:string; homework_enabled:boolean};
export const assignmentTables = 'FROM course_assignments a JOIN groups g ON g.id=a.group_id JOIN courses c ON c.id=a.course_id';
export const activeAssignment = "a.status='active' AND g.status='active' AND c.status='published'";
export const teachingAssignments = assignmentTables + ' JOIN teaching_assignments ta ON ta.assignment_id=a.id WHERE ta.teacher_id=$1 AND ' + activeAssignment;
const courseFields = 'a.calendar_timezone,a.id,c.id AS course_id,g.id AS group_id,c.title,g.name AS group_name, '+homeworkAccess+' AS homework_enabled';

export async function teachingCourse(teacher: string,id: string,client?: PoolClient) {
  return (await (client ?? db).query<TeachingCourse>(
    'SELECT '+courseFields+' '+teachingAssignments+' AND a.id=$2 '+(client ? 'FOR SHARE OF a,c,g,ta' : ''),[teacher,id],
  )).rows[0];
}

export async function activeCourseAssignment(id: string,client?: PoolClient) {
  return (await (client ?? db).query<TeachingCourse>(
    'SELECT '+courseFields+' '+assignmentTables+' WHERE '+activeAssignment+' AND a.id=$1 '+(client ? 'FOR SHARE OF a,c,g' : ''),[id],
  )).rows[0];
}

export async function teachingOptions(teacher?: string,courseId?: string) {
  return (await db.query<TeachingCourse & {active:boolean; selected:boolean}>(
    'SELECT '+courseFields+', ('+activeAssignment+') AS active, ta.assignment_id IS NOT NULL AS selected '+assignmentTables+
    ' LEFT JOIN teaching_assignments ta ON ta.assignment_id=a.id AND ta.teacher_id=$1 WHERE ('+activeAssignment+
    ' OR ta.assignment_id IS NOT NULL) AND ($2::uuid IS NULL OR c.id=$2) ORDER BY c.title,c.id,g.name,a.id',
    [teacher ?? null,courseId ?? null],
  )).rows;
}

export function assignmentSnapshot(assignments: string[]) {
  return assignments.toSorted().join(',');
}
