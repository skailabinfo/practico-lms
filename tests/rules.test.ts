import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildQuiz, gradeQuiz, publicQuiz } from '../src/server/quiz.ts';
import { renderNotes } from '../src/server/notes.ts';
import { renderMarkdown } from '../src/server/markdown.ts';
import { calendarMonth, dayKey } from '../src/server/calendar.ts';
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
  assert.throws(() => gradeQuiz(quiz,{ [quiz[0].id]:quiz[0].correctId }), FieldError);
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

test('dates use the group zone and reject invalid or ambiguous clock times', () => {
  assert.equal(localDate('2026-12-15T10:00','Asia/Jerusalem')?.toISOString(),'2026-12-15T08:00:00.000Z');
  assert.equal(localDate('2026-12-15T10:00','Europe/Moscow')?.toISOString(),'2026-12-15T07:00:00.000Z');
  assert.throws(() => localDate('2026-02-31T10:00','UTC'), FieldError);
  assert.throws(() => localDate('2026-11-01T01:30','America/New_York'), FieldError);
  assert.throws(() => localDate('2026-03-08T02:30','America/New_York'), FieldError);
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

test('calendar uses group-local dates and starts each month on the correct weekday', () => {
  assert.equal(dayKey(new Date('2026-11-27T22:30:00Z'),'Asia/Jerusalem'),'2026-11-28');
  const november = calendarMonth('2026-11','2026-11-28');
  assert.equal(november.offset,6);
  assert.equal(november.days.length,30);
  assert.equal(november.previous,'2026-10');
  assert.equal(calendarMonth('2026-13','2026-02-10').month,'2026-02');
  assert.equal(calendarMonth('2028-02','2026-02-10').days.length,29);
});
