export function dayKey(date: Date, timezone: string) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone:timezone,dateStyle:'short' }).format(date);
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

export const calendarDay = (date: Date, timezone: string) =>
  new Intl.DateTimeFormat('ru',{ timeZone:timezone,weekday:'long',day:'numeric',month:'long' }).format(date);
export const calendarTime = (date: Date, timezone: string) =>
  new Intl.DateTimeFormat('ru',{ timeZone:timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23' }).format(date);
export function meetingTime(start: Date, end: Date, timezone: string) {
  const finish = dayKey(start,timezone) === dayKey(end,timezone)
    ? calendarTime(end,timezone) : `${calendarDay(end,timezone)}, ${calendarTime(end,timezone)}`;
  return `${calendarTime(start,timezone)} – ${finish}`;
}
