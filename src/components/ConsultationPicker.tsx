import { CalendarDays, ChevronLeft, ChevronRight, Clock3 } from 'lucide-react';
import { useState, type MouseEvent } from 'react';
import { calendarMonth } from '@/server/calendar';

interface BookingDay {
  key: string;
  label: string;
  slots: { id: string; start: string; range: string; minutes: number }[];
}

interface Props {
  days: BookingDay[];
  requestedDay: string | null;
  today: string;
  path: string;
  requestId: string;
}

const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

export default function ConsultationPicker({ days, requestedDay, today, path, requestId }: Props) {
  const [selectedDay, setSelectedDay] = useState(days.find(day => day.key === requestedDay) ?? days[0]);
  const [slotId, setSlotId] = useState('');
  const month = calendarMonth(selectedDay.key.slice(0, 7), today);
  const byDate = new Map(days.map(day => [day.key, day]));
  const next = days.find(day => day.key.slice(0, 7) > month.month);
  const previous = days.findLast(day => day.key.slice(0, 7) < month.month);
  const selectedSlot = selectedDay.slots.find(slot => slot.id === slotId);
  const duration = selectedDay.slots[0].minutes;
  const uniformDuration = selectedDay.slots.every(slot => slot.minutes === duration);
  const dayUrl = (day: BookingDay) => path + '?choose=1&day=' + day.key + '#choose-time';

  function chooseDay(event: MouseEvent<HTMLAnchorElement>, day: BookingDay) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (day.key === selectedDay.key) return;
    setSelectedDay(day);
    setSlotId('');
    window.history.replaceState(window.history.state, '', dayUrl(day));
  }

  return <form id="choose-time" className="slot-picker" action={dayUrl(selectedDay)} method="post">
    <input type="hidden" name="action" value="book" />
    <input type="hidden" name="request_id" value={requestId} />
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
          {uniformDuration && duration + ' мин · '}Московское время</p>
        <div className="slot-options" key={selectedDay.key}>
          {selectedDay.slots.map(slot => <label key={slot.id} className="slot-option">
            <input type="radio" name="slot_id" value={slot.id} aria-label={slot.range + ' МСК'}
              required checked={slot.id === slotId} onChange={() => setSlotId(slot.id)} />
            <span>{uniformDuration ? slot.start : slot.range}</span>
          </label>)}
        </div>
      </fieldset>
    </div>
    <div className="picker-footer">
      <p role="status" className="picker-summary"><CalendarDays size={18} aria-hidden="true" />
        <span>{selectedSlot ? selectedDay.label + ' · ' + selectedSlot.range + ' МСК' : 'Выберите время для записи'}</span>
      </p>
      <div className="actions"><button type="submit" className="button">Подтвердить запись</button>
        <a className="button quiet" href={path}>Отмена</a></div>
    </div>
  </form>;
}
