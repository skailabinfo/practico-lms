import { quizLimits } from '../lib/quiz-format.ts';
import type { ManualMarks, QuizAnswers, QuizQuestion } from './quiz.ts';
import { FieldError } from './validation.ts';

type Answer = QuizAnswers[string] | undefined;

export function normalizedAnswer(answer: string) {
  return answer.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru');
}

export function manualQuestion(question: Pick<QuizQuestion, 'kind' | 'accepted'>) {
  // Older revisions stored automatically graded short answers as "text" with an answer key.
  return question.kind === 'long' || (question.kind === 'text' && !question.accepted?.length);
}

function writtenQuestion(question: QuizQuestion) {
  return question.kind === 'long' || question.kind === 'text' || question.kind === 'exact';
}

function distinctOptions(question: QuizQuestion, choices: string[]) {
  return new Set(choices).size === choices.length
    && choices.every(id => question.options.some(option => option.id === id));
}

function validAnswer(question: QuizQuestion, response: Answer) {
  if (question.kind === 'matching') {
    return Array.isArray(response)
      && response.length === question.leftItems!.length
      && distinctOptions(question, response);
  }
  if (writtenQuestion(question)) {
    const limit = question.kind === 'long' ? quizLimits.longAnswer : quizLimits.answer;
    return typeof response === 'string' && response.length <= limit && Boolean(response.trim());
  }
  if (typeof response === 'string') {
    return question.options.some(option => option.id === response);
  }
  return question.kind === 'multiple' && Array.isArray(response)
    && response.length > 0 && response.length <= question.options.length
    && distinctOptions(question, response);
}

function validateSubmission(quiz: QuizQuestion[], answers: QuizAnswers) {
  let incomplete = !quiz.length || Object.keys(answers).length !== quiz.length;
  for (const question of quiz) {
    if (validAnswer(question, answers[question.id])) continue;
    // A missing or repeated match has its own message, even if other answers are missing.
    if (question.kind === 'matching') {
      throw new FieldError('Выберите соответствие для каждого элемента. Каждый вариант можно использовать один раз.', 'answers');
    }
    incomplete = true;
  }
  if (incomplete) throw new FieldError('Ответьте на каждый вопрос.', 'answers');
}

function correctAnswer(question: QuizQuestion, response: Answer) {
  if (manualQuestion(question)) return false;
  if (question.kind === 'matching') {
    return question.leftItems!.every((left, index) =>
      Array.isArray(response) && question.matches![left.id] === response[index]);
  }
  if (question.kind === 'exact' || question.kind === 'text') {
    if (typeof response !== 'string') return false;
    const submitted = normalizedAnswer(response);
    return question.accepted!.some(answer => normalizedAnswer(answer) === submitted);
  }
  if (question.kind === 'multiple') {
    const choices = Array.isArray(response) ? response : [response];
    const expected = question.correctIds!;
    return choices.length === expected.length && expected.every(id => choices.includes(id));
  }
  return response === question.correctId;
}

export function quizMaximum(quiz: QuizQuestion[]) {
  return quiz.reduce((total, question) => total + (question.points ?? 1), 0);
}

export function gradeQuiz(quiz: QuizQuestion[], answers: QuizAnswers) {
  validateSubmission(quiz, answers);
  const correct = quiz.filter(question => correctAnswer(question, answers[question.id]));
  return quizMaximum(correct);
}

function optionTexts(question: QuizQuestion, ids: (string | undefined)[]) {
  return question.options.filter(option => ids.includes(option.id)).map(option => option.text);
}

function reviewTexts(question: QuizQuestion, answer: Answer) {
  const selected = Array.isArray(answer) ? answer : [answer];
  if (question.kind === 'matching') {
    const leftItems = question.leftItems!;
    const expected = leftItems.map(left => question.matches![left.id]);
    const pairs = (ids: (string | undefined)[]) => leftItems.map((left, index) => {
      const right = question.options.find(option => option.id === ids[index]);
      return left.text + ' → ' + (right?.text ?? '');
    }).join('\n');
    return { correctText: pairs(expected), submitted: pairs(selected) };
  }

  const correctIds = question.correctIds ?? [question.correctId];
  const expected = question.accepted ?? optionTexts(question, correctIds);
  return {
    correctText: expected.join(' / '),
    submitted: writtenQuestion(question) ? String(answer ?? '') : optionTexts(question, selected).join(' / '),
  };
}

export function quizReview(quiz: QuizQuestion[], answers: QuizAnswers, marks: ManualMarks = {}) {
  return quiz.map(question => {
    const answer = answers[question.id];
    const manual = manualQuestion(question);
    const mark = marks[question.id];
    const maximum = question.points ?? 1;
    return {
      prompt: question.prompt,
      manual,
      mark,
      maximum,
      correct: manual ? mark?.points === maximum : correctAnswer(question, answer),
      ...reviewTexts(question, answer),
      explanation: question.explanation,
    };
  });
}
