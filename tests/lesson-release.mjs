import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { passwordHash, setCredential } from '../src/server/auth.ts';
import { db, transaction } from '../src/server/db.ts';
import { lessonForm, writeLesson } from '../src/server/lesson-editor.ts';
import { getReleaseSettings, saveReleaseSettings } from '../src/server/lesson-release.ts';
import { program } from '../src/server/student.ts';

const origin=process.env.APP_ORIGIN;
for (const url of [origin,process.env.DATABASE_URL]) assert.ok(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const [course,groupA,groupB,assignmentA,assignmentB,admin,teacher,student,task,file]=Array.from({length:10},()=>randomUUID());
const password=randomUUID();
const actor={id:admin,role:'admin'};
const editor='/manage-releases/course/'+course;
const groupEditor=id=>'/manage-releases/group/'+id;
const home='/courses/'+assignmentA;
const lessonUrl=id=>home+'/lessons/'+id;
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
async function login(id) {
  const page=await browser.newPage({baseURL:origin});
  await page.goto('/login');
  await page.getByLabel('Email',{exact:true}).fill(id+'@practico.test');
  await page.getByLabel('Пароль',{exact:true}).fill(password);
  await Promise.all([page.waitForURL(url=>url.pathname!=='/login'),page.getByRole('button',{name:'Войти',exact:true}).click()]);
  return page;
}
async function save(page) {
  await page.getByRole('button',{name:'Сохранить настройки',exact:true}).click();
  await page.getByText('Настройки открытия сохранены.',{exact:true}).waitFor();
}
const post=(page,url,form)=>page.request.post(url,{headers:{origin},form,maxRedirects:0});
const check=async(page,url,status)=>assert.equal((await page.request.get(url)).status(),status,url);
const addLesson=async(title,publish)=> (await writeLesson(course,null,lessonForm({title,video:'',notesFormat:'markdown',notes:'Материалы '+title,
  quiz:[{prompt:'Выберите ответ',options:['Один','Два'],correct:'0',explanation:'Верно'}]},''),publish)).id;

try {
  const hash=await passwordHash(password);
  await transaction(async client=>{
    for (const [id,role] of [[admin,'admin'],[teacher,'teacher'],[student,'student']]) {
      await client.query('INSERT INTO "user"(id,name,email,role,"emailVerified",activated_at) VALUES ($1,$2,$3,$4,true,now())',[id,role,id+'@practico.test',role]);
      await setCredential(client,id,hash);
    }
    await client.query("INSERT INTO courses(id,title,status,homework_enabled) VALUES ($1,'Практикум по графику','published',true)",[course]);
    await client.query("INSERT INTO groups(id,name,timezone) VALUES ($1,'Дневная группа','Europe/Moscow'),($2,'Вечерняя группа','Europe/Moscow')",[groupA,groupB]);
    await client.query("INSERT INTO course_assignments(id,group_id,course_id,status) VALUES ($1,$2,$5,'active'),($3,$4,$5,'active')",[assignmentA,groupA,assignmentB,groupB,course]);
    await client.query('INSERT INTO teaching_assignments(teacher_id,assignment_id) VALUES ($1,$2)',[teacher,assignmentA]);
    await client.query('INSERT INTO group_memberships(group_id,user_id) VALUES ($1,$3),($2,$3)',[groupA,groupB,student]);
  });
  const first=await addLesson('Основы',true);
  const second=await addLesson('Практика',true);
  const draft=await addLesson('Черновой материал',false);
  await db.query("INSERT INTO homework_tasks(id,course_id,lesson_id,title,instructions) VALUES ($1,$2,$3,'Задача к практике','Подготовьте ответ')",[task,course,second]);
  const submission=randomUUID();
  await db.query("INSERT INTO homework_submissions(id,task_id,assignment_id,student_id,attempt,answer,work_url) VALUES ($1,$2,$3,$4,1,'Ответ','')",[submission,task,assignmentA,student]);
  await db.query("INSERT INTO homework_files(id,submission_id,name,contents) VALUES ($1,$2,'result.txt',$3)",[file,submission,Buffer.from('saved')]);
  const [adminPage,teacherPage,studentPage]=await Promise.all([login(admin),login(teacher),login(student)]);
  await check(studentPage,lessonUrl(second),200);
  await check(studentPage,lessonUrl(draft),404);
  await studentPage.goto(lessonUrl(second)+'?view=quiz');
  await studentPage.getByRole('radio',{name:'Один',exact:true}).check();
  await studentPage.getByRole('button',{name:'Сдать квиз'}).click();
  await studentPage.getByRole('heading',{name:'Результат квиза'}).waitFor();
  const resultUrl=studentPage.url();
  await adminPage.goto('/admin/courses/'+course+'/settings');
  await adminPage.getByRole('link',{name:'Настроить для курса'}).click();
  await adminPage.locator('[value=scheduled]').check();
  await adminPage.getByLabel('Дата открытия урока 1 (МСК)',{exact:true}).fill('2020-01-01T10:00');
  await adminPage.getByLabel('Дата открытия урока 2 (МСК)',{exact:true}).fill('2099-01-01T10:00');
  await save(adminPage);
  assert.equal((await getReleaseSettings(actor,'course',course)).lessons[1].opensAt.toISOString(),'2099-01-01T07:00:00.000Z');
  await studentPage.goto(home);
  const held=studentPage.locator('#outline-'+second);
  assert.match(await held.innerText(),/Откроется.*2099.*МСК/u);
  assert.equal(await held.getByRole('link').count(),0);
  assert.equal(await studentPage.getByText('Черновой материал',{exact:true}).count(),0);
  assert.equal((await program(student,assignmentA)).next.id,first);
  await check(studentPage,lessonUrl(first),200);
  await check(studentPage,lessonUrl(second),404);
  await check(studentPage,resultUrl,404);
  await check(studentPage,home+'/homework/'+task,404);
  await check(studentPage,'/homework-files/'+file,404);
  assert.equal((await post(studentPage,lessonUrl(second),{action:'start'})).status(),404);
  await check(teacherPage,'/homework-files/'+file,200);
  await check(teacherPage,groupEditor(assignmentB),404);
  await check(teacherPage,editor,404);
  await check(studentPage,groupEditor(assignmentA),404);
  await teacherPage.goto('/teacher/'+assignmentA+'/students');
  await teacherPage.getByRole('link',{name:'Открытие уроков'}).click();
  await teacherPage.locator('[value=manual]').check();
  await teacherPage.getByRole('checkbox',{name:'Открыть урок 2',exact:true}).check();
  await teacherPage.setViewportSize({width:320,height:800});
  assert.equal(await teacherPage.locator('html').evaluate(root=>root.scrollWidth),320);
  await save(teacherPage);
  await check(studentPage,lessonUrl(first),404);
  await check(studentPage,lessonUrl(second),200);
  await check(studentPage,resultUrl,200);
  await check(studentPage,home+'/homework/'+task,200);
  await check(studentPage,'/homework-files/'+file,200);
  await check(studentPage,'/courses/'+assignmentB+'/lessons/'+second,404);
  await studentPage.goto(home);
  assert.match(await studentPage.locator('#outline-'+first).innerText(),/Откроет преподаватель/u);
  await teacherPage.getByRole('checkbox',{name:'Открыть урок 2',exact:true}).uncheck();
  await save(teacherPage);
  await check(studentPage,lessonUrl(second),404);
  const current=await getReleaseSettings(actor,'group',assignmentA);
  await assert.rejects(saveReleaseSettings(actor,'group',assignmentA,current.revision-1,'all',[]),/изменились/u);
  await assert.rejects(saveReleaseSettings(actor,'group',assignmentA,current.revision,'all',[{lessonId:randomUUID(),manualOpen:true}]),/Список уроков/u);
  await teacherPage.locator('[value=inherit]').check();
  await save(teacherPage);
  await check(studentPage,lessonUrl(first),200);
  await check(studentPage,lessonUrl(second),404);
  const rules=await getReleaseSettings(actor,'course',course);
  await saveReleaseSettings(actor,'course',course,rules.revision,'scheduled',[{lessonId:first,opensAt:null},{lessonId:second,opensAt:new Date(Date.now()+1500).toISOString()}]);
  await check(studentPage,lessonUrl(first),404);
  // The same committed policy is evaluated on the next read after the opening time.
  await db.query('SELECT pg_sleep(1.6)');
  await check(studentPage,lessonUrl(second),200);
  await adminPage.reload();
  await adminPage.locator('[value=all]').check();
  await save(adminPage);
  await check(studentPage,lessonUrl(first),200);
  await check(studentPage,lessonUrl(draft),404);
  console.log('Default, scheduled and manual release, inheritance, teacher groups, locked resources, existing progress and mobile controls passed');
} finally {
  await browser.close();
  await db.end();
}
