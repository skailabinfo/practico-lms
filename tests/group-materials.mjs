import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { passwordHash, setCredential } from '../src/server/auth.ts';
import { db, transaction } from '../src/server/db.ts';
import { getGroupMaterials, saveGroupMaterials } from '../src/server/group-materials.ts';
import { lessonForm, writeLesson } from '../src/server/lesson-editor.ts';
import { program } from '../src/server/student.ts';
import { participantLearning } from '../src/server/participants.ts';

const origin=process.env.APP_ORIGIN;
for (const url of [origin,process.env.DATABASE_URL]) assert.ok(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const [course,otherCourse,groupA,groupB,assignmentA,assignmentB,studentA,studentB]=Array.from({length:8},()=>randomUUID());
const password=randomUUID();
const email=id=>id+'@practico.test';
const settings='/admin/courses/'+course+'/settings';
const groupPath=id=>settings+'/materials/'+id;
const studentLesson=(assignment,lesson)=>'/courses/'+assignment+'/lessons/'+lesson;
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
const page=()=>browser.newPage({baseURL:origin,viewport:{width:1280,height:900}});
const [admin,anna,boris]=await Promise.all([page(),page(),page()]);
for (const target of [admin,anna,boris]) target.setDefaultTimeout(9000);
async function login(target,address,pass) {
  await target.goto('/login');
  await target.getByLabel('Email',{exact:true}).fill(address);
  await target.getByLabel('Пароль',{exact:true}).fill(pass);
  await Promise.all([target.waitForURL(url=>url.pathname!=='/login'),target.getByRole('button',{name:'Войти',exact:true}).click()]);
}
const post=(target,path,form)=>target.request.post(path,{headers:{origin},form,maxRedirects:0});
const publish=(courseId,title)=>writeLesson(courseId,null,lessonForm({title,video:'',notesFormat:'markdown',notes:'Конспект: '+title,
  quiz:[{prompt:'Выберите вариант',options:['Первый','Второй'],correct:'0',explanation:'Объяснение'}]},''),true);
const lessonRule=id=>admin.locator('fieldset[data-lesson-id="'+id+'"]');
async function save() {
  await admin.getByRole('button',{name:'Сохранить материалы группы',exact:true}).click();
  await admin.getByText('Доступ к материалам сохранен.',{exact:true}).waitFor();
}
async function checkViews(target,assignment,lesson,notes,quiz) {
  for (const [view,expected] of [['notes',notes],['quiz',quiz]]) {
    assert.equal((await target.request.get(studentLesson(assignment,lesson)+'?view='+view)).status(),expected?200:404,view+' '+lesson);
  }
}
async function screenshot(name) {
  if (!process.env.DEMO_DIR) return;
  await mkdir(process.env.DEMO_DIR,{recursive:true});
  await admin.screenshot({path:join(process.env.DEMO_DIR,name+'.png'),animations:'disabled',fullPage:true});
}

try {
  const hash=await passwordHash(password);
  await transaction(async client=>{
    for (const [id,name] of [[studentA,'Анна'],[studentB,'Борис']]) {
      await client.query('INSERT INTO "user" (id,name,email,role,"emailVerified",activated_at) VALUES ($1,$2,$3,\'student\',true,now())',[id,name,email(id)]);
      await setCredential(client,id,hash);
    }
    await client.query("INSERT INTO groups(id,name,timezone) VALUES ($1,'Утренний поток','Europe/Moscow'),($2,'Вечерний поток','Europe/Moscow')",[groupA,groupB]);
    await client.query("INSERT INTO courses(id,title,status) VALUES ($1,'Практикум','published'),($2,'Другой курс','published')",[course,otherCourse]);
    await client.query("INSERT INTO course_assignments(id,group_id,course_id,status) VALUES ($1,$2,$3,'active'),($4,$5,$3,'active')",[assignmentA,groupA,course,assignmentB,groupB]);
    await client.query('INSERT INTO group_memberships(group_id,user_id) VALUES ($1,$2),($3,$4)',[groupA,studentA,groupB,studentB]);
  });
  const first=(await publish(course,'Подготовка')).id;
  const second=(await publish(course,'Практика')).id;
  const otherLesson=(await publish(otherCourse,'Другой урок')).id;
  await login(admin,process.env.ADMIN_EMAIL,process.env.ADMIN_PASSWORD);
  await Promise.all([login(anna,email(studentA),password),login(boris,email(studentB),password)]);
  const {rows:[actor]}=await db.query('SELECT id,role FROM "user" WHERE email=$1',[process.env.ADMIN_EMAIL]);
  await checkViews(anna,assignmentA,first,true,true);
  await checkViews(boris,assignmentB,first,true,true);
  await anna.goto(studentLesson(assignmentA,first)+'?view=quiz');
  await anna.getByRole('radio',{name:'Первый',exact:true}).check();
  await anna.getByRole('button',{name:'Сдать квиз'}).click();
  await anna.getByRole('heading',{name:'Результат квиза'}).waitFor();
  const resultUrl=anna.url();
  const {rows:[revision]}=await db.query('SELECT published_revision_id AS id FROM lessons WHERE id=$1',[first]);

  await admin.goto(settings);
  await admin.getByRole('link',{name:'Утренний поток',exact:true}).click();
  assert.equal(new URL(admin.url()).pathname,groupPath(assignmentA));
  await admin.getByRole('checkbox',{name:'Квизы',exact:true}).uncheck();
  assert.match(await lessonRule(first).getByLabel('Квиз',{exact:true}).locator('option:checked').innerText(),/скрыт/u);
  await lessonRule(second).getByLabel('Конспект',{exact:true}).selectOption('off');
  await lessonRule(second).getByLabel('Квиз',{exact:true}).selectOption('on');
  await save();
  const firstPolicy=await getGroupMaterials(actor,course,assignmentA);
  assert.equal(firstPolicy.revision,1);
  assert.deepEqual(firstPolicy.lessons.map(l=>[l.effectiveNotes,l.effectiveQuiz]),[[true,false],[false,true]]);
  await checkViews(anna,assignmentA,first,true,false);
  await checkViews(anna,assignmentA,second,false,true);
  await checkViews(boris,assignmentB,first,true,true);
  assert.equal((await anna.request.get(resultUrl)).status(),404);
  assert.equal((await post(anna,studentLesson(assignmentA,first),{action:'quiz',revision_id:revision.id,submission_id:randomUUID()})).status(),404);
  await screenshot('group-materials-desktop');

  await admin.goto('/admin/groups/'+groupB);
  await admin.getByRole('link',{name:'Конспекты и квизы группы'}).click();
  assert.equal(new URL(admin.url()).pathname,groupPath(assignmentB));
  await admin.getByRole('checkbox',{name:'Конспекты',exact:true}).uncheck();
  await lessonRule(second).getByLabel('Конспект',{exact:true}).selectOption('on');
  await lessonRule(second).getByLabel('Квиз',{exact:true}).selectOption('off');
  await save();
  await checkViews(boris,assignmentB,first,false,true);
  await checkViews(boris,assignmentB,second,true,false);
  assert.equal((await post(boris,'/courses/'+assignmentB,{action:'material',lesson_id:first,material:'notes',done:'1',revision_id:revision.id})).status(),404);
  assert.equal((await boris.request.get(groupPath(assignmentB))).status(),404);
  assert.equal((await anna.request.get(studentLesson(assignmentB,first))).status(),404);
  const third=(await publish(course,'Новый урок')).id;
  await checkViews(anna,assignmentA,third,true,false);
  await checkViews(boris,assignmentB,third,false,true);
  const stale=await post(admin,groupPath(assignmentA),{revision:'0',notes:'on',quiz:'on'});
  assert.equal(stale.status(),409);
  assert.match(await stale.text(),/уже изменились/u);
  await assert.rejects(saveGroupMaterials(actor,course,assignmentA,1,{notes:false,lessons:[{lessonId:otherLesson,notes:false,quiz:false}]}),/недоступен/u);
  assert.equal((await getGroupMaterials(actor,course,assignmentA)).revision,1);
  assert.equal(await getGroupMaterials(actor,otherCourse,assignmentA),null);

  await admin.setViewportSize({width:320,height:820});
  await admin.goto(groupPath(assignmentA));
  await admin.getByRole('button',{name:'Включить темную тему',exact:true}).click();
  await admin.locator('html[data-theme="dark"]').waitFor({state:'attached'});
  assert.equal(await admin.locator('html').evaluate(root=>root.scrollWidth),320);
  await screenshot('group-materials-mobile-dark');
  await admin.setViewportSize({width:1280,height:900});
  await admin.goto(groupPath(assignmentA));
  await admin.getByRole('checkbox',{name:'Конспекты',exact:true}).uncheck();
  await save();
  const data=await program(studentA,assignmentA);
  assert.equal(data.total,1);
  assert.equal((await participantLearning(groupA,studentA)).courses[0].total,1);
  await admin.getByRole('checkbox',{name:'Конспекты',exact:true}).check();
  await admin.getByRole('checkbox',{name:'Квизы',exact:true}).check();
  await lessonRule(second).getByLabel('Квиз',{exact:true}).selectOption('inherit');
  await lessonRule(second).getByLabel('Конспект',{exact:true}).selectOption('inherit');
  await save();
  assert.equal((await db.query('SELECT 1 FROM group_lesson_materials WHERE assignment_id=$1',[assignmentA])).rowCount,0);
  assert.equal((await anna.request.get(resultUrl)).status(),200);
  await db.query('UPDATE courses SET notes_enabled=false WHERE id=$1',[course]);
  await db.query('UPDATE lessons SET quizzes_enabled=false WHERE id=$1',[first]);
  await checkViews(boris,assignmentB,second,false,false);
  await checkViews(anna,assignmentA,first,false,false);
  await admin.goto(groupPath(assignmentB));
  await lessonRule(second).getByText('Отключен для всего курса').waitFor();
  await lessonRule(first).getByText('Отключен в настройках урока').waitFor();
  await db.query('UPDATE courses SET notes_enabled=true WHERE id=$1',[course]);
  await db.query('UPDATE lessons SET quizzes_enabled=true WHERE id=$1',[first]);
  await checkViews(boris,assignmentB,second,true,false);
  await db.query('INSERT INTO group_memberships(group_id,user_id) VALUES ($1,$2)',[groupB,studentA]);
  await checkViews(anna,assignmentA,first,true,true);
  await checkViews(anna,assignmentB,first,false,true);
  console.log('PASS per-group defaults, independent lesson exceptions, new lessons, direct links, progress, restored attempts, scoped admin access, stale edits and mobile layout');
} finally {
  await browser.close();
  await db.end();
}
