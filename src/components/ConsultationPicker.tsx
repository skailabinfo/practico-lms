import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock3, UserRound } from 'lucide-react';
import { useState, type MouseEvent } from 'react';
import { calendarMonth } from '@/server/calendar';

interface BookingDay {
  key: string;
  label: string;
  slots: { id: string; start: string; range: string; minutes: number }[];
}

interface BookingHost {
  id: string;
  name: string;
  days: BookingDay[];
}

interface Props {
  hosts: BookingHost[];
  requestedHost: string | null;
  requestedDay: string | null;
  today: string;
  zoneLabel:string;
  path: string;
  requestId: string;
}

const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

export default function ConsultationPicker({ hosts, requestedHost, requestedDay, today, zoneLabel, path, requestId }: Props) {
  const [selection, setSelection] = useState(() => ({
    hostId: hosts.find(host => host.id === requestedHost)?.id
      ?? hosts.find(host => host.days.some(day => day.key === requestedDay))?.id ?? hosts[0].id,
    dayKey: requestedDay,
  }));
  const selectedHost = hosts.find(host => host.id === selection.hostId) ?? hosts[0];
  const days = selectedHost.days;
  const selectedDay = days.find(day => day.key === selection.dayKey) ?? days[0];
  const [slotId, setSlotId] = useState('');
  const month = calendarMonth(selectedDay.key.slice(0, 7), today);
  const byDate = new Map(days.map(day => [day.key, day]));
  const next = days.find(day => day.key.slice(0, 7) > month.month);
  const previous = days.findLast(day => day.key.slice(0, 7) < month.month);
  const selectedSlot = selectedDay.slots.find(slot => slot.id === slotId);
  const startCounts=Map.groupBy(selectedDay.slots,slot=>slot.start);
  const duration = selectedDay.slots[0].minutes;
  const uniformDuration = selectedDay.slots.every(slot => slot.minutes === duration);
  const dayUrl = (day: BookingDay, host = selectedHost) =>
    path + '?' + new URLSearchParams({choose:'1',host:host.id,day:day.key}) + '#choose-time';

  function chooseDay(event: MouseEvent<HTMLAnchorElement>, day: BookingDay, host = selectedHost) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (day.key === selectedDay.key && host.id === selectedHost.id) return;
    setSelection({hostId:host.id,dayKey:day.key});
    setSlotId('');
    window.history.replaceState(window.history.state, '', dayUrl(day,host));
  }

  return <form id="choose-time" className="slot-picker" action={dayUrl(selectedDay)} method="post">
    <input type="hidden" name="action" value="book" />
    <input type="hidden" name="request_id" value={requestId} />
    <div className="picker-hosts">
      <h3 id="picker-host-title"><UserRound size={16} aria-hidden="true" />Преподаватель</h3>
      {hosts.length > 1 ? <nav aria-labelledby="picker-host-title" className="picker-host-options">
        {hosts.map(host => {
          const day = host.days.find(item => item.key === selectedDay.key) ?? host.days[0];
          const active = host.id === selectedHost.id;
          return <a key={host.id} className="picker-host-option" href={dayUrl(day,host)}
            aria-current={active ? 'true' : undefined} onClick={event => chooseDay(event,day,host)}>
            <span>{host.name}</span><Check size={15} aria-hidden="true" />
          </a>;
        })}
      </nav> : <p className="picker-host-name">{selectedHost.name}</p>}
    </div>
    <div className="picker-panes">
      <section className="picker-calendar" aria-label="Выберите дату консультации">
        <div className="picker-month">
          <h3 aria-live="polite">{month.label}</h3>
          <nav aria-label="Месяцы со свободным временем">
            {[{day: previous, label: 'Предыдущий месяц со слотами', Icon: ChevronLeft}, {day: next, label: 'Следующий месяц со слотами', Icon: ChevronRight}].map(({day, label, Icon}) =>
              <a key={label} className="picker-arrow" aria-label={label} aria-disabled={!day || undefined}
                href={day && dayUrl(day)} onClick={day && (event => chooseDay(event, day))}><Icon size={18} aria-hidden="true" /></a>
            )}
          </nav>
        </div>
        <div className="picker-grid">
          {weekdays.map(name => <span className="picker-weekday" key={name}>{name}</span>)}
          {Array.from({length: month.offset}, (_, index) => <span key={index} aria-hidden="true" />)}
          {month.days.map(key => {
            const day = byDate.get(key);
            const number = Number(key.slice(-2));
            return day ? <a key={key} className="picker-day" href={dayUrl(day)} aria-label={day.label}
              aria-current={key === selectedDay.key ? 'true' : undefined} onClick={event => chooseDay(event, day)}>{number}</a>
              : <span key={key} className="picker-day closed" aria-hidden="true">{number}</span>;
          })}
        </div>
        <p className="picker-legend">Есть свободное время</p>
      </section>
      <fieldset className="picker-times">
        <legend className="sr-only">Свободное время на {selectedDay.label}</legend>
        <h3 className="picker-date" aria-live="polite">{selectedDay.label}</h3>
        <p className="picker-zone"><Clock3 size={15} aria-hidden="true" />
          {uniformDuration && duration + ' мин · '}{zoneLabel}</p>
        <div className="slot-options" key={selectedHost.id+'/'+selectedDay.key}>
          {selectedDay.slots.map(slot => <label key={slot.id} className="slot-option">
            <input type="radio" name="slot_id" value={slot.id} aria-label={slot.range}
              required checked={slot.id === slotId} onChange={() => setSlotId(slot.id)} />
            <span>{uniformDuration && startCounts.get(slot.start)?.length===1 ? slot.start : slot.range}</span>
          </label>)}
        </div>
      </fieldset>
    </div>
    <div className="picker-footer">
      <p role="status" className="picker-summary"><CalendarDays size={18} aria-hidden="true" />
        <span>{selectedSlot ? selectedHost.name + ' · ' + selectedDay.label + ' · ' + selectedSlot.range : 'Выберите время для записи'}</span>
      </p>
      <div className="actions"><button type="submit" className="button">Подтвердить запись</button>
        <a className="button quiet" href={path}>Отмена</a></div>
    </div>
  </form>;
}
