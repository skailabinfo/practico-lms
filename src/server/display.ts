export const MOSCOW_TIME_ZONE = 'Europe/Moscow';

const inputFormats = new Map<string,Intl.DateTimeFormat>();
const cityNames:Record<string,string> = {
  'Europe/Moscow':'Москва','Asia/Jerusalem':'Иерусалим','Europe/Berlin':'Берлин','Europe/London':'Лондон',
  'Asia/Yerevan':'Ереван','Asia/Tbilisi':'Тбилиси','Asia/Almaty':'Алматы','Asia/Dubai':'Дубай',
  'Asia/Yekaterinburg':'Екатеринбург','Asia/Novosibirsk':'Новосибирск','Asia/Vladivostok':'Владивосток',
  'America/New_York':'Нью-Йорк','America/Los_Angeles':'Лос-Анджелес','UTC':'UTC',
};

export function zoneLabel(zone:string) {
  return cityNames[zone] ?? zone.replaceAll('_',' ');
}

export function zoneShort(zone:string,date:Date) {
  if (zone===MOSCOW_TIME_ZONE) return 'МСК';
  return new Intl.DateTimeFormat('en',{timeZone:zone,timeZoneName:'shortOffset'}).formatToParts(date)
    .find(part=>part.type==='timeZoneName')!.value.replace('GMT','UTC');
}

export function calendarZones() {
  return [...new Set([...Object.keys(cityNames),...Intl.supportedValuesOf('timeZone')])];
}

export function displayDate(date: Date, timeZone=MOSCOW_TIME_ZONE) {
  return new Intl.DateTimeFormat('ru',{dateStyle:'medium',timeStyle:'short',timeZone}).format(date)+' '+zoneShort(timeZone,date);
}

export function lessonOpensLabel(mode:string,date:Date|null) {
  if (mode==='manual') return 'Откроет преподаватель';
  return date ? 'Откроется '+displayDate(date) : 'Дата открытия пока не назначена';
}

export function dateInput(date: Date | null, timeZone=MOSCOW_TIME_ZONE) {
  if (!date) return '';
  let format=inputFormats.get(timeZone);
  if (!format) {
    format=new Intl.DateTimeFormat('sv-SE',{dateStyle:'short',timeStyle:'short',hourCycle:'h23',timeZone});
    inputFormats.set(timeZone,format);
  }
  return format.format(date).replace(' ','T');
}
