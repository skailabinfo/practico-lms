export function displayDate(date: Date, timezone: string) {
  return new Intl.DateTimeFormat('ru', {
    dateStyle:'medium', timeStyle:'short', timeZone:timezone,
  }).format(date);
}

export function releaseLabel(date: Date, timezone: string) {
  const day = new Intl.DateTimeFormat('ru', { day:'numeric', month:'long', year:'numeric', timeZone:timezone })
    .format(date).replace(/\s*г\.$/, '');
  const time = new Intl.DateTimeFormat('ru', { hour:'2-digit', minute:'2-digit', timeZone:timezone }).format(date);
  return `Откроется ${day} в ${time}`;
}

export function dateInput(date: Date | null, timezone: string) {
  return date ? new Intl.DateTimeFormat('sv-SE', {
    timeZone:timezone, dateStyle:'short', timeStyle:'short', hourCycle:'h23',
  }).format(date).replace(' ','T') : '';
}

export function timezoneLabel(timeZone: string) {
  return new Intl.DateTimeFormat('ru', { timeZone, timeZoneName:'longGeneric' })
    .formatToParts().find(part => part.type === 'timeZoneName')?.value ?? timeZone;
}
