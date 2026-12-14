import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendQuiz, buildQuiz, gradeQuiz, manualQuestion, publicQuiz, quizDraft, quizMaximum, readQuizAnswers } from '../src/server/quiz.ts';
import { renderNotes } from '../src/server/notes.ts';
import { renderMarkdown } from '../src/server/markdown.ts';
import { dateInput, displayDate } from '../src/server/display.ts';
import { calendarMonth, dayKey, meetingTime } from '../src/server/calendar.ts';
import { FieldError, localDate, normalizeEmail, youtubeId } from '../src/server/validation.ts';

test('quiz public data omits answers and scores all submitted options on the server', () => {
  const quiz = buildQuiz([
    { prompt:'Первый вопрос', options:['А','Б','','Г'], correct:'3', explanation:'Пояснение' },
    { prompt:'Второй вопрос', options:['Первый','Второй','',''], correct:'0', explanation:'' },
  ]);
  assert.equal(quiz[0].options.length, 3);
  assert.equal(quiz[0].correctId, quiz[0].options[2].id);
  assert.deepEqual(Object.keys(publicQuiz(quiz)[0]).sort(), ['id','options','prompt']);
  const answers = { [quiz[0].id]:quiz[0].options[2].id, [quiz[1].id]:quiz[1].options[1].id };
  assert.equal(gradeQuiz(quiz,answers),1);
  assert.throws(() => gradeQuiz(quiz,{ ...answers,[quiz[0].id]:quiz[1].options[0].id }), FieldError);
  assert.throws(() => gradeQuiz(quiz,{ [quiz[0].id]:quiz[0].options[2].id }), FieldError);
});

test('mixed quiz types round-trip through the editor and award weighted points', () => {
  const form = new FormData();
  appendQuiz(form,[
    {prompt:'Два варианта',kind:'multiple',options:['А','Б','В'],correct:'',correctChoices:['0','2'],points:2,explanation:''},
    {prompt:'Город',kind:'text',options:[],correct:'',accepted:['Москва','Город Москва'],points:3,explanation:'Столица'},
    {prompt:'Верно?',kind:'boolean',options:[],correct:'1',explanation:''},
  ]);
  const quiz = buildQuiz(quizDraft(form));
  const [multiple,text,boolean] = quiz;
  const attempt = new FormData();
  attempt.append('answer-'+multiple.id,multiple.options[2].id);
  attempt.append('answer-'+multiple.id,multiple.options[0].id);
  attempt.set('answer-'+text.id,' ГОРОД  МОСКВА ');
  attempt.set('answer-'+boolean.id,boolean.options[1].id);
  assert.equal(quizMaximum(quiz),6);
  const answers = readQuizAnswers(attempt);
  assert.equal(gradeQuiz(quiz,answers),6);
  assert.equal(gradeQuiz(quiz,{...answers,[multiple.id]:multiple.options[0].id}),4);
  assert.throws(() => gradeQuiz(quiz,{...answers,[multiple.id]:[multiple.options[0].id,multiple.options[0].id]}),FieldError);
  assert.throws(() => gradeQuiz(quiz,{...answers,[boolean.id]:[boolean.options[0].id,boolean.options[1].id]}),FieldError);
  assert.doesNotMatch(JSON.stringify(publicQuiz(quiz)),/Москва|Столица|correct|accepted/);
});

test('matching validates unique pairs, grades the full mapping and hides its key', () => {
  const draft={kind:'matching' as const,prompt:'Сопоставьте',options:[],correct:'',explanation:'',points:4,pairs:[{left:'Длина',right:'Метр'},{left:'Время',right:'Секунда'}]};
  const form=new FormData();
  appendQuiz(form,[draft]);
  const [question]=buildQuiz(quizDraft(form));
  const right=question.leftItems!.map(left=>question.matches![left.id]);
  assert.equal(gradeQuiz([question],{[question.id]:right}),4);
  assert.equal(gradeQuiz([question],{[question.id]:right.toReversed()}),0);
  assert.throws(()=>gradeQuiz([question],{[question.id]:[right[0],right[0]]}),FieldError);
  assert.throws(()=>buildQuiz([{...draft,pairs:[draft.pairs[0],{left:'Ширина',right:'метр'}]}]),FieldError);
  assert.equal('matches' in publicQuiz([question])[0],false);
});

test('written questions validate lengths and legacy answer keys keep automatic grading', () => {
  const base={options:[],correct:'',explanation:'',prompt:'Обоснуйте'};
  const [short,long,exact]=buildQuiz([{...base,kind:'text'},{...base,kind:'long'},{...base,kind:'text',accepted:['Да']}]);
  assert.ok(manualQuestion(short) && manualQuestion(long));
  assert.equal(manualQuestion(exact),false);
  assert.equal(publicQuiz([{...exact,kind:'text'}])[0].kind,'exact');
  const answers={[short.id]:'Да',[long.id]:'а'.repeat(8000),[exact.id]:' ДА '};
  assert.equal(gradeQuiz([short,long,exact],answers),1);
  assert.throws(()=>gradeQuiz([short,long,exact],{...answers,[short.id]:'а'.repeat(241)}),FieldError);
  assert.throws(()=>gradeQuiz([short,long,exact],{...answers,[long.id]:'а'.repeat(8001)}),FieldError);
});

test('markdown renders teaching elements and escapes active HTML and unsafe links', () => {
  const result = renderMarkdown('## Конспект\n\n[x](javascript:alert(1))\n\n<script>bad()</script>\n\n[Ссылка](https://example.test)');
  assert.match(result, /<h2>Конспект<\/h2>/);
  assert.doesNotMatch(result, /<script|href="javascript:/);
  assert.match(result, /href="https:\/\/example.test"/);
});

test('YouTube sources allow only approved hosts and canonical video IDs', () => {
  assert.equal(youtubeId('https://youtu.be/dQw4w9WgXcQ?t=4'),'dQw4w9WgXcQ');
  assert.equal(youtubeId('https://www.youtube.com/shorts/dQw4w9WgXcQ'),'dQw4w9WgXcQ');
  assert.throws(() => youtubeId('https://youtube.com.example.test/watch?v=dQw4w9WgXcQ'), FieldError);
});

test('existing meetings keep their instant and round-trip through the Moscow admin form', () => {
  const start = new Date('2026-11-30T18:00:00+02:00');
  const end = new Date('2026-11-30T19:30:00+02:00');
  assert.equal(meetingTime(start,end),'19:00 – 20:30 МСК');
  assert.match(displayDate(start), /19:00 МСК$/);
  assert.equal(dateInput(start),'2026-11-30T19:00');
  assert.equal(localDate(dateInput(start))?.toISOString(),start.toISOString());
  assert.equal(localDate('2026-07-15T10:00')?.toISOString(),'2026-07-15T07:00:00.000Z');
  assert.equal(localDate('2026-12-15T10:00')?.toISOString(),'2026-12-15T07:00:00.000Z');
});

test('Moscow inputs reject invalid, skipped and ambiguous times', () => {
  assert.equal(localDate(''),null);
  assert.equal(dateInput(null),'');
  assert.throws(() => localDate('2026-02-31T10:00'), FieldError);
  assert.throws(() => localDate('2011-03-27T02:30'), FieldError);
  assert.throws(() => localDate('2014-10-26T01:30'), FieldError);
});

test('a meeting crossing Moscow midnight includes the end date', () => {
  const start = new Date('2026-11-30T20:45:00Z');
  const end = new Date('2026-11-30T21:15:00Z');
  assert.equal(dayKey(start),'2026-11-30');
  assert.equal(dayKey(end),'2026-12-01');
  assert.equal(dateInput(end),'2026-12-01T00:15');
  assert.match(meetingTime(start,end),/^23:45 – .*1 декабря.*00:15 МСК$/);
  assert.equal(dayKey(new Date('2026-12-31T21:00:00Z')),'2027-01-01');
});

test('email normalization preserves plus aliases', () => {
  assert.equal(normalizeEmail(' Anna+PILOT@PRACTICO.TEST '),'anna+pilot@practico.test');
});

test('HTML notes retain author styles inside a restricted document and strip active content', () => {
  const notes = renderNotes(
    '<style>.card{padding:12px}</style><section class="card" onclick="alert(1)">Урок</section>'
     + '<script>bad()</script><base href="https://example.test"><iframe src="https://example.test"></iframe>'
     + '<a href="javascript:alert(1)">Плохая</a><a href="https://example.test">Хорошая</a>',
    'html',
  );
  assert.match(notes, /default-src 'none'; style-src 'unsafe-inline'; img-src data:/);
  assert.match(notes, /<style>\.card\{padding:12px\}<\/style>/);
  assert.match(notes, /<section class="card">Урок<\/section>/);
  assert.match(notes, /target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(notes, /<script|<base|<iframe|onclick=|href="javascript:/);
});

test('calendar uses Moscow dates and starts each month on the correct weekday', () => {
  assert.equal(dayKey(new Date('2026-11-27T21:30:00Z')),'2026-11-28');
  const november = calendarMonth('2026-11','2026-11-28');
  assert.equal(november.offset,6);
  assert.equal(november.days.length,30);
  assert.equal(november.previous,'2026-10');
  assert.equal(calendarMonth('2026-13','2026-02-10').month,'2026-02');
  assert.equal(calendarMonth('2028-02','2026-02-10').days.length,29);
});
