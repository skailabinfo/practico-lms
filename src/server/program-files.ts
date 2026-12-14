import type { PoolClient } from 'pg';
import { maxMaterialBytes, type LessonResources, type MaterialFile } from '../lib/program-files.ts';
import { managesCourse, type CourseActor } from './course-settings.ts';
import { db, transaction } from './db.ts';
import { getLessonEditor, hasLessonQuiz, lessonForm, writeLesson } from './lesson-editor.ts';
import type { LessonView } from './lesson-views.ts';
import { FieldError, field, isUuid, readText } from './validation.ts';

export async function editLessonResources(courseId:string,lessonId:string,actor:CourseActor,form:FormData,
  change:(client:PoolClient,resources:LessonResources)=>Promise<LessonResources>,kind?:LessonView) {
  const lesson=await getLessonEditor(courseId,lessonId);
  if (!lesson) throw new FieldError('Урок недоступен.');
  if (kind && !(kind==='quiz' ? hasLessonQuiz(lesson.content.quiz) : lesson.content[kind].trim())) {
    throw new FieldError('Материал уже удален. Проверьте программу урока.','edit_token');
  }
  return writeLesson(courseId,lessonId,lessonForm(lesson.content,field(form,'edit_token')),false,actor,change);
}

export async function lockProgramManagement(client:PoolClient,courseId:string,actor:CourseActor) {
  const course=await client.query("SELECT id FROM courses WHERE id=$1 AND status<>'archived' FOR UPDATE",[courseId]);
  if (!course.rowCount || !await managesCourse(actor,courseId,client)) throw new FieldError('Нет доступа к изменению программы.');
}

export async function addProgramFile(courseId:string,lessonId:string|null,actor:CourseActor,form:FormData) {
  const id=field(form,'request_id');
  const file=form.get('file');
  if (!isUuid(id)) throw new FieldError('Откройте форму добавления еще раз.');
  if (!file || typeof file==='string' || !file.name || !file.size) throw new FieldError('Выберите непустой файл.','file');
  if (file.size>maxMaterialBytes) throw new FieldError('Выберите файл до 10 МБ.','file');
  if (file.name.length>255 || /[\p{Cc}/\\]/u.test(file.name)) throw new FieldError('Проверьте имя файла.','file');
  const title=readText(form,'title','Название материала',160,false) || file.name.slice(0,160).replace(/[\uD800-\uDBFF]$/u,'');
  const contents=Buffer.from(await file.arrayBuffer());
  const metadata:MaterialFile={id,title,name:file.name,size:file.size};
  async function insert(client:PoolClient) {
    const values=[id,courseId,lessonId,metadata.name,title,contents];
    const saved=await client.query(`INSERT INTO program_files(id,course_id,lesson_id,name,title,contents)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`,values);
    if (!saved.rowCount) {
      const retry=await client.query(`SELECT id FROM program_files WHERE id=$1 AND course_id=$2
        AND lesson_id IS NOT DISTINCT FROM $3::uuid AND name=$4 AND title=$5 AND contents=$6`,values);
      if (!retry.rowCount) throw new FieldError('Эта форма уже использована. Откройте новую форму.');
    }
  }
  if (lessonId) {
    await editLessonResources(courseId,lessonId,actor,form,async(client,resources)=>{
      await insert(client);
      const files=resources.files ?? [];
      return files.some(f=>f.id===id) ? resources : {...resources,files:[...files,metadata]};
    });
  } else {
    await transaction(async client=>{
      await lockProgramManagement(client,courseId,actor);
      await insert(client);
    });
  }
  return id;
}

export async function changeProgramFile(courseId:string,lessonId:string|null,id:string,actor:CourseActor,form:FormData,title:string|null) {
  if (lessonId) {
    await editLessonResources(courseId,lessonId,actor,form,async(client,resources)=>{
      const files=resources.files ?? [];
      const file=files.find(f=>f.id===id);
      if (!file) throw new FieldError('Файл изменился. Проверьте материалы урока.','edit_token');
      if (file.title===title) return resources;
      if (title===null) {
        await client.query(`DELETE FROM program_files f WHERE f.id=$1 AND f.lesson_id=$2 AND NOT EXISTS
          (SELECT 1 FROM lesson_revisions r WHERE r.lesson_id=f.lesson_id AND (r.resources->'files') @> jsonb_build_array(jsonb_build_object('id',f.id)))`,[id,lessonId]);
      }
      return {...resources,files:title===null ? files.filter(f=>f.id!==id) : files.map(f=>f.id===id ? {...f,title} : f)};
    });
    return;
  }
  await transaction(async client=>{
    await lockProgramManagement(client,courseId,actor);
    const condition=' WHERE id=$1 AND course_id=$2 AND lesson_id IS NULL AND title=$3';
    const values=[id,courseId,field(form,'edit_token')];
    const result=title===null ? await client.query('DELETE FROM program_files'+condition,values) :
      await client.query('UPDATE program_files SET title=$4'+condition,[...values,title]);
    if (!result.rowCount) throw new FieldError('Файл изменился. Проверьте актуальное название.','edit_token');
  });
}

export async function courseFiles(courseId:string,client:Pick<PoolClient,'query'>=db) {
  return (await client.query<MaterialFile>('SELECT id,title,name,octet_length(contents) AS size FROM program_files WHERE course_id=$1 AND lesson_id IS NULL ORDER BY lower(title),id',[courseId])).rows;
}

export function fileDownload(file:{name:string;contents:Buffer}) {
  const name=encodeURIComponent(file.name).replace(/['()*]/g,char=>'%'+char.charCodeAt(0).toString(16));
  return new Response(new Uint8Array(file.contents),{headers:{
    'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename=\"material\"; filename*=UTF-8''"+name,
    'Content-Security-Policy':"sandbox; default-src 'none'",
  }});
}
