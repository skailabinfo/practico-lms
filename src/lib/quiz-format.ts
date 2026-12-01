export const quizLimits = { questions: 50, choices: 8, prompt: 500, answer: 240, longAnswer: 8000, explanation: 1200, points: 100 };
export const questionKinds = {
  single: 'Один ответ',
  multiple: 'Несколько ответов',
  boolean: 'Верно или неверно',
  text: 'Короткий ответ',
  long: 'Развернутый ответ',
  matching: 'Соответствие',
  exact: 'Ответ по образцу (автопроверка)',
} as const;
export type QuestionKind = keyof typeof questionKinds;
export const booleanChoices = ['Верно', 'Неверно'];

export type QuizDraft = {
  prompt: string;
  options: string[];
  correct: string;
  explanation: string;
  kind?: QuestionKind;
  correctChoices?: string[];
  accepted?: string[];
  pairs?: {left:string; right:string}[];
  points?: number;
};
