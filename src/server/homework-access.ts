import { checkCourseManager, type CourseActor } from './course-settings.ts';
import { db, transaction } from './db.ts';
import { FieldError, field, isUuid } from './validation.ts';

export const homeworkAccess = 'COALESCE(a.homework_enabled,c.homework_enabled)';

export async function homeworkGroups(courseId: string) {
  return (await db.query<{id:string; name:string; homework_enabled:boolean|null; enabled:boolean}>(
    `SELECT a.id,g.name,a.homework_enabled,${homeworkAccess} AS enabled
     FROM course_assignments a JOIN groups g ON g.id=a.group_id JOIN courses c ON c.id=a.course_id
     WHERE a.course_id=$1 AND a.status<>'archived' AND g.status='active' ORDER BY lower(g.name),a.id`,
    [courseId],
  )).rows;
}

export async function setCourseHomework(courseId: string,form: FormData,actor?:CourseActor) {
  const mode = field(form,'homework');
  if (mode !== 'on' && mode !== 'off') throw new FieldError('Выберите настройку домашних заданий.');
  return transaction(async client => {
    await checkCourseManager(actor,courseId,client);
    const changed = await client.query("UPDATE courses SET homework_enabled=$2 WHERE id=$1 AND status<>'archived'",[courseId,mode==='on']);
    if (!changed.rowCount) throw new FieldError('Курс недоступен.');
    if (form.has('apply_to_all')) {
      await client.query('UPDATE course_assignments SET homework_enabled=NULL WHERE course_id=$1 AND homework_enabled IS NOT NULL',[courseId]);
    }
    return true;
  });
}

export async function setAssignmentHomework(scope: 'course'|'group',id: string,form: FormData,actor?:CourseActor) {
  const assignmentId = field(form,'assignment_id');
  const mode = field(form,'homework');
  if (!isUuid(assignmentId) || !['inherit','on','off'].includes(mode)) throw new FieldError('Выберите настройку домашних заданий.');
  const owner = scope === 'course' ? 'a.course_id' : 'a.group_id';
  return transaction(async client => {
    if (scope==='course') await checkCourseManager(actor,id,client);
    const changed = await client.query(
      `UPDATE course_assignments a SET homework_enabled=$3 FROM groups g,courses c
       WHERE a.id=$1 AND ${owner}=$2 AND g.id=a.group_id AND c.id=a.course_id
       AND a.status<>'archived' AND g.status='active' AND c.status<>'archived'`,
      [assignmentId,id,mode === 'inherit' ? null : mode === 'on'],
    );
    return Boolean(changed.rowCount);
  });
}
