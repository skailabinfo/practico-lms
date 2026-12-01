import { randomUUID } from 'node:crypto';
import { booleanChoices, questionKinds, quizLimits, type QuizDraft, type QuestionKind } from '../lib/quiz-format.ts';
import { FieldError, field } from './validation.ts';

export type { QuizDraft } from '../lib/quiz-format.ts';
export type QuizOption = { id: string; text: string };
export type PublicQuestion = { id: string; prompt: string; options: QuizOption[]; leftItems?: QuizOption[]; kind?: QuestionKind; points?: number };
export type QuizQuestion = PublicQuestion & {
  correctId?: string;
  correctIds?: string[];
  accepted?: string[];
  matches?: Record<string,string>;
  explanation: string;
};
export type ManualMarks = Record<string,{points:number;comment:string}>;
export function manualQuestion(question: Pick<QuizQuestion,'kind'|'accepted'>) {
  return question.kind==='long' || (question.kind==='text' && !question.accepted?.length);
}
export type QuizAnswers = Record<string, string | string[]>;

export function quizDraft(form: FormData): QuizDraft[] {
  return form.getAll('question').slice(0,quizLimits.questions+1).map((entry,index) => {
    const kind = field(form,'kind-'+index) as QuestionKind;
    const points = field(form,'points-'+index);
    const right = kind==='matching' ? form.getAll('right-'+index) : [];
    return {
      prompt:String(entry).slice(0,quizLimits.prompt+1),
      options:form.getAll('options-'+index).slice(0,quizLimits.choices+1).map(option => String(option).slice(0,quizLimits.answer+1)),
      correct:field(form,'correct-'+index).slice(0,8),
      explanation:field(form,'explanation-'+index).slice(0,quizLimits.explanation+1),
      ...(kind && kind !== 'single' && Object.hasOwn(questionKinds,kind) ? {kind} : {}),
      ...(kind === 'multiple' ? {correctChoices:form.getAll('correct-'+index).slice(0,quizLimits.choices+1).map(String)} : {}),
      ...(kind === 'matching' ? {pairs:form.getAll('left-'+index).slice(0,quizLimits.choices+1).map((left,i)=>({left:String(left),right:String(right[i] ?? '')}))} : {}),
      ...(kind === 'exact' || kind === 'text' && form.has('accepted-'+index) ? {accepted:field(form,'accepted-'+index).slice(0,(quizLimits.choices+1)*(quizLimits.answer+1))
        .split(/\r?\n/u).filter(line => line.trim()).slice(0,quizLimits.choices+1)} : {}),
      ...(points && points !== '1' ? {points:Number(points) || 0} : {}),
    };
  });
}

export function appendQuiz(form: FormData, drafts: QuizDraft[]) {
  drafts.forEach((draft,index) => {
    form.append('question',draft.prompt);
    form.set('kind-'+index,draft.kind ?? 'single');
    form.set('points-'+index,String(draft.points ?? 1));
    form.set('explanation-'+index,draft.explanation);
    for (const option of draft.options) form.append('options-'+index,option);
    for (const choice of draft.kind === 'multiple' ? draft.correctChoices ?? [] : [draft.correct]) form.append('correct-'+index,choice);
    for (const pair of draft.pairs ?? []) {
      form.append('left-'+index,pair.left);
      form.append('right-'+index,pair.right);
    }
    if (draft.accepted) form.set('accepted-'+index,draft.accepted.join('\n'));
  });
}

export function draftFromQuiz(quiz: QuizQuestion[]): QuizDraft[] {
  return quiz.map(question => ({
    prompt:question.prompt, options:question.options.map(option => option.text), explanation:question.explanation,
    correct:question.correctId ? String(question.options.findIndex(option => option.id === question.correctId)) : '',
    ...(question.kind ? {kind:question.kind} : {}),
    ...(question.points ? {points:question.points} : {}),
    ...(question.correctIds ? {correctChoices:question.options.flatMap((option,index) => question.correctIds!.includes(option.id) ? [String(index)] : [])} : {}),
    ...(question.accepted ? {accepted:question.accepted} : {}),
    ...(question.leftItems ? {pairs:question.leftItems.map(left=>({left:left.text,right:question.options.find(right=>right.id===question.matches?.[left.id])!.text}))} : {}),
  }));
}

function normalizedAnswer(answer: string) {
  return answer.normalize('NFKC').trim().replace(/\s+/gu,' ').toLocaleLowerCase('ru');
}

export function checkQuizSize(drafts: QuizDraft[]) {
  if (drafts.length > quizLimits.questions) throw new FieldError('Добавьте до '+quizLimits.questions+' вопросов.','quiz');
}

export function buildQuiz(drafts: QuizDraft[]): QuizQuestion[] {
  checkQuizSize(drafts);
  return drafts.flatMap<QuizQuestion>((draft,index) => {
    const kind = draft.kind==='text' && draft.accepted?.some(answer=>answer.trim()) ? 'exact' : draft.kind ?? 'single';
    const prompt = draft.prompt.trim();
    const explanation = draft.explanation.trim();
    const points = draft.points ?? 1;
    const accepted = (draft.accepted ?? []).map(answer => answer.trim()).filter(Boolean);
    const optionTexts = kind === 'boolean' ? booleanChoices : draft.options;
    const hasAnswers = kind === 'matching' ? draft.pairs?.some(pair=>pair.left.trim() || pair.right.trim()) : kind === 'exact' ? accepted.length : kind === 'multiple' ? draft.correctChoices?.length : draft.correct;
    if (!prompt && !explanation && !hasAnswers && (kind === 'text' || kind === 'boolean' || !optionTexts.some(text => text.trim()))) return [];

    const invalid = (message: string) => new FieldError('Вопрос '+(index+1)+'. '+message,'quiz');
    if (!prompt || prompt.length > quizLimits.prompt) throw invalid('Заполните формулировку до '+quizLimits.prompt+' символов.');
    if (explanation.length > quizLimits.explanation) throw invalid('Сократите пояснение до '+quizLimits.explanation+' символов.');
    if (!Number.isInteger(points) || points < 1 || points > quizLimits.points) throw invalid('Укажите от 1 до '+quizLimits.points+' баллов.');
    const base = {id:randomUUID(), prompt, explanation, ...(kind === 'single' ? {} : {kind}), ...(points === 1 ? {} : {points})};
    if (kind==='text' || kind==='long') return [{...base,options:[]}];
    if (kind==='matching') {
      const pairs=(draft.pairs ?? []).map(pair=>({left:pair.left.trim(),right:pair.right.trim()})).filter(pair=>pair.left || pair.right);
      if (pairs.length<2 || pairs.length>quizLimits.choices || pairs.some(pair=>!pair.left || !pair.right || pair.left.length>quizLimits.answer || pair.right.length>quizLimits.answer))
        throw invalid('Заполните обе части каждой пары. Допустимо от 2 до '+quizLimits.choices+' пар.');
      for (const side of ['left','right'] as const) {
        if (new Set(pairs.map(pair=>normalizedAnswer(pair[side]))).size!==pairs.length) throw invalid('У каждой пары должны быть разные значения в каждой колонке.');
      }
      const leftItems=pairs.map(pair=>({id:randomUUID(),text:pair.left}));
      const rightItems=pairs.map(pair=>({id:randomUUID(),text:pair.right}));
      const matches=Object.fromEntries(leftItems.map((left,i)=>[left.id,rightItems[i].id]));
      return [{...base,leftItems,options:rightItems.toSorted((a,b)=>a.id.localeCompare(b.id)),matches}];
    }
    if (kind === 'exact') {
      if (accepted.length < 1 || accepted.length > quizLimits.choices || accepted.some(answer => answer.length > quizLimits.answer)) {
        throw invalid('Добавьте от 1 до '+quizLimits.choices+' допустимых коротких ответов.');
      }
      return [{...base,options:[],accepted}];
    }

    const options = optionTexts.map((text,i) => ({id:randomUUID(),text:text.trim(),index:String(i)})).filter(option => option.text);
    if (options.length < 2 || options.length > quizLimits.choices || options.some(option => option.text.length > quizLimits.answer)) {
      throw invalid('Заполните от 2 до '+quizLimits.choices+' вариантов ответа.');
    }
    const publicOptions = options.map(({id,text}) => ({id,text}));
    if (kind === 'multiple') {
      const correct = new Set(draft.correctChoices);
      const correctIds = options.filter(option => correct.has(option.index)).map(option => option.id);
      if (correctIds.length < 2 || correctIds.length !== correct.size) throw invalid('Отметьте хотя бы два правильных варианта.');
      return [{...base,options:publicOptions,correctIds}];
    }
    const correct = options.find(option => option.index === draft.correct);
    if (!correct) throw invalid('Выберите правильный ответ.');
    return [{...base,options:publicOptions,correctId:correct.id}];
  });
}

export const publicQuiz = (quiz: QuizQuestion[]): PublicQuestion[] => quiz.map(({id,prompt,options,leftItems,kind,accepted,points}) =>
  ({id,prompt,options,...(leftItems ? {leftItems} : {}),...(kind ? {kind:kind==='text' && accepted?.length ? 'exact' as const : kind} : {}),...(points ? {points} : {})}),
);

export function readQuizAnswers(form: FormData): QuizAnswers {
  const answers = Object.create(null) as QuizAnswers;
  for (const [key,value] of form) {
    if (!key.startsWith('answer-')) continue;
    if (typeof value !== 'string') throw new FieldError('Проверьте формат ответа.','answers');
    const id = key.slice(7);
    const previous = answers[id];
    if (Array.isArray(previous) && previous.length >= quizLimits.choices) throw new FieldError('Выберите допустимое число вариантов.','answers');
    answers[id] = previous === undefined ? value : Array.isArray(previous) ? [...previous,value] : [previous,value];
  }
  return answers;
}

function correctAnswer(question: QuizQuestion, response: string | string[] | undefined) {
  if (manualQuestion(question)) return false;
  if (question.kind==='matching') return question.leftItems!.every((left,i)=>Array.isArray(response) && question.matches![left.id]===response[i]);
  if (question.kind === 'exact' || question.kind === 'text') {
    return typeof response === 'string' && question.accepted!.some(answer => normalizedAnswer(answer) === normalizedAnswer(response));
  }
  if (question.kind === 'multiple') {
    const choices = Array.isArray(response) ? response : [response];
    return choices.length === question.correctIds!.length && question.correctIds!.every(id => choices.includes(id));
  }
  return response === question.correctId;
}

function validAnswer(question: QuizQuestion, response: string | string[] | undefined) {
  if (question.kind==='matching') return Array.isArray(response) && response.length===question.leftItems!.length &&
    new Set(response).size===response.length && response.every(id=>question.options.some(option=>option.id===id));
  if (question.kind === 'long') return typeof response==='string' && response.length<=quizLimits.longAnswer && Boolean(response.trim());
  if (question.kind === 'text' || question.kind==='exact') return typeof response === 'string' && response.length <= quizLimits.answer && Boolean(response.trim());
  if (typeof response === 'string') return question.options.some(option => option.id === response);
  if (question.kind !== 'multiple' || !response?.length || response.length > question.options.length) return false;
  return new Set(response).size === response.length && response.every(id => question.options.some(option => option.id === id));
}

export function gradeQuiz(quiz: QuizQuestion[], answers: QuizAnswers) {
  if (!quiz.length || Object.keys(answers).length !== quiz.length || quiz.some(question => !validAnswer(question,answers[question.id]))) {
    const message=quiz.some(q=>q.kind==='matching' && !validAnswer(q,answers[q.id]))
      ? 'Выберите соответствие для каждого элемента. Каждый вариант можно использовать один раз.' : 'Ответьте на каждый вопрос.';
    throw new FieldError(message,'answers');
  }
  return quiz.reduce((score,question) => score + (correctAnswer(question,answers[question.id]) ? question.points ?? 1 : 0),0);
}

export const quizMaximum = (quiz: QuizQuestion[]) => quiz.reduce((total,question) => total+(question.points ?? 1),0);

export function quizReview(quiz: QuizQuestion[], answers: QuizAnswers, marks:ManualMarks={}) {
  return quiz.map(question => {
    const answer = answers[question.id];
    const selected = Array.isArray(answer) ? answer : [answer];
    const correctIds = question.correctIds ?? [question.correctId];
    const manual=manualQuestion(question);
    const mark=marks[question.id];
    const matched=(keys:(string|undefined)[]) => question.leftItems!.map((left,i)=>left.text+' → '+(question.options.find(right=>right.id===keys[i])?.text ?? '')).join('\n');
    return {
      prompt:question.prompt,manual,mark,maximum:question.points ?? 1,
      correct:manual ? mark?.points===(question.points ?? 1) : correctAnswer(question,answer),
      correctText:question.kind==='matching' ? matched(question.leftItems!.map(left=>question.matches![left.id])) : (question.accepted ?? question.options.filter(option => correctIds.includes(option.id)).map(option => option.text)).join(' / '),
      submitted:question.kind==='matching' ? matched(selected) : (manual || question.kind==='text' || question.kind==='exact') ? String(answer ?? '') : question.options.filter(option => selected.includes(option.id)).map(option => option.text).join(' / '),
      explanation:question.explanation,
    };
  });
}
