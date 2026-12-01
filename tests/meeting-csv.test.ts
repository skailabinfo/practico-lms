import assert from 'node:assert/strict';
import test from 'node:test';
import { splitAvailability } from '../src/lib/availability.ts';
import { dayKey, meetingTime } from '../src/server/calendar.ts';
import { dateInput } from '../src/server/display.ts';
import { markMeetingDuplicates, meetingCsvTemplate, parseMeetingCsv } from '../src/server/meeting-csv.ts';
import { localDate } from '../src/server/validation.ts';

test('course calendars use the selected local date, offset and DST rules',()=>{
  const zone='America/New_York';
  const start=localDate('2031-12-31T23:40','starts_at',zone)!;
  assert.equal(start.toISOString(),'2032-01-01T04:40:00.000Z');
  assert.equal(dayKey(start,zone),'2031-12-31');
  assert.equal(dateInput(start,zone),'2031-12-31T23:40');
  assert.throws(()=>localDate('2026-03-08T02:30','starts_at',zone),/пропущено или повторяется/);
  assert.throws(()=>localDate('2026-11-01T01:30','starts_at',zone),/пропущено или повторяется/);
  assert.equal(meetingTime(new Date('2026-11-01T05:30Z'),new Date('2026-11-01T06:30Z'),zone),'01:30 UTC-4 – 01:30 UTC-5');
  const {slots}=splitAvailability([{date:'2026-03-08',from:'21:00',until:'00:00'}],'60',0,zone);
  assert.equal(slots.length,3);
  assert.equal(dateInput(slots[2].end,zone),'2026-03-09T00:00');
});

test('calendar CSV accepts Excel formats, reordered headings, optional end and participant links',()=>{
  const zone='Asia/Jerusalem';
  const [sample]=parseMeetingCsv(meetingCsvTemplate('2030-06-01'),zone);
  assert.equal(sample.start.toISOString(),'2030-06-01T07:00:00.000Z');
  assert.equal(+sample.end-+sample.start,90*60000);
  const [first,second]=parseMeetingCsv('Ссылка,Дата,Название,Время\r\nhttps://teams.microsoft.com/meet/test,01.12.2030,"Практика, часть 1",9:15\r\n,02.12.2030,Разбор,11:00',zone);
  assert.equal(first.title,'Практика, часть 1');
  assert.equal(first.start.toISOString(),'2030-12-01T07:15:00.000Z');
  assert.equal(+first.end-+first.start,3600000);
  assert.equal(second.url,null);
  assert.deepEqual(markMeetingDuplicates([first,second,second],[first]).map(row=>row.duplicate),[true,false,true]);
  assert.throws(()=>markMeetingDuplicates([first],[{...first,url:null}]),/Строка 2/);
  const headings='Название занятия\tДата\tВремя\tСсылка\n';
  assert.throws(()=>parseMeetingCsv(headings+'\nОшибочная дата\t31.02.2030\t15:30\t',zone),/Строка 3/);
  assert.throws(()=>parseMeetingCsv(headings+'Неверная ссылка\t01.01.2030\t15:30\thttp://example.com',zone),/HTTPS/);
  assert.throws(()=>parseMeetingCsv(meetingCsvTemplate('2030-06-01').replace('11:30','09:00'),zone),/позже начала/);
});
