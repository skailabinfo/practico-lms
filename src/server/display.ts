export const MOSCOW_TIME_ZONE = 'Europe/Moscow';

const timestamp = new Intl.DateTimeFormat('ru', {
  dateStyle:'medium', timeStyle:'short', timeZone:MOSCOW_TIME_ZONE,
});
const inputTimestamp = new Intl.DateTimeFormat('sv-SE', {
  dateStyle:'short', timeStyle:'short', hourCycle:'h23', timeZone:MOSCOW_TIME_ZONE,
});

export function displayDate(date: Date) {
  return `${timestamp.format(date)} МСК`;
}

export function lessonOpensLabel(mode:string,date:Date|null) {
  if (mode==='manual') return 'Откроет преподаватель';
  return date ? 'Откроется '+displayDate(date) : 'Дата открытия пока не назначена';
}

export function dateInput(date: Date | null) {
  return date ? inputTimestamp.format(date).replace(' ','T') : '';
}
