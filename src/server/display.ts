export function displayDate(date: Date, timezone: string) {
  return new Intl.DateTimeFormat('ru', {
    dateStyle:'medium', timeStyle:'short', timeZone:timezone,
  }).format(date);
}

export function dateInput(date: Date | null, timezone: string) {
  return date ? new Intl.DateTimeFormat('sv-SE', {
    timeZone:timezone, dateStyle:'short', timeStyle:'short', hourCycle:'h23',
  }).format(date).replace(' ','T') : '';
}

export function utcOffset(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en', { timeZone, timeZoneName:'shortOffset' }).formatToParts(date);
  return parts.find(part => part.type === 'timeZoneName')?.value.replace('GMT','UTC');
}
