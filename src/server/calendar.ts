import { MOSCOW_TIME_ZONE } from './display.ts';

export function dayKey(date: Date) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone:MOSCOW_TIME_ZONE,dateStyle:'short' }).format(date);
}

export function calendarMonth(value: string | null, today: string) {
  const month = value && /^20\d\d-(?:0[1-9]|1[0-2])$/.test(value) ? value : today.slice(0,7);
  const first = new Date(`${month}-01T00:00:00Z`);
  const monthAt = (offset: number) => new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+offset,1));
  const lastDay = new Date(monthAt(1).getTime()-86400000).getUTCDate();
  return {
    month,
    label:new Intl.DateTimeFormat('ru',{ month:'long',year:'numeric',timeZone:'UTC' }).format(first).replace(/\s*г\.$/,''),
    previous:monthAt(-1).toISOString().slice(0,7),
    next:monthAt(1).toISOString().slice(0,7),
    offset:(first.getUTCDay()+6)%7,
    days:Array.from({ length:lastDay },(_,index) => `${month}-${String(index+1).padStart(2,'0')}`),
  };
}

export const calendarDay = (date: Date) => {
  const sameYear = dayKey(date).slice(0,4) === dayKey(new Date()).slice(0,4);
  return new Intl.DateTimeFormat('ru',{ timeZone:MOSCOW_TIME_ZONE,weekday:'long',day:'numeric',month:'long',year:sameYear ? undefined : 'numeric' }).format(date);
};
export const calendarTime = (date: Date) =>
  new Intl.DateTimeFormat('ru',{ timeZone:MOSCOW_TIME_ZONE,hour:'2-digit',minute:'2-digit',hourCycle:'h23' }).format(date);
export function meetingTime(start: Date, end: Date) {
  const finish = dayKey(start) === dayKey(end)
    ? calendarTime(end) : `${calendarDay(end)}, ${calendarTime(end)}`;
  return `${calendarTime(start)} – ${finish} МСК`;
}

export type CalendarView = 'calendar' | 'list';

export function courseCalendarPath(assignmentId: string, month: string, options: { view?: CalendarView; event?: string } = {}) {
  const query = new URLSearchParams({month});
  if (options.view === 'list') query.set('view','list');
  if (options.event) query.set('event',options.event);
  return `/courses/${assignmentId}/calendar?${query}${options.event ? '#event-details' : ''}`;
}

export function workshopPath(assignmentId: string, meetingId: string) {
  return `/courses/${assignmentId}/workshops/${meetingId}`;
}
