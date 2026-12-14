import type { PoolClient } from 'pg';
import { managesCourse, type CourseActor } from './course-settings.ts';
import { transaction } from './db.ts';
import { FieldError, isUuid } from './validation.ts';

export const groupMaterialJoin = 'LEFT JOIN group_lesson_materials gm ON gm.assignment_id=a.id AND gm.lesson_id=l.id';
export const notesAccess = '(c.notes_enabled AND l.notes_enabled AND COALESCE(gm.notes_enabled,a.notes_enabled))';
export const quizAccess = '(c.quizzes_enabled AND l.quizzes_enabled AND COALESCE(gm.quizzes_enabled,a.quizzes_enabled))';

export const partialMaterials = `((NOT ${notesAccess} AND btrim(r.notes)<>'') OR (NOT ${quizAccess} AND jsonb_array_length(r.quiz)>0))`;
const hasFiles = "jsonb_array_length(COALESCE(r.resources->'files','[]'))>0";
export const countsTowardsProgress = `(NOT ${partialMaterials} OR ${hasFiles} OR r.video_id IS NOT NULL OR (${notesAccess} AND btrim(r.notes)<>'') OR (${quizAccess} AND jsonb_array_length(r.quiz)>0))`;
export const completedForGroup = `CASE WHEN p.completed_at IS NULL AND ${partialMaterials} AND (NOT ${quizAccess} OR jsonb_array_length(r.quiz)=0)
          AND (r.video_id IS NOT NULL OR (${notesAccess} AND btrim(r.notes)<>'') OR (p.files_done AND ${hasFiles}))
          AND (r.video_id IS NULL OR p.video_done) AND (NOT ${notesAccess} OR btrim(r.notes)='' OR p.notes_done)
          THEN p.visited_at ELSE p.completed_at END`;

export type MaterialOverride = { lessonId:string; notes:boolean|null; quiz:boolean|null };
export type GroupMaterialChanges = { notes?:boolean; quiz?:boolean; lessons?:MaterialOverride[] };
type GroupDefaults = {
  assignmentId:string; courseTitle:string; groupName:string; revision:number;
  notes:boolean; quiz:boolean; courseNotes:boolean; courseQuiz:boolean;
};
type LessonAccess = MaterialOverride & {
  position:number; title:string; lessonNotes:boolean; lessonQuiz:boolean; effectiveNotes:boolean; effectiveQuiz:boolean;
};

async function groupDefaults(client:PoolClient,courseId:string,assignmentId:string,edit:boolean) {
  const result = await client.query<GroupDefaults>(
    `SELECT a.id AS "assignmentId", c.title AS "courseTitle", g.name AS "groupName",
       a.notes_enabled AS notes, a.quizzes_enabled AS quiz, a.material_access_version AS revision,
       c.notes_enabled AS "courseNotes", c.quizzes_enabled AS "courseQuiz"
     FROM courses c JOIN course_assignments a ON a.course_id=c.id JOIN groups g ON g.id=a.group_id
     WHERE c.id=$1 AND a.id=$2 AND c.status<>'archived' AND a.status<>'archived' AND g.status='active'
     FOR SHARE OF c,g ` + (edit ? 'FOR UPDATE OF a' : 'FOR SHARE OF a'), [courseId,assignmentId],
  );
  return result.rows[0];
}

export async function getGroupMaterials(actor:CourseActor,courseId:string,assignmentId:string) {
  return transaction(async client=>{
    if (!await managesCourse(actor,courseId,client)) return null;
    const group=await groupDefaults(client,courseId,assignmentId,false);
    if (!group) return null;
    const {rows:lessons}=await client.query<LessonAccess>(
      `SELECT l.id AS "lessonId",l.position,COALESCE(NULLIF(d.title,''),r.title,'Урок без названия') AS title,
         l.notes_enabled AS "lessonNotes",l.quizzes_enabled AS "lessonQuiz",
         gm.notes_enabled AS notes,gm.quizzes_enabled AS quiz,
         ${notesAccess} AS "effectiveNotes",${quizAccess} AS "effectiveQuiz"
       FROM course_assignments a JOIN courses c ON c.id=a.course_id JOIN lessons l ON l.course_id=c.id
       LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id LEFT JOIN lesson_drafts d ON d.lesson_id=l.id
       ${groupMaterialJoin} WHERE a.id=$1 ORDER BY l.position`,[assignmentId],
    );
    return {...group,lessons};
  });
}

export async function saveGroupMaterials(actor:CourseActor,courseId:string,assignmentId:string,revision:number,changes:GroupMaterialChanges) {
  const edits=changes.lessons ?? [];
  const ids=edits.map(edit=>edit.lessonId.toLowerCase());
  if (ids.some(id=>!isUuid(id)) || new Set(ids).size!==ids.length) throw new FieldError('Проверьте выбранные уроки.');
  return transaction(async client=>{
    if (!await managesCourse(actor,courseId,client)) return null;
    const group=await groupDefaults(client,courseId,assignmentId,true);
    if (!group) return null;
    if (group.revision!==revision) throw new FieldError('Настройки группы уже изменились. Проверьте актуальные значения и повторите выбор.','revision');
    if (ids.length) {
      const lessons=await client.query('SELECT id FROM lessons WHERE course_id=$1 AND id=ANY($2::uuid[]) FOR KEY SHARE',[courseId,ids]);
      if (lessons.rowCount!==ids.length) throw new FieldError('Один из уроков недоступен в этом курсе. Проверьте список уроков.');
    }
    const inherit=edits.filter(edit=>edit.notes===null && edit.quiz===null);
    const custom=edits.filter(edit=>edit.notes!==null || edit.quiz!==null);
    let modified=0;
    if (inherit.length) {
      const removed=await client.query('DELETE FROM group_lesson_materials WHERE assignment_id=$1 AND lesson_id=ANY($2::uuid[])',
        [assignmentId,inherit.map(edit=>edit.lessonId)]);
      modified+=removed.rowCount ?? 0;
    }
    if (custom.length) {
      const saved=await client.query(
        `INSERT INTO group_lesson_materials AS gm (course_id,assignment_id,lesson_id,notes_enabled,quizzes_enabled)
         SELECT $1,$2,lesson,notes,quiz FROM unnest($3::uuid[],$4::boolean[],$5::boolean[]) AS edits(lesson,notes,quiz)
         ON CONFLICT (assignment_id,lesson_id) DO UPDATE SET notes_enabled=EXCLUDED.notes_enabled,quizzes_enabled=EXCLUDED.quizzes_enabled
         WHERE (gm.notes_enabled,gm.quizzes_enabled) IS DISTINCT FROM (EXCLUDED.notes_enabled,EXCLUDED.quizzes_enabled)`,
        [courseId,assignmentId,custom.map(edit=>edit.lessonId),custom.map(edit=>edit.notes),custom.map(edit=>edit.quiz)],
      );
      modified+=saved.rowCount ?? 0;
    }
    const notes=changes.notes ?? group.notes;
    const quiz=changes.quiz ?? group.quiz;
    if (!modified && notes===group.notes && quiz===group.quiz) return {assignmentId,revision};
    const {rows:[updated]}=await client.query<{revision:number}>(
      'UPDATE course_assignments SET notes_enabled=$2,quizzes_enabled=$3,material_access_version=material_access_version+1 WHERE id=$1 RETURNING material_access_version AS revision',
      [assignmentId,notes,quiz],
    );
    return {assignmentId,revision:updated.revision};
  });
}
