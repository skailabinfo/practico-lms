import type { LessonResources } from '../lib/program-files.ts';
import { createHash, randomUUID } from 'node:crypto';
import { checkCourseManager, type CourseActor, type CourseModules } from './course-settings.ts';
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { defaultCourseTheme, type CoverSettings } from '../lib/appearance.ts';
import { saveCourseAppearance } from './appearance.ts';
import { homeworkAccess } from './homework-access.ts';
import { parseDirectoryList, readLimit, type DirectoryMember, type MemberInput } from './member-csv.ts';
import { dispatch, prepareDispatch, type MailAudience } from './mail-dispatch.ts';
import { enqueueAccess } from './mail.ts';
import { groupMembers } from './participants.ts';
import { MOSCOW_TIME_ZONE } from './display.ts';
import { FieldError, field, isUuid, readEmail, readText } from './validation.ts';

export type Group = { id: string; name: string; status: 'active' | 'archived' };
export type Course = CourseModules & { id: string; title: string; description: string; status: 'draft' | 'published' | 'archived' };

export async function listGroups(search: string) {
  return (await db.query<Group>(
    `SELECT * FROM groups WHERE strpos(lower(name),lower($1))>0 OR $1='' ORDER BY created_at DESC,id`, [search],
  )).rows;
}

export async function groupDirectory(search: string) {
  return (await db.query<Group & { members: number; courses: number }>(
    `SELECT g.id,g.name,g.status,
       (SELECT count(*)::int FROM group_memberships m WHERE m.group_id=g.id AND m.revoked_at IS NULL) AS members,
       (SELECT count(*)::int FROM course_assignments a WHERE a.group_id=g.id AND a.status<>'archived') AS courses
     FROM groups g WHERE strpos(lower(g.name),lower($1))>0 ORDER BY g.created_at DESC,g.id`, [search],
  )).rows;
}

export async function createGroup(form: FormData) {
  const name = readText(form, 'name', 'Название группы');
  return (await db.query<Group>('INSERT INTO groups (name,timezone) VALUES ($1,$2) RETURNING *', [name,MOSCOW_TIME_ZONE])).rows[0];
}

export async function listCourses(published = false,search = '') {
  return (await db.query<Course>(
    "SELECT * FROM courses WHERE (NOT $1 OR status='published') AND strpos(lower(title),lower($2))>0 ORDER BY created_at DESC,id", [published,search],
  )).rows;
}

export async function createCourse(form: FormData, cover?: CoverSettings) {
  const title = readText(form, 'title', 'Название курса');
  const description = readText(form, 'description', 'Описание курса', 1800, false);
  return transaction(async client=>{
    const {rows:[course]}=await client.query<Course>(
      'INSERT INTO courses (title,description) VALUES ($1,$2) RETURNING *',[title,description],
    );
    if (cover) await saveCourseAppearance(course.id,{...defaultCourseTheme,cover:{...cover,mode:'image'}},form,client);
    return course;
  });
}

export async function getCourse(id: string, connection:Pick<PoolClient,'query'>=db) {
  const { rows: [course] } = await connection.query<Course & {program_order:string[]}>('SELECT * FROM courses WHERE id=$1', [id]);
  if (!course) return null;
  const { rows: lessons } = await connection.query<{
    id: string; title: string; position: number; version: number | null; has_draft: boolean; draft_token:string|null; has_quiz: boolean;
    resources:LessonResources; edit_token:string; title_value:string; editor_title:string; has_notes:boolean; has_video:boolean; editor_quiz:boolean; program_order:string[];
  }>(
    `SELECT l.id,l.position,l.program_order,r.version,COALESCE(r.title,NULLIF(d.title,''),'Урок без названия') AS title,
            COALESCE(d.resources,r.resources,'{}') AS resources, COALESCE(d.edit_token,l.published_revision_id)::text AS edit_token, COALESCE(d.title,r.title,'') AS title_value,
            d.lesson_id IS NOT NULL AS has_draft, d.edit_token AS draft_token, COALESCE(jsonb_array_length(r.quiz)>0,false) AS has_quiz,
            COALESCE(NULLIF(COALESCE(d.title,r.title),''),'Урок без названия') AS editor_title,
            COALESCE(d.notes,r.notes,'')<>'' AS has_notes,
            COALESCE(d.video_url,r.video_id,'')<>'' AS has_video,
            COALESCE(d.quiz @? '$[*] ? (@.prompt != "" || @.explanation != "" || @.correct != "" || @.options[*] != "" || @.accepted[*] != "" || @.correctChoices[*] != "")',
                     jsonb_array_length(r.quiz)>0,false) AS editor_quiz
     FROM lessons l LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id
     LEFT JOIN lesson_drafts d ON d.lesson_id=l.id
     WHERE l.course_id=$1 ORDER BY l.position`, [id],
  );
  return { course, lessons };
}

export async function publishCourse(id: string,actor?:CourseActor) {
  await transaction(async client => {
    await checkCourseManager(actor,id,client);
    const result = await client.query(
      `UPDATE courses SET status='published' WHERE id=$1 AND status IN ('draft','published')
       AND EXISTS (SELECT FROM lessons WHERE course_id=$1 AND published_revision_id IS NOT NULL)`, [id],
    );
    if (!result.rowCount) throw new FieldError('Опубликуйте хотя бы один урок перед публикацией курса.');
  });
}

export async function lockGroup(connection: PoolClient, id: string) {
  const { rows: [group] } = await connection.query<Group>(
    "SELECT * FROM groups WHERE id=$1 AND status='active' FOR UPDATE", [id],
  );
  if (!group) throw new FieldError('Группа недоступна.');
  return group;
}

export async function assignCourse(groupId: string, courseId: string) {
  if (!isUuid(courseId)) throw new FieldError('Выберите опубликованный курс.', 'course_id');
  return transaction(async connection => {
    await lockGroup(connection, groupId);
    const result = await connection.query<{ id: string; status: string }>(
      `INSERT INTO course_assignments (group_id,course_id)
       SELECT $1,id FROM courses WHERE id=$2 AND status='published'
       ON CONFLICT (group_id,course_id) DO NOTHING RETURNING id,status`, [groupId,courseId],
    );
    if (result.rowCount) return result.rows[0];
    const { rows: [existing] } = await connection.query<{ id: string; status: string }>(
      'SELECT id,status FROM course_assignments WHERE group_id=$1 AND course_id=$2', [groupId,courseId],
    );
    if (!existing) throw new FieldError('Выберите опубликованный курс.', 'course_id');
    return existing;
  });
}

export async function activateAssignment(groupId: string, assignmentId: string) {
  if (!isUuid(assignmentId)) throw new FieldError('Назначение недоступно.');
  return transaction(async connection => {
    await lockGroup(connection, groupId);
    const result = await connection.query(
      `UPDATE course_assignments a SET status='active' FROM courses c
       WHERE a.id=$1 AND a.group_id=$2 AND a.status='draft' AND a.course_id=c.id AND c.status='published'
         AND EXISTS (SELECT FROM lessons l WHERE l.course_id=c.id AND l.published_revision_id IS NOT NULL)`,
      [assignmentId,groupId],
    );
    if (!result.rowCount) {
      const alreadyActive = await connection.query(
        "SELECT FROM course_assignments WHERE id=$1 AND group_id=$2 AND status='active'", [assignmentId,groupId],
      );
      if (alreadyActive.rowCount) return;
      throw new FieldError('Для активации нужен опубликованный курс с уроком.');
    }
    const { rows } = await connection.query<{ user_id: string; grant_id: string }>(
      'SELECT user_id,grant_id FROM group_memberships m WHERE group_id=$1 AND revoked_at IS NULL AND membership_includes_assignment(m,$2) ORDER BY user_id', [groupId,assignmentId],
    );
    for (const member of rows) await enqueueAccess(connection,member.user_id,assignmentId,member.grant_id);
  });
}

function consultationLimit(form: FormData) {
  const value = field(form,'consultation_limit');
  if (form.get('consultation_mode') !== 'optional') return readLimit(value);
  if (!form.has('consultations_enabled')) return 0;
  const limit = readLimit(value || '1');
  if (limit < 1) throw new FieldError('При включенных консультациях укажите число от 1 до 999999.', 'consultation_limit');
  return limit;
}

export async function changeConsultationLimit(groupId: string, userId: string, form: FormData) {
  const result = await db.query(
    `UPDATE group_memberships m SET consultation_limit=$3 FROM groups g
     WHERE m.group_id=g.id AND g.id=$1 AND g.status='active' AND m.user_id=$2 AND m.revoked_at IS NULL`,
    [groupId,userId,consultationLimit(form)],
  );
  if (!result.rowCount) throw new FieldError('Участник недоступен.');
}

export async function addMember(groupId: string, form: FormData) {
  const name = readText(form, 'name', 'Имя участника');
  const email = readEmail(field(form, 'email'));
  return addMembers(groupId,[{name,email,limit:consultationLimit(form)}]);
}

function compareEnrollmentEmails(a:{email:string},b:{email:string}) {
  if (a.email === b.email) return 0;
  return a.email < b.email ? -1 : 1;
}

export async function addMembers(groupId:string, members:(MemberInput & {line?:number})[]) {
  return transaction(async connection => {
    await lockGroup(connection,groupId);
    let added = 0;
    for (const member of [...members].sort(compareEnrollmentEmails)) {
      try {
        if ((await addToGroup(connection,groupId,member)).added) added++;
      } catch (error) {
        if (error instanceof FieldError && member.line) throw new FieldError('Строка '+member.line+'. '+error.message,'member_list');
        throw error;
      }
    }
    return added;
  });
}

type PurchasedAccess = {assignmentId:string|null};

export async function addToGroup(connection:PoolClient, groupId:string, {name,email,limit}:MemberInput, purchase?:PurchasedAccess) {
  const {id:studentId} = await lockEnrollmentStudent(connection,{name,email});
  return grantGroupMembership(connection,groupId,studentId,limit,purchase);
}

function selectedGroupIds(form:FormData, required:boolean) {
  const groupIds = [...new Set(form.getAll('group_id').map(value => typeof value === 'string' ? value.toLowerCase() : ''))];
  if ((required && !groupIds.length) || !groupIds.every(isUuid)) throw new FieldError('Выберите хотя бы одну доступную группу.','group_id');
  return groupIds;
}

async function resolveEnrollmentGroups(connection:PoolClient|typeof db, groupIds:string[], lock:boolean, members:DirectoryMember[] = []) {
  if (!groupIds.length) return;
  // Lock overlapping groups in the same order before locking any accounts.
  const {rows} = await connection.query<{id:string}>(
    "SELECT id FROM groups WHERE id=ANY($1::uuid[]) AND status='active' ORDER BY id"+(lock ? ' FOR UPDATE' : ''),[groupIds],
  );
  if (rows.length === groupIds.length) return;
  const active = new Set(rows.map(g=>g.id));
  const row = members.find(member=>member.line !== undefined && member.groupId && !active.has(member.groupId));
  if (row) throw new FieldError('Строка '+row.line+'. Группа с таким ID не найдена среди активных.','member_list');
  throw new FieldError('Одна из выбранных групп больше недоступна. Проверьте список.','group_id');
}

async function grantSelectedGroups(connection:PoolClient, studentId:string, groupIds:string[], limit:number) {
  let added = 0;
  for (const id of groupIds) {
    if ((await grantGroupMembership(connection,id,studentId,limit)).added) added++;
  }
  return added;
}

export function directoryEnrollmentPlan(form:FormData) {
  const groups = selectedGroupIds(form,false);
  const limit = consultationLimit(form);
  const paste = field(form,'action') === 'paste';
  const preview = paste && field(form,'intent') === 'preview';
  const members:DirectoryMember[] = paste
    ? parseDirectoryList(field(form,'member_list'))
    : [{name:readText(form,'name','Имя участника'),email:readEmail(field(form,'email'))}];
  const sharedChoice = groups.length > 1 ? 'common' : groups[0] ?? 'none';
  const entries = members.map(member=>{
    // A stable key keeps a choice with its participant when rows are edited or reordered.
    const key = createHash('sha256').update(member.email).digest('base64url');
    const source = member.groupId ?? sharedChoice;
    const submitted = paste ? field(form,'row_group_'+key).toLowerCase() : '';
    const previousSource = field(form,'row_source_'+key);
    const overridden = Boolean(submitted && submitted !== previousSource);
    const choice = overridden ? submitted : source;
    if (choice !== 'none' && choice !== 'common' && !isUuid(choice)) {
      throw new FieldError('Строка '+member.line+'. Выберите группу из списка.','member_list');
    }
    const targets = choice === 'common' ? groups : choice === 'none' ? [] : [choice];
    if (!targets.length && member.limit && !submitted && !preview) {
      throw new FieldError('Строка '+member.line+'. Для консультаций выберите группу в предпросмотре или укажите ее ID.','member_list');
    }
    return {...member,key,choice,reviewed:Boolean(submitted),targets,
      groupId:isUuid(choice) ? choice : undefined,limit:targets.length ? member.limit ?? limit : 0,
      // Preserve an explicit choice even when a later change to the defaults happens to match it.
      baseline:overridden && choice === source ? 'explicit' : source};
  });
  const groupIds = [...new Set(entries.flatMap(entry=>entry.targets))];
  if (limit && !groupIds.length && !preview && entries.some(entry=>!entry.reviewed)) {
    throw new FieldError('Выберите группу для консультаций.','group_id');
  }
  return {entries,groupIds,sharedGroups:groups};
}

export type DirectoryEnrollmentPlan = ReturnType<typeof directoryEnrollmentPlan>;

export async function checkDirectoryPreview({entries,groupIds}:DirectoryEnrollmentPlan) {
  await resolveEnrollmentGroups(db,groupIds,false,entries);
  const {rows:staff} = await db.query<{email:string}>('SELECT email FROM "user" WHERE email=ANY($1::text[]) AND role<>$2',[entries.map(e=>e.email),'student']);
  const staffEmails = new Set(staff.map(person=>person.email));
  const staffRow = entries.find(entry=>staffEmails.has(entry.email));
  if (staffRow) throw new FieldError('Строка '+staffRow.line+'. Этот email используется сотрудником.','member_list');
}

export async function saveDirectoryMembers({entries,groupIds}:DirectoryEnrollmentPlan) {
  return transaction(async connection => {
    await resolveEnrollmentGroups(connection,groupIds,true,entries);
    let created = 0;
    let added = 0;
    let studentId = '';
    for (const member of entries.toSorted(compareEnrollmentEmails)) {
      try {
        const account = await lockEnrollmentStudent(connection,member);
        studentId = account.id;
        if (account.created) created++;
        added += await grantSelectedGroups(connection,account.id,member.targets,member.limit);
      } catch (error) {
        if (error instanceof FieldError && member.line) throw new FieldError('Строка '+member.line+'. '+error.message,'member_list');
        throw error;
      }
    }
    return {created,existing:entries.length-created,added,groupIds,studentId};
  });
}

export async function enrollSelectedParticipants(form:FormData, participantId?:string) {
  const groupIds = selectedGroupIds(form,true);
  const ids = participantId ? [participantId] : [...new Set(form.getAll('participant_id').map(String))];
  if (!ids.length || !ids.every(isUuid)) throw new FieldError('Отметьте участников для зачисления.','participant_id');
  const limit = participantId ? 0 : consultationLimit(form);
  return transaction(async connection => {
    await resolveEnrollmentGroups(connection,groupIds,true);
    const {rows} = await connection.query<{id:string;email:string}>(
      `SELECT id,email FROM "user" WHERE id=ANY($1::text[]) AND role='student'`,[ids],
    );
    if (rows.length !== ids.length) throw new FieldError('Один из участников больше недоступен. Проверьте список.','participant_id');
    let added = 0;
    for (const person of rows.sort(compareEnrollmentEmails)) {
      await lockEnrollmentStudent(connection,{id:person.id});
      added += await grantSelectedGroups(connection,person.id,groupIds,limit);
    }
    return {groupIds,added,skipped:groupIds.length*ids.length-added};
  });
}

export async function lockEnrollmentStudent(connection: PoolClient, person: {id:string} | {name:string;email:string}) {
  if ('id' in person) {
    const {rows:[student]} = await connection.query<{id:string}>(
      `SELECT id FROM "user" WHERE id=$1 AND role='student' FOR UPDATE`, [person.id],
    );
    if (!student) throw new FieldError('Участник больше недоступен.');
    return {id:student.id,created:false};
  }
  const inserted = await connection.query(
    `INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3) ON CONFLICT (email) DO NOTHING`, [randomUUID(),person.name,person.email],
  );
  const { rows: [user] } = await connection.query<{ id: string; role: string }>(
    'SELECT id,role FROM "user" WHERE email=$1 FOR UPDATE', [person.email],
  );
  if (!user) throw new FieldError('Не удалось найти участника. Повторите добавление.', 'email');
  if (user.role !== 'student') throw new FieldError('Этот email используется сотрудником.', 'email');
  return {id:user.id,created:inserted.rowCount===1};
}

async function grantGroupMembership(connection: PoolClient, groupId: string, studentId: string, limit: number, purchase?:PurchasedAccess) {
  const assignmentId = purchase?.assignmentId ?? null;
  const { rows: [membership] } = await connection.query<{ grant_id: string }>(
    `INSERT INTO group_memberships (group_id,user_id,consultation_limit,all_courses) VALUES ($1,$2,$3,$4)
     ON CONFLICT (group_id,user_id) DO UPDATE SET revoked_at=NULL,grant_id=gen_random_uuid(),added_at=now(),
       consultation_limit=EXCLUDED.consultation_limit,all_courses=EXCLUDED.all_courses
     WHERE group_memberships.revoked_at IS NOT NULL RETURNING grant_id`, [groupId,studentId,limit,assignmentId===null],
  );
  if (membership) {
    // A fresh grant must not inherit purchases from a previously revoked membership.
    await connection.query('DELETE FROM member_course_grants WHERE group_id=$1 AND user_id=$2',[groupId,studentId]);
  }
  if (assignmentId) {
    const grant = await connection.query(`INSERT INTO member_course_grants(group_id,user_id,assignment_id)
      SELECT group_id,user_id,$3 FROM group_memberships WHERE group_id=$1 AND user_id=$2 AND NOT all_courses
      ON CONFLICT DO NOTHING`,[groupId,studentId,assignmentId]);
    if (!grant.rowCount) return {studentId,added:false as const};
  } else if (!membership) {
    // Re-importing an existing member must preserve their purchased course access.
    if (!purchase) return {studentId,added:false as const};
    const expanded = await connection.query(
      'UPDATE group_memberships SET all_courses=true WHERE group_id=$1 AND user_id=$2 AND NOT all_courses',[groupId,studentId],
    );
    if (!expanded.rowCount) return {studentId,added:false as const};
  }
  const { rows: assignments } = await connection.query<{ id: string;grant_id:string;already_granted:boolean }>(
    `SELECT a.id,m.grant_id,($3::uuid IS NULL AND EXISTS (
       SELECT FROM member_course_grants grant_row WHERE grant_row.group_id=a.group_id
         AND grant_row.user_id=m.user_id AND grant_row.assignment_id=a.id
     )) AS already_granted FROM course_assignments a JOIN courses c ON c.id=a.course_id
     JOIN group_memberships m ON m.group_id=a.group_id AND m.user_id=$2
     WHERE a.group_id=$1 AND a.status='active' AND c.status='published'
       AND ($3::uuid IS NULL OR a.id=$3) ORDER BY a.created_at,a.id`, [groupId,studentId,assignmentId],
  );
  for (const assignment of assignments) {
    if (!assignment.already_granted) await enqueueAccess(connection,studentId,assignment.id,assignment.grant_id);
  }
  return {studentId,added:true as const,courseAvailable:assignments.length>0};
}

export async function revokeMember(groupId: string, userId: string) {
  await transaction(async connection => {
    await lockGroup(connection, groupId);
    await connection.query(
      'UPDATE group_memberships SET revoked_at=now() WHERE group_id=$1 AND user_id=$2 AND revoked_at IS NULL', [groupId,userId],
    );
    await connection.query(
      `UPDATE consultation_bookings b SET cancelled_at=now() FROM consultation_slots s
       WHERE b.slot_id=s.id AND b.group_id=$1 AND b.user_id=$2 AND b.cancelled_at IS NULL AND s.starts_at>now()`,
      [groupId,userId],
    );
  });
}

export async function resendInvite(groupId: string, userId: string) {
  if (!isUuid(userId)) throw new FieldError('Выберите участника для повторной отправки.');
  const {rows:[template]}=await db.query<{id:string}>('SELECT id FROM mail_templates WHERE repeat_access');
  if (!template) throw new FieldError('Шаблон повторной отправки доступа недоступен.');
  const audience:MailAudience={mode:'people',people:[{groupId,userId}]};
  const preview=await prepareDispatch(template.id,audience);
  await dispatch(template.id,audience,randomUUID(),preview.version);
}

export async function getGroup(id: string) {
  const { rows: [group] } = await db.query<Group>('SELECT * FROM groups WHERE id=$1', [id]);
  if (!group) return null;
  const [assignments, members] = await Promise.all([
    db.query<{ id: string; course_id: string; title: string; status: 'draft' | 'active' | 'archived';
      homework_enabled:boolean|null; homework_active:boolean; course_archived:boolean }>(
      `SELECT a.id,a.course_id,c.title,a.status,a.homework_enabled,${homeworkAccess} AS homework_active,c.status='archived' AS course_archived
       FROM course_assignments a JOIN courses c ON c.id=a.course_id
       WHERE a.group_id=$1 ORDER BY a.created_at,a.id`, [id],
    ),
    groupMembers(id),
  ]);
  return { group, assignments: assignments.rows, members };
}
