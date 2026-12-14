import { db, transaction } from './db.ts';
import { studentAssignment } from './student.ts';
import { homeworkAccess } from './homework-access.ts';
import { teachingCourse } from './teaching.ts';
import { field, isUuid, FieldError, readText } from './validation.ts';

export async function teachingStudents(assignment: string,query: string) {
  return (await db.query<{id:string;name:string;email:string;comments:number}>(
    `SELECT u.id,u.name,u.email,count(f.id)::int AS comments
     FROM course_assignments a JOIN group_memberships m ON m.group_id=a.group_id AND membership_includes_assignment(m,a.id)
     JOIN "user" u ON u.id=m.user_id LEFT JOIN teacher_feedback f ON f.assignment_id=a.id AND f.student_id=u.id
     WHERE a.id=$1 AND m.revoked_at IS NULL AND u.role='student'
     AND ($2='' OR strpos(lower(u.name),lower($2))>0 OR strpos(lower(u.email),lower($2))>0)
     GROUP BY u.id ORDER BY lower(u.name),u.id`,[assignment,query],
  )).rows;
}

export async function feedbackStudent(assignment: string,student: string) {
  return (await db.query<{id:string;name:string;email:string}>(
    `SELECT u.id,u.name,u.email FROM course_assignments a JOIN group_memberships m ON m.group_id=a.group_id AND membership_includes_assignment(m,a.id)
     JOIN "user" u ON u.id=m.user_id WHERE a.id=$1 AND u.id=$2 AND u.role='student' AND m.revoked_at IS NULL`,[assignment,student],
  )).rows[0];
}

export async function studentFeedback(assignment: string,student: string) {
  return (await db.query<{id:string;subject:string;message:string;created_at:Date;teacher_name:string|null;homework_id:string|null}>(
    `SELECT f.id,f.subject,f.message,f.created_at,u.name AS teacher_name,NULL::uuid AS homework_id
     FROM teacher_feedback f LEFT JOIN "user" u ON u.id=f.teacher_id
     WHERE f.assignment_id=$1 AND f.student_id=$2
     UNION ALL
     SELECT s.id,t.title,s.feedback,s.reviewed_at,u.name,t.id
     FROM homework_tasks t JOIN homework_submissions s ON s.task_id=t.id LEFT JOIN "user" u ON u.id=s.reviewer_id
     JOIN course_assignments a ON a.id=s.assignment_id JOIN courses c ON c.id=a.course_id
     WHERE s.assignment_id=$1 AND ${homeworkAccess} AND s.student_id=$2 AND s.feedback<>'' AND s.reviewed_at IS NOT NULL
     ORDER BY created_at DESC,id DESC`,[assignment,student],
  )).rows;
}

export async function addTeacherFeedback(teacher: string,assignment: string,student: string,form: FormData) {
  const id = field(form,'request_id');
  if (!isUuid(id)) throw new FieldError('Обновите карточку участника.');
  const subject = readText(form,'subject','Тема');
  const message = readText(form,'message','Комментарий',8000);
  return transaction(async client => {
    if (!await teachingCourse(teacher,assignment,client) || !await studentAssignment(student,assignment,client)) return null;
    const values = [id,assignment,student,teacher,subject,message];
    const saved = await client.query(
      `INSERT INTO teacher_feedback (id,assignment_id,student_id,teacher_id,subject,message)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,values,
    );
    if (saved.rowCount) return id;
    const replay = await client.query(
      `SELECT 1 FROM teacher_feedback WHERE id=$1 AND assignment_id=$2 AND student_id=$3 AND teacher_id=$4 AND subject=$5 AND message=$6`,values,
    );
    if (!replay.rowCount) throw new FieldError('Комментарий из этой формы уже отправлен. Обновите страницу.');
    return id;
  });
}
