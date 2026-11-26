import { db, transaction } from './db.ts';
import { FieldError, field, isUuid, localDate, readText } from './validation.ts';

export type Meeting = {
  id: string; title: string; starts_at: Date; ends_at: Date; zoom_url: string | null; cancelled_at: Date | null; lesson_id: string | null;
};
type Schedule = { id: string; group_id: string; name: string; timezone: string; status: string };

export async function courseSchedules(courseId: string) {
  return (await db.query<Schedule>(
    `SELECT a.id,a.group_id,g.name,g.timezone,a.status FROM course_assignments a JOIN groups g ON g.id=a.group_id
     WHERE a.course_id=$1 AND a.status<>'archived' AND g.status='active' ORDER BY g.name,a.id`, [courseId],
  )).rows;
}

export async function scheduledMeetings(assignmentId: string) {
  return (await db.query<Meeting>(
    'SELECT id,title,starts_at,ends_at,zoom_url,cancelled_at,lesson_id FROM course_meetings WHERE assignment_id=$1 ORDER BY starts_at,id',
    [assignmentId],
  )).rows;
}

export async function scheduledLessonDates(assignmentId: string) {
  const { rows } = await db.query<{ lesson_id: string; opens_at: Date }>(
    'SELECT lesson_id,opens_at FROM lesson_releases WHERE assignment_id=$1', [assignmentId],
  );
  return new Map(rows.map(row => [row.lesson_id,row.opens_at]));
}

export function zoomJoinLink(value: string) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const supportedHost = ['zoom.us','zoom.com'].some(host => url.hostname === host || url.hostname.endsWith('.'+host));
    const joinPath = /^\/(?:j|w)\/\d{9,12}\/?$|^\/my\/[\w.-]+\/?$|^\/wc\/join\/\d{9,12}\/?$/;
    if (url.protocol === 'https:' && supportedHost && !url.username && !url.password && !url.port && joinPath.test(url.pathname)) {
      return url.href;
    }
  } catch { /* The same field feedback covers malformed and unsupported links. */ }
  throw new FieldError('Вставьте ссылку для участника из приглашения Zoom.', 'zoom_url');
}

export async function writeMeeting(courseId: string, form: FormData) {
  const assignmentId = field(form,'assignment_id');
  const id = field(form,'meeting_id');
  const action = field(form,'action');
  if (!isUuid(assignmentId) || (id && !isUuid(id))) throw new FieldError('Выберите расписание группы.');
  return transaction(async connection => {
    const { rows:[schedule] } = await connection.query<{ timezone:string }>(
      `SELECT g.timezone FROM course_assignments a JOIN groups g ON g.id=a.group_id
       JOIN courses c ON c.id=a.course_id WHERE a.id=$1 AND a.course_id=$2
       AND a.status<>'archived' AND g.status='active' AND c.status<>'archived' FOR SHARE OF a,g,c`, [assignmentId,courseId],
    );
    if (!schedule) throw new FieldError('Расписание группы недоступно.');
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
    const start = localDate(field(form,'starts_at'),schedule.timezone,'starts_at');
    const end = localDate(field(form,'ends_at'),schedule.timezone,'ends_at');
    if (!start) throw new FieldError('Укажите начало встречи.', 'starts_at');
    if (!end || end <= start) throw new FieldError('Окончание должно быть позже начала.', 'ends_at');
    const zoom = zoomJoinLink(readText(form,'zoom_url','Ссылка Zoom',1000,false));
    const lesson = field(form,'lesson_id') || null;
    if (lesson) {
      if (!isUuid(lesson)) throw new FieldError('Выберите урок этого курса.', 'lesson_id');
      const result = await connection.query('SELECT id FROM lessons WHERE id=$1 AND course_id=$2 FOR SHARE',[lesson,courseId]);
      if (!result.rowCount) throw new FieldError('Выберите урок этого курса.', 'lesson_id');
    }
    const lessonCourse = lesson ? courseId : null;
    if (id) {
      const result = await connection.query(
        `UPDATE course_meetings SET title=$3,starts_at=$4,ends_at=$5,zoom_url=$6,lesson_id=$7,lesson_course_id=$8
         WHERE id=$1 AND assignment_id=$2 AND cancelled_at IS NULL`, [id,assignmentId,title,start,end,zoom,lesson,lessonCourse],
      );
      if (!result.rowCount) throw new FieldError('Встреча недоступна.');
    } else {
      await connection.query(
        'INSERT INTO course_meetings(assignment_id,title,starts_at,ends_at,zoom_url,lesson_id,lesson_course_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [assignmentId,title,start,end,zoom,lesson,lessonCourse],
      );
    }
    return assignmentId;
  });
}
