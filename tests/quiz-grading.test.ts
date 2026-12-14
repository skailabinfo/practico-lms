import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gradeQuiz, quizMaximum, quizReview, type QuizQuestion } from '../src/server/quiz.ts';
import { FieldError } from '../src/server/validation.ts';

const matching: QuizQuestion = {
  id: 'units',
  kind: 'matching',
  prompt: 'Сопоставьте единицы',
  explanation: '',
  leftItems: [{ id: 'length', text: 'Длина' }, { id: 'time', text: 'Время' }],
  options: [{ id: 's', text: 'Секунда' }, { id: 'm', text: 'Метр' }],
  matches: { length: 'm', time: 's' },
  points: 2,
};

test('matching review follows left-hand prompts, even when the choices are shuffled', () => {
  const answers = { units: ['s', 'm'] };
  const [review] = quizReview([matching], answers);
  assert.equal(gradeQuiz([matching], answers), 0);
  assert.equal(review.correct, false);
  assert.equal(review.correctText, 'Длина → Метр\nВремя → Секунда');
  assert.equal(review.submitted, 'Длина → Секунда\nВремя → Метр');
});

test('a malformed match takes precedence over another missing answer', () => {
  const written: QuizQuestion = {
    id: 'reason', kind: 'long', prompt: 'Объясните', options: [], explanation: '',
  };
  assert.throws(() => gradeQuiz([written, matching], { units: ['s', 's'] }), {
    field: 'answers',
    message: 'Выберите соответствие для каждого элемента. Каждый вариант можно использовать один раз.',
  });
  assert.throws(() => gradeQuiz([written, matching], { units: ['m', 's'] }), {
    field: 'answers', message: 'Ответьте на каждый вопрос.',
  });
  assert.throws(() => gradeQuiz([matching], { units: ['m', 's'], extra: 's' }), FieldError);
});

test('manual marks are shown separately from automatic scores and only full credit is correct', () => {
  const written: QuizQuestion = {
    id: 'text', kind: 'text', prompt: 'Почему?', options: [], points: 3, explanation: 'Разбор',
  };
  const quiz = [written, matching];
  const answers = { text: '  Мой ответ  ', units: ['m', 's'] };
  assert.equal(gradeQuiz(quiz, answers), 2);
  assert.equal(quizMaximum(quiz), 5);
  assert.equal(quizReview(quiz, answers)[0].correct, false);
  const mark = { points: 2, comment: 'Нужен пример' };
  assert.deepEqual(quizReview(quiz, answers, { text: mark })[0], {
    prompt: 'Почему?', manual: true, mark, maximum: 3, correct: false,
    correctText: '', submitted: '  Мой ответ  ', explanation: 'Разбор',
  });
  assert.equal(quizReview(quiz, answers, { text: { ...mark, points: 3 } })[0].correct, true);
});

test('legacy text questions compare normalized answers but keep the original text in the review', () => {
  const question: QuizQuestion = {
    id: 'city', kind: 'text', prompt: 'Город', options: [], explanation: '',
    accepted: ['Нижний Новгород', 'Н. Новгород'],
  };
  const answers = { city: '  НИЖНИЙ  новгород ' };
  const [review] = quizReview([question], answers);
  assert.equal(gradeQuiz([question], answers), 1);
  assert.equal(review.manual, false);
  assert.equal(review.correct, true);
  assert.equal(review.correctText, 'Нижний Новгород / Н. Новгород');
  assert.equal(review.submitted, answers.city);
});

test('multiple choices are displayed in option order regardless of submission order', () => {
  const question: QuizQuestion = {
    id: 'primes', kind: 'multiple', prompt: 'Простые числа', explanation: '',
    options: [{ id: 'a', text: '2' }, { id: 'b', text: '4' }, { id: 'c', text: '5' }],
    correctIds: ['c', 'a'],
  };
  const [review] = quizReview([question], { primes: ['c', 'b'] });
  assert.equal(review.correctText, '2 / 5');
  assert.equal(review.submitted, '4 / 5');
  assert.equal(review.correct, false);
  assert.equal(gradeQuiz([question], { primes: ['c', 'a'] }), 1);
});
