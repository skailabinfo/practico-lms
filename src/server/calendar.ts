import { MOSCOW_TIME_ZONE, zoneShort } from './display.ts';

export function dayKey(date: Date, timeZone=MOSCOW_TIME_ZONE) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone,dateStyle:'short' }).format(date);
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

export const calendarDay = (date: Date, timeZone=MOSCOW_TIME_ZONE) => {
  const sameYear = dayKey(date,timeZone).slice(0,4) === dayKey(new Date(),timeZone).slice(0,4);
  return new Intl.DateTimeFormat('ru',{ timeZone,weekday:'long',day:'numeric',month:'long',year:sameYear ? undefined : 'numeric' }).format(date);
};
export const calendarTime = (date: Date, timeZone=MOSCOW_TIME_ZONE) =>
  new Intl.DateTimeFormat('ru',{ timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23' }).format(date);
export function meetingTime(start: Date, end: Date, timeZone=MOSCOW_TIME_ZONE) {
  const firstZone=zoneShort(timeZone,start), lastZone=zoneShort(timeZone,end);
  const finish = dayKey(start,timeZone) === dayKey(end,timeZone)
    ? calendarTime(end,timeZone) : calendarDay(end,timeZone)+', '+calendarTime(end,timeZone);
  return calendarTime(start,timeZone)+(firstZone===lastZone?'':' '+firstZone)+' – '+finish+' '+lastZone;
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
