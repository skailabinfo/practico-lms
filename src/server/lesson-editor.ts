import type { LessonResources } from '../lib/program-files.ts';
import type { PoolClient } from 'pg';
import { checkCourseManager, type CourseActor } from './course-settings.ts';
import type { Course } from './admin.ts';
import { db, transaction } from './db.ts';
import { readNotes, readNotesFormat, type NotesFormat } from './notes.ts';
import { appendQuiz, buildQuiz, checkQuizSize, draftFromQuiz, quizDraft, type QuizDraft, type QuizQuestion } from './quiz.ts';
import { FieldError, field, readText, youtubeId } from './validation.ts';

export type LessonDraft = { title: string; video: string; notes: string; notesFormat: NotesFormat; quiz: QuizDraft[] };
const blank: LessonDraft = { title:'', video:'', notes:'', notesFormat:'markdown', quiz:[] };

export function readEditorForm(form: FormData): LessonDraft {
  return { title:field(form,'title'), video:field(form,'video'), notes:field(form,'notes'), notesFormat:field(form,'notes_format') === 'html' ? 'html' : 'markdown', quiz:quizDraft(form) };
}

type EditorRow = {
  resources:LessonResources; program_order:string[];
  id: string; position:number; notes_enabled:boolean; quizzes_enabled:boolean; published_revision_id: string | null; version: number | null; edit_token: string | null;
  draft_title: string | null; video_url: string | null; draft_notes: string | null; draft_notes_format: NotesFormat | null; draft_quiz: QuizDraft[] | null;
  published_title: string | null; video_id: string | null; published_notes: string | null; published_notes_format: NotesFormat | null; published_quiz: QuizQuestion[] | null;
};

export async function getLessonEditor(courseId: string, lessonId: string | null) {
  const { rows: [course] } = await db.query<Pick<Course,'title' | 'status' | 'notes_enabled' | 'quizzes_enabled' | 'homework_enabled'>>(
    "SELECT title,status,notes_enabled,quizzes_enabled,homework_enabled FROM courses WHERE id=$1 AND status<>'archived'", [courseId],
  );
  if (!course) return null;
  if (!lessonId) return { course, resources:{} as LessonResources, programOrder:[], position:null, notesEnabled:true, quizzesEnabled:true, version:null, hasDraft:false, editToken:'', content:blank };

  const { rows: [row] } = await db.query<EditorRow>(
    `SELECT COALESCE(d.resources,r.resources,'{}') AS resources,l.id,l.position,l.program_order,l.notes_enabled,l.quizzes_enabled,l.published_revision_id,r.version,r.title AS published_title,
            r.video_id,r.notes AS published_notes,r.notes_format AS published_notes_format,r.quiz AS published_quiz,
            d.edit_token,d.title AS draft_title,d.video_url,d.notes AS draft_notes,d.notes_format AS draft_notes_format,d.quiz AS draft_quiz
     FROM lessons l LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id
     LEFT JOIN lesson_drafts d ON d.lesson_id=l.id WHERE l.id=$1 AND l.course_id=$2`, [lessonId,courseId],
  );
  if (!row) return null;
  const content = row.edit_token ? {
    title:row.draft_title ?? '', video:row.video_url ?? '', notes:row.draft_notes ?? '', notesFormat:row.draft_notes_format ?? 'markdown', quiz:row.draft_quiz ?? [],
  } : {
    title:row.published_title ?? '',
    video:row.video_id ? `https://www.youtube.com/watch?v=${row.video_id}` : '',
    notes:row.published_notes ?? '', notesFormat:row.published_notes_format ?? 'markdown',
    quiz:draftFromQuiz(row.published_quiz ?? []),
  };
  return { course, resources:row.resources, programOrder:row.program_order, position:row.position, notesEnabled:row.notes_enabled, quizzesEnabled:row.quizzes_enabled, version:row.version, hasDraft:Boolean(row.edit_token), editToken:row.edit_token ?? row.published_revision_id ?? '', content };
}

export function lessonForm(content: LessonDraft, editToken: string) {
  const form = new FormData();
  form.set('title',content.title);
  form.set('video',content.video);
  form.set('notes_format',content.notesFormat);
  form.set('notes',content.notes);
  form.set('edit_token',editToken);
  appendQuiz(form,content.quiz);
  return form;
}

export type LessonField = 'title' | 'video' | 'notes' | 'quiz';

export function validateLessonField(kind:LessonField, content:LessonDraft) {
  if (kind==='title' && !content.title.trim()) throw new FieldError('Введите название урока.','title');
  if (kind==='notes' && !content.notes.trim()) throw new FieldError('Добавьте текст конспекта.','notes');
  if (kind==='quiz' && !hasLessonQuiz(content.quiz)) throw new FieldError('Добавьте хотя бы один вопрос теста.','quiz');
  if (kind==='video' && !youtubeId(content.video.trim())) throw new FieldError('Вставьте ссылку на видео YouTube.','video');
}

export function hasLessonQuiz(questions:QuizDraft[]) {
  return questions.some(q=>Boolean(q.prompt || q.explanation || q.correct || q.correctChoices?.length ||
    q.pairs?.some(pair=>pair.left || pair.right) || q.accepted?.some(Boolean) || q.options.some(Boolean)));
}

function validateLesson(form: FormData, publish: boolean) {
  const draft = readEditorForm(form);
  const title = readText(form,'title','Название урока',160,publish);
  const video = readText(form,'video','Ссылка на YouTube',600,false);
  const format = readNotesFormat(field(form,'notes_format'));
  const notes = readNotes(draft.notes,format);
  checkQuizSize(draft.quiz);
  const quiz = publish ? buildQuiz(draft.quiz) : [];
  const videoId = publish ? youtubeId(video) : null;
  return { title, video, notes, format, quiz, videoId, draft };
}

export function reviewLesson(content: LessonDraft) {
  return validateLesson(lessonForm(content,''),true);
}

type ResourceEdit = (client:PoolClient,current:LessonResources)=>Promise<LessonResources>;

export async function writeLesson(courseId: string, lessonId: string | null, form: FormData, publish: boolean, actor?:CourseActor, editResources?:ResourceEdit) {
  const { title, video, notes, format, quiz, videoId, draft } = validateLesson(form,publish);
  return transaction(async connection => {
    const course = await connection.query("SELECT id FROM courses WHERE id=$1 AND status<>'archived' FOR UPDATE", [courseId]);
    if (!course.rowCount) throw new FieldError('Курс недоступен.');
    await checkCourseManager(actor,courseId,connection);
    let id = lessonId;
    let resources:LessonResources = {};
    if (id) {
      const { rows: [lesson] } = await connection.query<{ edit_token: string | null; resources:LessonResources }>(
        `SELECT COALESCE(d.edit_token,l.published_revision_id) AS edit_token, COALESCE(d.resources,r.resources,'{}') AS resources FROM lessons l
         LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id LEFT JOIN lesson_drafts d ON d.lesson_id=l.id WHERE l.id=$1 AND l.course_id=$2 FOR UPDATE OF l`, [id,courseId],
      );
      if (!lesson) throw new FieldError('Урок недоступен.');
      resources=lesson.resources;
      if (field(form,'edit_token') !== (lesson.edit_token ?? '')) {
        throw new FieldError('Урок изменился в другой вкладке. Откройте сохраненную версию, прежде чем продолжить.', 'edit_token');
      }
    } else {
      const { rows: [created] } = await connection.query<{ id: string }>(
        `INSERT INTO lessons (course_id,position)
         SELECT $1,COALESCE(max(position),0)+1 FROM lessons WHERE course_id=$1 RETURNING id`, [courseId],
      );
      id = created.id;
    }

    if (editResources) {
      const next=await editResources(connection,resources);
      if (next===resources) return {id:id!,editToken:field(form,'edit_token')};
      resources=next;
    }
    if (resources.titles) {
      if (!video) delete resources.titles.video;
      if (!notes.trim()) delete resources.titles.notes;
      if (!hasLessonQuiz(draft.quiz)) delete resources.titles.quiz;
    }
    if (!publish) {
      const { rows: [saved] } = await connection.query<{ id: string; editToken: string }>(
        `INSERT INTO lesson_drafts (lesson_id,title,video_url,notes,notes_format,quiz,resources) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (lesson_id) DO UPDATE SET title=EXCLUDED.title,video_url=EXCLUDED.video_url,notes=EXCLUDED.notes,
            notes_format=EXCLUDED.notes_format,resources=EXCLUDED.resources,
            quiz=EXCLUDED.quiz,edit_token=gen_random_uuid(),updated_at=now()
         RETURNING lesson_id AS id, edit_token AS "editToken"`,
        [id,title,video,notes,format,JSON.stringify(draft.quiz),JSON.stringify(resources)],
      );
      return saved;
    }

    return publishLessonRevision(connection,id!,{title,videoId,notes,format,quiz},resources);
  });
}

async function publishLessonRevision(connection:PoolClient,id:string,{title,videoId,notes,format,quiz}:Pick<ReturnType<typeof validateLesson>,'title'|'videoId'|'notes'|'format'|'quiz'>,resources:LessonResources) {
  const { rows: [revision] } = await connection.query<{ id: string }>(
    `INSERT INTO lesson_revisions (lesson_id,version,title,video_id,notes,notes_format,quiz,resources)
     SELECT $1,COALESCE(max(version),0)+1,$2,$3,$4,$5,$6,$7 FROM lesson_revisions WHERE lesson_id=$1 RETURNING id`,
    [id,title,videoId,notes,format,JSON.stringify(quiz),JSON.stringify(resources)],
  );
  await connection.query('UPDATE lessons SET published_revision_id=$2 WHERE id=$1', [id,revision.id]);
  await connection.query('DELETE FROM lesson_drafts WHERE lesson_id=$1', [id]);
  return {id,editToken:revision.id};
}

export function draftSnapshot(lessons:{draft_token:string|null}[]) {
  return lessons.flatMap(lesson=>lesson.draft_token ? [lesson.draft_token] : []).sort().join(',');
}

export async function publishCourseProgram(courseId:string,actor:CourseActor,snapshot:string) {
  if (actor.role!=='teacher' && actor.role!=='admin') throw new FieldError('Нет права на публикацию.');
  await transaction(async client=>{
    const course=await client.query("SELECT id FROM courses WHERE id=$1 AND status<>'archived' FOR UPDATE",[courseId]);
    if (!course.rowCount) throw new FieldError('Курс недоступен.');
    await checkCourseManager(actor,courseId,client);
    const {rows}=await client.query<{id:string;position:number;draft_token:string;resources:LessonResources;title:string;video:string;notes:string;notesFormat:NotesFormat;quiz:QuizDraft[]}>(
      `SELECT l.id,l.position,d.edit_token AS draft_token,d.resources,d.title,d.video_url AS video,d.notes,d.notes_format AS "notesFormat",d.quiz
       FROM lessons l JOIN lesson_drafts d ON d.lesson_id=l.id WHERE l.course_id=$1 ORDER BY l.position FOR UPDATE OF l,d`,[courseId]);
    if (snapshot!==draftSnapshot(rows)) throw new FieldError('Программа изменилась. Проверьте обновленный список уроков перед публикацией.','edit_token');
    for (const row of rows) {
      try { await publishLessonRevision(client,row.id,reviewLesson(row),row.resources); }
      catch (error) {
        if (error instanceof FieldError) throw new FieldError('Урок '+row.position+' «'+(row.title || 'Без названия')+'». '+error.message,'lesson-'+row.id);
        throw error;
      }
    }
    const result=await client.query("UPDATE courses SET status='published' WHERE id=$1 AND EXISTS (SELECT FROM lessons WHERE course_id=$1 AND published_revision_id IS NOT NULL)",[courseId]);
    if (!result.rowCount) throw new FieldError('Опубликуйте хотя бы один урок перед публикацией курса.');
  });
}
