import { checkCourseManager, type CourseActor } from './course-settings.ts';
import type { PoolClient } from 'pg';
import { calendarZones, MOSCOW_TIME_ZONE } from './display.ts';
import { markMeetingDuplicates, parseMeetingCsv } from './meeting-csv.ts';
import { meetingJoinLink } from './meeting-link.ts';
import { db, transaction } from './db.ts';
import { activeAssignment, assignmentTables } from './teaching.ts';
import { FieldError, field, isUuid, localDate, readText } from './validation.ts';

export type Meeting = {
  id: string; title: string; starts_at: Date; ends_at: Date; zoom_url: string | null; cancelled_at: Date | null; lesson_id: string | null;
};
type ScheduledMeeting = Meeting & {teacher_id:string|null;teacher_name:string|null};
type TeacherMeeting = Omit<Meeting,'cancelled_at'> & {
  calendar_timezone:string;assignment_id:string;course_title:string;group_name:string;lesson_title:string|null;
  state:'cancelled'|'ended'|'in_progress'|'upcoming';
};
export type MeetingPeriod = 'upcoming'|'archive'|'all';

export const consultationZoomUrl = "COALESCE(CASE WHEN h.role='teacher' THEN s.zoom_url END,g.consultation_zoom_url,s.zoom_url)";
type Schedule = { calendar_timezone:string; id: string; group_id: string; name: string; status: string; consultation_zoom_url: string | null };

export async function courseSchedules(courseId: string) {
  return (await db.query<Schedule>(
    `SELECT a.id,a.group_id,g.name,g.consultation_zoom_url,a.status,a.calendar_timezone FROM course_assignments a JOIN groups g ON g.id=a.group_id
     WHERE a.course_id=$1 AND a.status<>'archived' AND g.status='active' ORDER BY g.name,a.id`, [courseId],
  )).rows;
}

export async function unlinkedWorkshops(courseId:string) {
  return (await db.query<{id:string;title:string;starts_at:Date;group_name:string;calendar_timezone:string}>(`SELECT m.id,m.title,m.starts_at,g.name AS group_name,a.calendar_timezone FROM course_meetings m
    JOIN course_assignments a ON a.id=m.assignment_id JOIN groups g ON g.id=a.group_id
    WHERE a.course_id=$1 AND a.status<>'archived' AND g.status='active' AND m.lesson_id IS NULL AND m.cancelled_at IS NULL AND m.ends_at>now()
    ORDER BY m.starts_at,g.name,m.id`,[courseId])).rows;
}
export async function attachWorkshop(actor:CourseActor,courseId:string,lesson:string,meeting:string) {
  if (!isUuid(lesson) || !isUuid(meeting)) throw new FieldError('Выберите запланированный воркшоп.');
  return transaction(async client=>{
    await checkCourseManager(actor,courseId,client);
    const result=await client.query(`UPDATE course_meetings m SET lesson_id=l.id,lesson_course_id=l.course_id
      FROM lessons l JOIN courses c ON c.id=l.course_id JOIN course_assignments a ON a.course_id=c.id JOIN groups g ON g.id=a.group_id
      WHERE l.course_id=$1 AND l.id=$2 AND m.id=$3 AND m.assignment_id=a.id AND a.status<>'archived' AND c.status<>'archived' AND g.status='active'
        AND m.cancelled_at IS NULL AND m.ends_at>now() AND (m.lesson_id IS NULL OR m.lesson_id=l.id)`,[courseId,lesson,meeting]);
    if (!result.rowCount) throw new FieldError('Воркшоп уже привязан к другому уроку или недоступен. Выберите актуальное занятие.');
  });
}

export async function renameWorkshop(courseId:string,meetingId:string,actor:CourseActor,title:string,previousTitle:string) {
  return transaction(async client=>{
    await checkCourseManager(actor,courseId,client);
    const result=await client.query(`UPDATE course_meetings m SET title=$3
      FROM course_assignments a JOIN groups g ON g.id=a.group_id JOIN courses c ON c.id=a.course_id
      WHERE m.assignment_id=a.id AND a.course_id=$1 AND m.id=$2 AND m.title=$4 AND m.cancelled_at IS NULL
      AND a.status<>'archived' AND g.status='active' AND c.status<>'archived'`,[courseId,meetingId,title,previousTitle]);
    if (!result.rowCount) throw new FieldError('Воркшоп изменился или был отменен. Проверьте актуальное расписание.','edit_token');
  });
}

export async function scheduledMeetings(assignmentId: string) {
  return (await db.query<ScheduledMeeting>(
    `SELECT m.id,m.title,m.starts_at,m.ends_at,m.zoom_url,m.cancelled_at,m.lesson_id,m.teacher_id,t.name AS teacher_name
     FROM course_meetings m LEFT JOIN "user" t ON t.id=m.teacher_id
     WHERE m.assignment_id=$1 ORDER BY m.starts_at,m.id`,[assignmentId],
  )).rows;
}

export async function meetingTeachers(assignmentId:string) {
  return (await db.query<{id:string;name:string;email:string}>(
    `SELECT t.id,t.name,t.email FROM teaching_assignments ta JOIN "user" t ON t.id=ta.teacher_id
     WHERE ta.assignment_id=$1 AND t.role='teacher' ORDER BY lower(t.name),t.email,t.id`,[assignmentId],
  )).rows;
}

export async function teacherMeetings(teacherId:string,period:MeetingPeriod='upcoming',assignmentId?:string) {
  const archived = '(m.cancelled_at IS NOT NULL OR m.ends_at<=now())';
  const filter = period==='all' ? '' : period==='archive' ? ' AND '+archived : ' AND NOT '+archived;
  const order = period==='archive' ? 'DESC' : 'ASC';
  return (await db.query<TeacherMeeting>(
    `SELECT a.calendar_timezone,m.id,a.id AS assignment_id,m.title,m.starts_at,m.ends_at,m.lesson_id,r.title AS lesson_title,
       c.title AS course_title,g.name AS group_name,
       CASE WHEN m.cancelled_at IS NULL AND m.ends_at>now() THEN m.zoom_url END AS zoom_url,
       CASE WHEN m.cancelled_at IS NOT NULL THEN 'cancelled' WHEN m.ends_at<=now() THEN 'ended'
         WHEN m.starts_at<=now() THEN 'in_progress' ELSE 'upcoming' END AS state
     ${assignmentTables} JOIN course_meetings m ON m.assignment_id=a.id AND m.teacher_id=$1
     JOIN teaching_assignments ta ON ta.assignment_id=a.id AND ta.teacher_id=m.teacher_id
     JOIN "user" t ON t.id=ta.teacher_id AND t.role='teacher' AND t.activated_at IS NOT NULL
     LEFT JOIN lessons l ON l.id=m.lesson_id LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id
     WHERE ${activeAssignment} AND ($2::uuid IS NULL OR a.id=$2)${filter}
     ORDER BY m.starts_at ${order},m.id ${order}`,[teacherId,assignmentId ?? null],
  )).rows;
}

async function lockSchedule(connection:PoolClient,courseId:string,assignmentId:string,actor:CourseActor|undefined) {
  if (!isUuid(assignmentId)) throw new FieldError('Выберите расписание группы.');
  await checkCourseManager(actor,courseId,connection);
  const {rows:[schedule]}=await connection.query<{calendar_timezone:string}>(
    `SELECT a.calendar_timezone FROM course_assignments a JOIN groups g ON g.id=a.group_id
     JOIN courses c ON c.id=a.course_id WHERE a.id=$1 AND a.course_id=$2
       AND a.status<>'archived' AND g.status='active' AND c.status<>'archived'
     FOR NO KEY UPDATE OF a FOR SHARE OF g,c`,[assignmentId,courseId]);
  if (!schedule) throw new FieldError('Расписание группы недоступно.');
  return schedule.calendar_timezone;
}

export function checkScheduleZone(expected:string,actual:string) {
  if (expected!==actual) throw new FieldError('Часовой пояс расписания изменился. Проверьте время в новом поясе.','calendar_timezone');
}

export async function setScheduleZone(courseId:string,assignmentId:string,actor:CourseActor,zone:string,expected:string) {
  if (!calendarZones().includes(zone)) throw new FieldError('Выберите часовой пояс из списка.','calendar_timezone');
  await transaction(async client=>{
    checkScheduleZone(expected,await lockSchedule(client,courseId,assignmentId,actor));
    await client.query('UPDATE course_assignments SET calendar_timezone=$2 WHERE id=$1',[assignmentId,zone]);
  });
}

export async function writeMeeting(courseId: string, form: FormData, actor?:CourseActor) {
  const assignmentId = field(form,'assignment_id');
  const id = field(form,'meeting_id');
  const action = field(form,'action');
  if (!isUuid(assignmentId) || (id && !isUuid(id))) throw new FieldError('Выберите расписание группы.');
  return transaction(async connection => {
    const zone=await lockSchedule(connection,courseId,assignmentId,actor);
    if (action === 'cancel') {
      const result = await connection.query(
        'UPDATE course_meetings SET cancelled_at=COALESCE(cancelled_at,now()) WHERE id=$1 AND assignment_id=$2',
        [id || null,assignmentId],
      );
      if (!result.rowCount) throw new FieldError('Встреча недоступна.');
      return assignmentId;
    }
    if (action !== 'save') throw new FieldError('Выберите действие с встречей.');
    const title = readText(form,'title','Название встречи');
    // Older forms and API clients without a timezone were explicitly in Moscow time.
    const inputZone=field(form,'calendar_timezone') || MOSCOW_TIME_ZONE;
    if (form.has('calendar_timezone')) checkScheduleZone(inputZone,zone);
    const start = localDate(field(form,'starts_at'),'starts_at',inputZone);
    const end = localDate(field(form,'ends_at'),'ends_at',inputZone);
    if (!start) throw new FieldError('Укажите начало встречи.', 'starts_at');
    if (!end || end <= start) throw new FieldError('Окончание должно быть позже начала.', 'ends_at');
    const zoom = meetingJoinLink(readText(form,'zoom_url','Ссылка для подключения',1000,false));
    const lesson = field(form,'lesson_id') || null;
    if (lesson) {
      if (!isUuid(lesson)) throw new FieldError('Выберите урок этого курса.', 'lesson_id');
      const result = await connection.query('SELECT id FROM lessons WHERE id=$1 AND course_id=$2 FOR SHARE',[lesson,courseId]);
      if (!result.rowCount) throw new FieldError('Выберите урок этого курса.', 'lesson_id');
    }
    const lessonCourse = lesson ? courseId : null;
    const previous = id ? (await connection.query<{teacher_id:string|null;title:string}>(
      'SELECT teacher_id,title FROM course_meetings WHERE id=$1 AND assignment_id=$2 AND cancelled_at IS NULL FOR UPDATE',[id,assignmentId],
    )).rows[0] : undefined;
    if (id && !previous) throw new FieldError('Встреча недоступна.');
    if (previous && form.has('previous_title') && field(form,'previous_title')!==previous.title) {
      throw new FieldError('Название воркшопа изменилось. Проверьте его перед сохранением.','title');
    }
    const teacher = form.has('teacher_id') ? readText(form,'teacher_id','Преподаватель',160,false)||null : previous?.teacher_id ?? null;
    if (teacher && teacher!==previous?.teacher_id) {
      const linked = await connection.query(
        `SELECT 1 FROM teaching_assignments ta JOIN "user" t ON t.id=ta.teacher_id
         WHERE ta.assignment_id=$1 AND t.id=$2 AND t.role='teacher' FOR KEY SHARE OF ta,t`,[assignmentId,teacher],
      );
      if (!linked.rowCount) throw new FieldError('Выберите преподавателя с доступом к этой группе на курсе.','teacher_id');
    }
    if (id) {
      const result = await connection.query(
        `UPDATE course_meetings SET title=$3,starts_at=$4,ends_at=$5,zoom_url=$6,lesson_id=$7,lesson_course_id=$8,teacher_id=$9
         WHERE id=$1 AND assignment_id=$2 AND cancelled_at IS NULL`, [id,assignmentId,title,start,end,zoom,lesson,lessonCourse,teacher],
      );
      if (!result.rowCount) throw new FieldError('Встреча недоступна.');
    } else {
      await connection.query(
        `INSERT INTO course_meetings(assignment_id,title,starts_at,ends_at,zoom_url,lesson_id,lesson_course_id,teacher_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,[assignmentId,title,start,end,zoom,lesson,lessonCourse,teacher],
      );
    }
    return assignmentId;
  });
}

export async function importSchedule(courseId:string,assignmentId:string,actor:CourseActor,source:string,expectedZone:string,save=false) {
  return transaction(async client=>{
    const zone=await lockSchedule(client,courseId,assignmentId,actor);
    checkScheduleZone(expectedZone,zone);
    const rows=parseMeetingCsv(source,zone);
    const existing=await client.query<{title:string;start:Date;end:Date;url:string|null}>(
      `SELECT title,starts_at AS start,ends_at AS end,zoom_url AS url FROM course_meetings
       WHERE assignment_id=$1 AND cancelled_at IS NULL AND starts_at=ANY($2::timestamptz[])`,[assignmentId,rows.map(row=>row.start)]);
    const preview=markMeetingDuplicates(rows,existing.rows);
    const fresh=preview.filter(row=>!row.duplicate);
    if (save && fresh.length) {
      await client.query(`INSERT INTO course_meetings(assignment_id,title,starts_at,ends_at,zoom_url)
        SELECT $1,title,starts_at,ends_at,url FROM unnest($2::text[],$3::timestamptz[],$4::timestamptz[],$5::text[])
        AS imported(title,starts_at,ends_at,url)`,
        [assignmentId,fresh.map(r=>r.title),fresh.map(r=>r.start),fresh.map(r=>r.end),fresh.map(r=>r.url)]);
    }
    return {rows:preview,added:fresh.length,skipped:rows.length-fresh.length};
  });
}
