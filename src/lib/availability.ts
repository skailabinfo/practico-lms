import { MOSCOW_TIME_ZONE } from '../server/display.ts';
import { FieldError, localDate } from '../server/validation.ts';

export interface AvailabilityWindow {
  date: string;
  from: string;
  until: string;
}

export function availabilityWindows(form: FormData): AvailabilityWindow[] {
  const dates = form.getAll('window_date');
  const starts = form.getAll('window_from');
  const ends = form.getAll('window_until');
  if (starts.length !== dates.length || ends.length !== dates.length) throw new FieldError('Заполните начало и конец каждого интервала.');
  return dates.map((date, index) => ({ date: String(date), from: String(starts[index]), until: String(ends[index]) }));
}

export function splitAvailability(windows: AvailabilityWindow[], minutes: string, now = Date.now(), timeZone=MOSCOW_TIME_ZONE) {
  const duration = Number(minutes);
  if (!/^\d+$/.test(minutes) || !Number.isSafeInteger(duration) || duration < 1) {
    throw new FieldError('Введите длительность в целых минутах.', 'duration');
  }
  if (!windows.length) throw new FieldError('Добавьте хотя бы один интервал.');
  const ranges = windows.map(({date, from, until}, index) => {
    const start = localDate(date + 'T' + from,'window_from-'+index,timeZone);
    const nextDay=until==='00:00' && from!=='00:00';
    const endDate=nextDay ? new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10) : date;
    const end = localDate(endDate + 'T' + until,'window_until-'+index,timeZone);
    if (!start || !end) throw new FieldError('Заполните дату и время каждого интервала.');
    if (start.getTime() <= now) throw new FieldError('Укажите будущее время начала.', 'window_from-' + index);
    if (end <= start) throw new FieldError('Конец интервала должен быть позже начала.', 'window_until-' + index);
    const total = (end.getTime() - start.getTime()) / 60000;
    const count = Math.floor(total / duration);
    if (!count) throw new FieldError('Интервал короче одной консультации.', 'window_until-' + index);
    return {start:start.getTime(), end:end.getTime(), count, remainder:total % duration};
  }).sort((a,b) => a.start - b.start);

  if (ranges.some((range, i) => i > 0 && range.start < ranges[i - 1].end)) {
    throw new FieldError('Интервалы пересекаются. Укажите отдельные промежутки времени.');
  }
  if (ranges.reduce((sum, range) => sum + range.count, 0) > 2000) {
    throw new FieldError('За один раз можно открыть до 2000 слотов. Разделите расписание на несколько частей.');
  }
  const slots = ranges.flatMap(range => Array.from({length:range.count}, (_,i) => ({
    start:new Date(range.start + i * duration * 60000),
    end:new Date(range.start + (i + 1) * duration * 60000),
  })));
  return {slots, remainder:ranges.reduce((sum, range) => sum + range.remainder, 0)};
}
