import type { PoolClient } from 'pg';
import { availabilityWindows, splitAvailability } from '../lib/availability.ts';
import { calendarBlocks, requireCalendarCheck } from './google-calendar.ts';
import { db, transaction } from './db.ts';
import { MOSCOW_TIME_ZONE } from './display.ts';
import { checkScheduleZone, consultationZoomUrl } from './meetings.ts';
import { zoomJoinLink } from './meeting-link.ts';
import { studentAssignment, type Assignment } from './student.ts';
import { teachingCourse } from './teaching.ts';
import { FieldError, field, isUuid, localDate, readText } from './validation.ts';

type Slot = { id:string; starts_at:Date; ends_at:Date };
type HostedSlot = Slot & {host_id:string};
type NamedSlot = HostedSlot & { host_name:string };
type History = Slot & { booking_id:string; zoom_url:string|null; host_name:string };
type ManagedSlot = NamedSlot & { closed_at:Date|null; participant:string|null; booking_id:string|null };

const bookableHost = (lock = false) => `(h.role='admin' OR (
  h.role='teacher' AND h.activated_at IS NOT NULL AND EXISTS (
    SELECT 1 FROM teaching_assignments ta WHERE ta.teacher_id=h.id AND ta.assignment_id=$3 ${lock ? 'FOR KEY SHARE' : ''}
  )
))`;

export function bookingStatus(booking: Pick<Slot,'starts_at'|'ends_at'>, now=Date.now()) {
  if (booking.ends_at.getTime() <= now) return 'Завершена';
  return booking.starts_at.getTime() <= now ? 'Идет' : 'Запланирована';
}

export async function consultationCalendar(userId:string, assignment:Assignment) {
  const [available, history] = await Promise.all([
    db.query<NamedSlot>(
      `SELECT s.id,s.host_id,h.name AS host_name,s.starts_at,s.ends_at FROM consultation_slots s
       JOIN "user" h ON h.id=s.host_id
       WHERE s.group_id=$1 AND s.closed_at IS NULL AND s.starts_at>now() AND ${bookableHost()}
       AND NOT EXISTS (SELECT 1 FROM consultation_bookings b WHERE b.slot_id=s.id AND b.cancelled_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM consultation_bookings b JOIN consultation_slots booked ON booked.id=b.slot_id
         WHERE b.user_id=$2 AND b.cancelled_at IS NULL AND booked.starts_at<s.ends_at AND booked.ends_at>s.starts_at)
       ORDER BY s.starts_at,h.name,s.id`, [assignment.group_id,userId,assignment.id],
    ),
    db.query<History>(
      `SELECT s.id,s.starts_at,s.ends_at,${consultationZoomUrl} AS zoom_url,b.id AS booking_id,h.name AS host_name
       FROM consultation_bookings b JOIN consultation_slots s ON s.id=b.slot_id
       JOIN "user" h ON h.id=s.host_id
       JOIN groups g ON g.id=b.group_id
       WHERE b.user_id=$1 AND b.group_id=$2 AND b.cancelled_at IS NULL
       ORDER BY (s.ends_at>now()) DESC,CASE WHEN s.ends_at>now() THEN s.starts_at END,s.starts_at DESC,b.booked_at DESC`, [userId,assignment.group_id],
    ),
  ]);
  const remaining = Math.max(0,assignment.consultation_limit-history.rows.length);
  const candidates = remaining ? available.rows : [];
  const blocked = await calendarBlocks(candidates);
  return {available:candidates.filter(slot=>!blocked.has(slot)), history:history.rows, remaining,
    calendarUnavailable:[...blocked.values()].includes('unavailable')};
}

export async function changeBooking(userId:string, assignmentId:string, form:FormData) {
  return transaction(async connection => {
    const assignment = await studentAssignment(userId,assignmentId,connection);
    if (!assignment?.has_consultation_access) return false;
    const action = field(form,'action');
    if (action === 'confirm-cancel') {
      const id = field(form,'booking_id');
      if (!isUuid(id)) return false;
      const result = await connection.query(
        `UPDATE consultation_bookings b SET cancelled_at=COALESCE(b.cancelled_at,now()) FROM consultation_slots s
         WHERE b.id=$1 AND b.user_id=$2 AND b.group_id=$3 AND b.slot_id=s.id AND s.starts_at>now()`, [id,userId,assignment.group_id],
      );
      if (!result.rowCount) throw new FieldError('Эту запись уже нельзя отменить.');
      return true;
    }
    const slotId = field(form,'slot_id');
    const requestId = field(form,'request_id');
    if (action !== 'book' || !isUuid(slotId) || !isUuid(requestId)) return false;
    // Serialize bookings for the same person, including across their different groups.
    await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1,1))',[userId]);
    const prior = await connection.query<{id:string;slot_id:string;group_id:string}>(
      'SELECT id,slot_id,group_id FROM consultation_bookings WHERE request_id=$1 AND user_id=$2',[requestId,userId]);
    if (prior.rowCount) {
      const booking = prior.rows[0];
      return booking.slot_id === slotId && booking.group_id === assignment.group_id ? booking.id : false;
    }
    const slot = (await connection.query<HostedSlot>(
      `SELECT s.id,s.host_id,s.starts_at,s.ends_at FROM consultation_slots s JOIN "user" h ON h.id=s.host_id
       WHERE s.id=$1 AND s.group_id=$2 AND s.closed_at IS NULL AND s.starts_at>now() AND ${bookableHost(true)} FOR UPDATE OF s`,
      [slotId,assignment.group_id,assignment.id],
    )).rows[0];
    if (!slot) throw new FieldError('Это время уже недоступно.');
    const used = await connection.query<{ count:number }>(
      'SELECT count(*)::int FROM consultation_bookings WHERE user_id=$1 AND group_id=$2 AND cancelled_at IS NULL',[userId,assignment.group_id],
    );
    if (used.rows[0].count >= assignment.consultation_limit) throw new FieldError('Все доступные консультации уже использованы.');
    const conflict = await connection.query(
      `SELECT 1 FROM consultation_bookings b JOIN consultation_slots s ON s.id=b.slot_id
       WHERE b.cancelled_at IS NULL AND (s.id=$1 OR (b.user_id=$2 AND s.starts_at<$4 AND s.ends_at>$3)) LIMIT 1`,
      [slotId,userId,slot.starts_at,slot.ends_at],
    );
    if (conflict.rowCount) throw new FieldError('Это время уже занято. Выберите другое.');
    requireCalendarCheck((await calendarBlocks([slot],connection)).get(slot));
    if (+slot.starts_at<=Date.now()) throw new FieldError('Это время уже недоступно.');
    const booked = await connection.query<{id:string}>(
      'INSERT INTO consultation_bookings (slot_id,group_id,user_id,request_id) VALUES ($1,$2,$3,$4) RETURNING id',
      [slotId,assignment.group_id,userId,requestId]);
    return booked.rows[0].id;
  });
}

export async function groupBookingHistory(groupId:string,userId:string) {
  return (await db.query<Pick<Slot,'starts_at'|'ends_at'> & { user_id:string }>(
    `SELECT b.user_id,s.starts_at,s.ends_at
     FROM consultation_bookings b JOIN consultation_slots s ON s.id=b.slot_id
     WHERE b.group_id=$1 AND b.user_id=$2 AND b.cancelled_at IS NULL ORDER BY s.starts_at DESC,b.booked_at DESC`, [groupId,userId],
  )).rows;
}

export async function setConsultationRoom(groupId:string, form:FormData) {
  const link = readText(form,'room_url','Постоянная ссылка Zoom',1000,false);
  const room = link === 'https://zoom.us/test' ? link : zoomJoinLink(link,'room_url');
  const result = await db.query("UPDATE groups SET consultation_zoom_url=$2 WHERE id=$1 AND status='active'",[groupId,room]);
  if (!result.rowCount) throw new FieldError('Группа недоступна.');
}

export async function managedSlots(groupId:string, hostId?:string) {
  const slots = (await db.query<ManagedSlot>(
    `SELECT s.id,s.host_id,h.name AS host_name,s.starts_at,s.ends_at,s.closed_at,b.id AS booking_id,u.name AS participant
     FROM consultation_slots s JOIN "user" h ON h.id=s.host_id
     LEFT JOIN consultation_bookings b ON b.slot_id=s.id AND b.cancelled_at IS NULL
     LEFT JOIN "user" u ON u.id=b.user_id
     WHERE s.group_id=$1 AND ($2::text IS NULL OR s.host_id=$2) ORDER BY s.starts_at,h.name,s.id`, [groupId,hostId ?? null],
  )).rows;
  const blocked = await calendarBlocks(slots.filter(slot=>!slot.closed_at && !slot.booking_id && +slot.starts_at>Date.now()));
  return slots.map(slot=>({...slot,calendarBlock:blocked.get(slot)}));
}

export async function writeSlot(hostId:string, groupId:string, form:FormData, teacherAssignment?:string,timeZone=MOSCOW_TIME_ZONE) {
  return transaction(async connection => {
    if (teacherAssignment && (await teachingCourse(hostId,teacherAssignment,connection))?.group_id !== groupId) return false;
    const action = field(form,'action');
    if (action === 'close-slot' || action === 'cancel-slot-booking') {
      const slotId = field(form,'slot_id');
      if (!isUuid(slotId)) throw new FieldError('Выберите время консультации.');
      const locked = await connection.query(
        `SELECT id FROM consultation_slots WHERE id=$1 AND group_id=$2
         AND ($3::text IS NULL OR host_id=$3) AND starts_at>now() FOR UPDATE`,
        [slotId,groupId,teacherAssignment ? hostId : null]);
      if (!locked.rowCount) throw new FieldError('Это время уже нельзя закрыть.');
      const {rows:[booked]} = await connection.query<{id:string}>(
        'SELECT id FROM consultation_bookings WHERE slot_id=$1 AND cancelled_at IS NULL FOR UPDATE',[slotId]);
      if (action === 'close-slot' && booked) throw new FieldError('Это время уже забронировано. Подтвердите отмену консультации.');
      if (action === 'cancel-slot-booking' && (!booked || booked.id !== field(form,'booking_id')))
        throw new FieldError('Запись изменилась. Проверьте расписание еще раз.');
      await connection.query('UPDATE consultation_slots SET closed_at=COALESCE(closed_at,now()) WHERE id=$1',[slotId]);
      await connection.query('UPDATE consultation_bookings SET cancelled_at=now() WHERE slot_id=$1 AND cancelled_at IS NULL',[slotId]);
      return;
    }
    await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1,2))',[hostId]);
    if (form.has('calendar_timezone')) {
      const assignment=field(form,'assignment_id');
      const {rows:[schedule]}=await connection.query<{calendar_timezone:string}>('SELECT calendar_timezone FROM course_assignments WHERE id=$1 AND group_id=$2 FOR SHARE',[assignment,groupId]);
      if (!schedule) throw new FieldError('Расписание группы недоступно.');
      checkScheduleZone(field(form,'calendar_timezone'),schedule.calendar_timezone);
      timeZone=schedule.calendar_timezone;
    }
    const {slots} = await availableIntervals(hostId,form,connection,timeZone);
    if (!slots.length) throw new FieldError('В выбранное время календарь занят. Укажите другой интервал.');
    const zoom = zoomJoinLink(readText(form,'slot_zoom','Ссылка Zoom',1000,false),'slot_zoom');
    const starts = slots.map(slot => slot.starts_at);
    const ends = slots.map(slot => slot.ends_at);
    await connection.query(
      `INSERT INTO consultation_slots (host_id,group_id,starts_at,ends_at,zoom_url)
       SELECT $1,$2,start_at,end_at,$5 FROM unnest($3::timestamptz[], $4::timestamptz[]) AS new_slot(start_at,end_at)`,
      [hostId,groupId,starts,ends,zoom]);
    return slots.length;
  });
}

export async function availabilityPreview(hostId:string, form:FormData,timeZone=MOSCOW_TIME_ZONE) {
  try {
    if (form.has('calendar_timezone')) checkScheduleZone(field(form,'calendar_timezone'),timeZone);
    const plan = await availableIntervals(hostId,form,db,timeZone);
    return Response.json({slots:plan.slots.map(slot=>({start:slot.starts_at,end:slot.ends_at})),remainder:plan.remainder});
  } catch (error) {
    if (error instanceof FieldError) return Response.json({error:error.message},{status:400});
    throw error;
  }
}

export function slotNotice(saved:string|null, count:number) {
  if (saved === 'add-availability' && Number.isSafeInteger(count) && count > 0) return `Открыто слотов для записи: ${count}.`;
  if (saved === 'add-slot') return 'Время открыто для записи.';
  if (saved === 'close-slot' || saved === 'cancel-slot-booking') return 'Время закрыто.';
}

export async function availableIntervals(hostId:string,form:FormData,connection:typeof db | PoolClient=db,timeZone=MOSCOW_TIME_ZONE) {
  const plan = field(form,'action')==='add-slot'
    ? {slots:[singleSlot(form,timeZone)],remainder:0}
    : splitAvailability(availabilityWindows(form),field(form,'duration'),Date.now(),timeZone);
  const proposed = plan.slots.map(slot=>({host_id:hostId,starts_at:slot.start,ends_at:slot.end}));
  const blocks = await calendarBlocks(proposed,connection);
  if ([...blocks.values()].includes('unavailable')) requireCalendarCheck('unavailable');
  const slots = proposed.filter(slot=>!blocks.has(slot));
  if (slots.length) {
    const starts = slots.map(slot=>slot.starts_at);
    const ends = slots.map(slot=>slot.ends_at);
    const overlaps = await connection.query(
      `SELECT 1 FROM consultation_slots s JOIN unnest($2::timestamptz[], $3::timestamptz[]) AS new_slot(start_at,end_at)
       ON s.starts_at < new_slot.end_at AND s.ends_at > new_slot.start_at
       WHERE s.host_id=$1 AND s.closed_at IS NULL LIMIT 1`, [hostId,starts,ends]);
    if (overlaps.rowCount) throw new FieldError('Часть времени уже занята консультацией. Измените интервалы и попробуйте снова.');
  }
  return {slots,remainder:plan.remainder};
}

// Also accept the original single-slot form from an already open calendar.
function singleSlot(form:FormData,timeZone:string) {
  const start = localDate(field(form,'slot_start'),'slot_start',timeZone);
  const end = localDate(field(form,'slot_end'),'slot_end',timeZone);
  if (!start || start <= new Date()) throw new FieldError('Укажите будущее время начала.', 'slot_start');
  if (!end || end <= start) throw new FieldError('Окончание должно быть позже начала.', 'slot_end');
  return {start,end};
}
