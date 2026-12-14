import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { getCourse, listCourses } from '../src/server/admin.ts';
import { origin } from '../src/server/config.ts';
import { db } from '../src/server/db.ts';
import { getLessonEditor, lessonForm, reviewLesson, writeLesson } from '../src/server/lesson-editor.ts';
import { z } from 'zod';
import { quizLimits } from '../src/lib/quiz-format.ts';
import { FieldError, isUuid } from '../src/server/validation.ts';

function record(value: unknown): Record<string,unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new FieldError('Ожидается объект JSON.');
  return value as Record<string,unknown>;
}

function string(value: unknown, field: string) {
  if (typeof value !== 'string') throw new FieldError(`Поле ${field} должно быть строкой.`,field);
  return value;
}

const drafts = z.array(z.object({
  prompt:z.string().min(1).max(quizLimits.prompt),
  kind:z.enum(['single','multiple','boolean','text']).optional(),
  options:z.array(z.string().max(quizLimits.answer)).max(quizLimits.choices).default([]),
  correct:z.string().default(''),
  correctChoices:z.array(z.string()).max(quizLimits.choices).optional(),
  accepted:z.array(z.string().max(quizLimits.answer)).max(quizLimits.choices).optional(),
  explanation:z.string().max(quizLimits.explanation).default(''),
  points:z.number().int().min(1).max(quizLimits.points).optional(),
})).max(quizLimits.questions);
function questions(value: unknown) {
  const result = drafts.safeParse(value);
  if (!result.success) throw new FieldError('Проверьте структуру и ограничения вопросов.','quiz');
  return result.data;
}

const [command,courseId,argument,lessonId] = process.argv.slice(2);
try {
  if (command === 'courses') {
    console.log(JSON.stringify((await listCourses()).filter(course => course.status !== 'archived'),null,2));
  } else {
    if (!isUuid(courseId)) throw new FieldError('Укажите ID курса из команды courses.');
    if (command === 'lessons') {
      const data = await getCourse(courseId);
      if (!data) throw new FieldError('Курс недоступен.');
      console.log(JSON.stringify(data.lessons,null,2));
    } else if (command === 'show') {
      if (!isUuid(argument)) throw new FieldError('Укажите ID урока из команды lessons.');
      const data = await getLessonEditor(courseId,argument);
      if (!data) throw new FieldError('Урок недоступен.');
      console.log(JSON.stringify(data,null,2));
    } else if (command === 'draft' && argument) {
      if (lessonId && !isUuid(lessonId)) throw new FieldError('Укажите ID существующего урока.');
      const data = await getLessonEditor(courseId,lessonId ?? null);
      if (!data) throw new FieldError('Курс или урок недоступен.');
      const source = record(JSON.parse(await readFile(argument,'utf8')));
      const token = lessonId ? string(source.editToken,'editToken') : '';
      const content = { ...data.content };
      if ('title' in source) content.title = string(source.title,'title');
      if ('video' in source) content.video = string(source.video,'video');
      if ('quiz' in source) content.quiz = questions(source.quiz);
      if ('notesFile' in source) {
        const notesFile = resolve(dirname(argument),string(source.notesFile,'notesFile'));
        const extension = extname(notesFile).toLowerCase();
        if (!['.md','.markdown','.html','.htm'].includes(extension)) throw new FieldError('Используйте файл Markdown или HTML.');
        content.notesFormat = ['.html','.htm'].includes(extension) ? 'html' : 'markdown';
        content.notes = await readFile(notesFile,'utf8');
      }
      reviewLesson(content);
      const {id} = await writeLesson(courseId,lessonId ?? null,lessonForm(content,token),false);
      const preview = new URL(`/admin/courses/${courseId}/lessons/${id}/preview`,origin);
      const materials = [
        ...(content.video ? ['Видео'] : []),
        ...(content.notes.trim() ? ['Конспект'] : []),
        ...(content.quiz.length ? ['Квиз'] : []),
      ];
      console.log(JSON.stringify({ id, title:content.title, status:'draft', materials, previewUrl:preview.href },null,2));
    } else {
      throw new FieldError('Команды: courses, lessons COURSE_ID, show COURSE_ID LESSON_ID, draft COURSE_ID FILE [LESSON_ID].');
    }
  }
} catch (error) {
  if (error instanceof FieldError || error instanceof SyntaxError) console.error(error.message);
  else throw error;
  process.exitCode = 1;
} finally {
  await db.end();
}
