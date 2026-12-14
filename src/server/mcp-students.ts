import { createHmac } from 'node:crypto';
import { authSecret } from './config.ts';
import { db } from './db.ts';
import { FieldError } from './validation.ts';

export function studentReference(teacher:string,assignment:string,student:string) {
  const digest=createHmac('sha256',authSecret)
    .update(JSON.stringify(['mcp-student-v1',teacher,assignment,student])).digest('hex');
  return 'st_'+digest.slice(0,24);
}

export async function privateRoster(teacher:string,assignment:string) {
  const {rows}=await db.query<{student_id:string;comments:number}>(`SELECT m.user_id AS student_id,
    (SELECT count(*)::int FROM teacher_feedback f WHERE f.assignment_id=a.id AND f.student_id=m.user_id) AS comments
    FROM course_assignments a JOIN group_memberships m ON m.group_id=a.group_id AND membership_includes_assignment(m,a.id)
    JOIN "user" u ON u.id=m.user_id AND u.role='student'
    WHERE a.id=$1 AND m.revoked_at IS NULL`,[assignment]);
  return rows.map(row=>({studentId:studentReference(teacher,assignment,row.student_id),internalId:row.student_id,comments:row.comments}))
    .sort((a,b)=>a.studentId.localeCompare(b.studentId));
}

export async function resolveStudent(teacher:string,assignment:string,reference:string) {
  const row=(await privateRoster(teacher,assignment)).find(item=>item.studentId===reference);
  if (!row) throw new FieldError('Участник недоступен.');
  return row.internalId;
}
