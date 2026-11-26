import { randomUUID } from 'node:crypto';
import { FieldError, field } from './validation.ts';

export type QuizOption = { id: string; text: string };
export type QuizQuestion = { id: string; prompt: string; options: QuizOption[]; correctId: string; explanation: string };
export type QuizDraft = { prompt: string; options: string[]; correct: string; explanation: string };
export type PublicQuestion = Pick<QuizQuestion, 'id' | 'prompt' | 'options'>;

export function quizDraft(form: FormData): QuizDraft[] {
  const entries = form.getAll('question').slice(0, 21);
  return entries.map((entry, index) => ({
    prompt: String(entry).slice(0, 600),
    options: form.getAll(`options-${index}`).slice(0, 5).map(option => String(option).slice(0, 320)),
    correct: field(form, `correct-${index}`),
    explanation: field(form, `explanation-${index}`).slice(0, 1500),
  }));
}

export function buildQuiz(drafts: QuizDraft[]): QuizQuestion[] {
  if (drafts.length > 20) throw new FieldError('Добавьте до 20 вопросов.', 'quiz');
  return drafts.flatMap(draft => {
    const prompt = draft.prompt.trim();
    const options = draft.options.map((text, index) => ({ id: randomUUID(), text: text.trim(), index }))
      .filter(option => option.text);
    const explanation = draft.explanation.trim();
    if (!prompt && options.length === 0 && !explanation && !draft.correct) return [];
    const correct = options.find(option => String(option.index) === draft.correct);
    if (!prompt || prompt.length > 500 || options.length < 2 || options.length > 4 ||
        options.some(option => option.text.length > 240) || !correct || explanation.length > 1200) {
      throw new FieldError('Заполните вопрос, от 2 до 4 вариантов и выберите правильный ответ.', 'quiz');
    }
    return [{
      id: randomUUID(), prompt,
      options: options.map(({ id, text }) => ({ id, text })),
      correctId: correct.id, explanation,
    }];
  });
}

export const publicQuiz = (quiz: QuizQuestion[]): PublicQuestion[] =>
  quiz.map(({ id, prompt, options }) => ({ id, prompt, options }));

export function gradeQuiz(quiz: QuizQuestion[], answers: Record<string, string>) {
  if (quiz.length === 0 || Object.keys(answers).length !== quiz.length ||
      quiz.some(question => !question.options.some(option => option.id === answers[question.id]))) {
    throw new FieldError('Ответьте на каждый вопрос, выбрав один из вариантов.', 'answers');
  }
  return quiz.filter(question => answers[question.id] === question.correctId).length;
}
