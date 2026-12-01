import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { db, transaction } from '../src/server/db.ts';
import { passwordHash, setCredential } from '../src/server/auth.ts';
import { appendQuiz } from '../src/server/quiz.ts';
import { saveTest } from '../src/server/course-tests.ts';
import { lessonForm, writeLesson } from '../src/server/lesson-editor.ts';
import { defaultSurvey, createSurveysForLessons } from '../src/server/nps.ts';

const origin=process.env.APP_ORIGIN;
for (const uri of [origin,process.env.DATABASE_URL]) assert.ok(['localhost','127.0.0.1'].includes(new URL(uri).hostname));
const [course,group,secondGroup,assignment,other,studentId,editorId,adminId]=Array.from({length:8},()=>randomUUID());
const password=randomUUID();
const base='/admin/courses/'+course, studentBase='/courses/'+assignment;
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
const admin=await browser.newPage({baseURL:origin,viewport:{width:1280,height:900}});
const student=await browser.newPage({baseURL:origin});
const editor=await browser.newPage({baseURL:origin});
const post=(page,path,form)=>page.request.post(path,{headers:{origin},form,maxRedirects:0});
async function login(page,email,pwd) {
  await page.goto('/login');
  await page.getByLabel('Email',{exact:true}).fill(email);
  await page.getByLabel('Пароль',{exact:true}).fill(pwd);
  await Promise.all([page.waitForURL(url=>url.pathname!=='/login'),page.getByRole('button',{name:'Войти',exact:true}).click()]);
}
async function openAdd(scope,name) {
  await scope.locator('.program-add > summary').click();
  await scope.locator('.program-choices').getByRole('link',{name,exact:true}).click();
}
try {
  await transaction(async c=>{
    const hash=await passwordHash(password);
    for (const [id,role] of [[studentId,'student'],[editorId,'editor'],[adminId,'admin']]) {
      await c.query('INSERT INTO "user"(id,name,email,role,"emailVerified",activated_at) VALUES ($1,$2,$3,$2,true,now())',[id,role,id+'@practico.test']);
      await setCredential(c,id,hash);
    }
    await c.query("INSERT INTO courses(id,title,status,homework_enabled) VALUES ($1,'Лаборатория продукта','published',true)",[course]);
    await c.query("INSERT INTO groups(id,name,timezone) VALUES ($1,'Поток А','Europe/Moscow'),($2,'Поток Б','Europe/Moscow')",[group,secondGroup]);
    await c.query("INSERT INTO course_assignments(id,course_id,group_id,status) VALUES ($1,$3,$4,'active'),($2,$3,$5,'active')",[assignment,other,course,group,secondGroup]);
    await c.query('INSERT INTO group_memberships(group_id,user_id) VALUES ($1,$2)',[group,studentId]);
  });
  const lesson=async title=>(await writeLesson(course,null,lessonForm({title,video:'https://youtu.be/aircAruvnKk',notes:'Заметки занятия',notesFormat:'markdown',quiz:[]},''),true)).id;
  const first=await lesson('Исследование задачи'),second=await lesson('Разбор решений');
  await Promise.all([login(admin,adminId+'@practico.test',password),login(student,studentId+'@practico.test',password),login(editor,editorId+'@practico.test',password)]);
  await admin.goto(base);
  const outline=admin.getByRole('region',{name:'Программа',exact:true});
  const section=id=>outline.locator('#lesson-'+id);
  const resource=(id,key)=>section(id).locator('[data-key="'+key+'"]');
  const end=outline.locator('.program-end');
  assert.ok(await resource(first,'notes').isVisible());
  const row=resource(first,'notes');
  const stamp=await row.locator('[name=stamp]').inputValue();
  await row.getByRole('button',{name:/выше/}).click();
  assert.deepEqual((await db.query('SELECT program_order FROM lessons WHERE id=$1',[first])).rows[0].program_order,['notes','video']);
  const oldMove={action:'move',item:'notes',section:first,stamp,direction:'up'};
  assert.equal((await post(admin,base,oldMove)).status(),409);
  assert.equal((await post(editor,base,oldMove)).status(),404);
  await row.getByRole('link',{name:'Конспект',exact:true}).click();
  await admin.getByLabel('Конспект (Markdown)',{exact:true}).fill('Обновленные заметки занятия');
  await admin.getByRole('button',{name:'Сохранить материал',exact:true}).click();
  await section(first).getByText('Есть неопубликованные правки',{exact:true}).waitFor();
  await student.goto(studentBase+'/lessons/'+first+'?view=notes');
  await student.locator('main').getByText('Заметки занятия',{exact:true}).waitFor();
  assert.equal(await student.locator('main').getByText('Обновленные заметки занятия',{exact:true}).count(),0);
  await section(first).getByRole('link',{name:'Предпросмотр'}).click();
  await admin.getByRole('button',{name:'Одобрить и опубликовать'}).click();
  await student.reload();
  await student.locator('main').getByText('Обновленные заметки занятия',{exact:true}).waitFor();
  await section(second).locator('header').getByRole('button',{name:/выше/}).click();
  assert.equal((await db.query('SELECT id FROM lessons WHERE course_id=$1 ORDER BY position',[course])).rows[0].id,second);

  await openAdd(end,'NPS-опрос');
  await admin.getByLabel('Название опроса').fill('Отзыв о программе');
  await admin.getByLabel('Принимать ответы').check();
  await admin.getByRole('button',{name:'Создать опрос'}).click();
  const general=await db.query('SELECT id FROM nps_surveys WHERE course_id=$1 AND lesson_id IS NULL',[course]);
  const surveyId=general.rows[0].id;
  const rootSurvey=outline.locator('[data-key="nps:'+surveyId+'"]');
  await rootSurvey.getByRole('button',{name:/выше/}).click();
  await student.goto(studentBase);
  const root=student.getByRole('list',{name:'Уроки курса'});
  assert.equal(await root.locator(':scope > li').nth(1).getByRole('link',{name:'Отзыв о программе'}).count(),1);

  await openAdd(section(first),'NPS-опрос');
  assert.equal(await admin.getByLabel('Размещение').inputValue(),first);
  await admin.getByLabel('Название опроса').fill('Обратная связь по практике');
  await admin.getByLabel('Кому доступен опрос').selectOption(assignment);
  await admin.getByLabel('Принимать ответы').check();
  await admin.getByRole('button',{name:'Создать опрос'}).click();
  const {rows:[single]}=await db.query('SELECT id FROM nps_surveys WHERE lesson_id=$1',[first]);
  const localSurvey=resource(first,'nps:'+single.id);
  const handle=localSurvey.locator('[data-program-grip]');
  const beforeNotes=resource(first,'notes');
  await handle.dragTo(beforeNotes,{targetPosition:{x:20,y:2}});
  await admin.waitForURL(url=>url.searchParams.get('saved')==='order');
  assert.equal((await db.query('SELECT program_order[1] AS first FROM lessons WHERE id=$1',[first])).rows[0].first,'nps:'+single.id);
  await student.goto(studentBase+'/lessons/'+first);
  assert.equal(await student.locator('.lesson-views [aria-current=page]').textContent(),'Конспект');
  assert.equal(await student.locator('.lesson-main > .panel').first().getAttribute('id'),'nps-'+single.id);

  await openAdd(end,'NPS-опрос');
  const batch=await admin.locator('[name=request_id]').inputValue();
  await admin.getByLabel('Размещение').selectOption('each');
  await admin.getByLabel('Название опроса').fill('Оценка занятия');
  await admin.getByRole('button',{name:'Создать опрос'}).click();
  const {rows:copies}=await db.query('SELECT id,lesson_id FROM nps_surveys WHERE lesson_batch_id=$1',[batch]);
  assert.deepEqual(copies.map(s=>s.lesson_id).sort(),[first,second].sort());
  assert.equal(await createSurveysForLessons(adminId,batch,course,null,defaultSurvey),2);
  const one=copies.find(s=>s.lesson_id===first);
  await resource(first,'nps:'+one.id).getByRole('link',{name:'Оценка занятия',exact:true}).click();
  await admin.getByLabel('Название опроса').fill('Один отдельный опрос');
  await admin.getByLabel('Размещение').selectOption('');
  await admin.getByRole('button',{name:'Сохранить настройки'}).click();
  const {rows:[changed]}=await db.query('SELECT lesson_id,title FROM nps_surveys WHERE id=$1',[one.id]);
  assert.deepEqual(changed,{lesson_id:null,title:'Один отдельный опрос'});
  assert.equal(await section(second).getByRole('link',{name:'Оценка занятия',exact:true}).count(),1);
  await openAdd(section(first),'Тест группы');
  await admin.getByLabel('Для какой группы').selectOption(assignment);
  await admin.getByRole('button',{name:'Продолжить'}).click();
  await admin.getByLabel('Название теста').fill('Проверка гипотез');
  await admin.locator('astro-island:not([ssr])').first().waitFor({state:'attached'});
  const q=admin.getByRole('group',{name:'Вопрос 1',exact:true});
  if (!await q.count()) await admin.getByRole('button',{name:'Добавить вопрос',exact:true}).click();
  await q.getByLabel('Формулировка').fill('Как проверить гипотезу?');
  await q.getByLabel('Вариант 1',{exact:true}).fill('Провести эксперимент');
  await q.getByLabel('Вариант 2',{exact:true}).fill('Выбрать случайно');
  await q.getByLabel('Правильный ответ').selectOption('0');
  await admin.getByRole('button',{name:'Добавить вопрос',exact:true}).click();
  const matching=admin.getByRole('group',{name:'Вопрос 2',exact:true});
  await matching.getByLabel('Тип вопроса').selectOption('matching');
  await matching.getByLabel('Формулировка').fill('Сопоставьте понятия');
  await matching.getByLabel('Элемент 1',{exact:true}).fill('Гипотеза');
  await matching.getByLabel('Соответствие 1',{exact:true}).fill('Предположение');
  await matching.getByLabel('Элемент 2',{exact:true}).fill('Эксперимент');
  await matching.getByLabel('Соответствие 2',{exact:true}).fill('Проверка');
  await matching.getByRole('button',{name:'Добавить пару'}).click();
  await matching.getByRole('button',{name:'Убрать пару 3'}).click();
  await admin.getByRole('button',{name:'Опубликовать тест'}).click();
  await section(first).getByRole('link',{name:'Проверка гипотез',exact:true}).waitFor();
  const {rows:[test]}=await db.query('SELECT id,lesson_id FROM course_tests WHERE assignment_id=$1',[assignment]);
  assert.equal(test.lesson_id,first);
  const testUrl=studentBase+'/tests/'+test.id;
  assert.equal((await student.request.get(testUrl)).status(),200);
  assert.equal((await student.request.get('/courses/'+other+'/tests/'+test.id)).status(),404);
  await db.query("UPDATE courses SET release_mode='manual' WHERE id=$1",[course]);
  assert.equal((await student.request.get(testUrl)).status(),404);
  assert.equal((await student.request.get(studentBase+'/feedback/'+single.id)).status(),404);
  await student.goto(studentBase);
  assert.equal(await root.getByText('Проверка гипотез',{exact:true}).count(),0);
  assert.equal(await root.getByRole('link',{name:'Отзыв о программе'}).count(),1);
  await db.query("UPDATE courses SET release_mode='all' WHERE id=$1",[course]);

  await openAdd(section(first),'Домашнее задание');
  await admin.getByLabel('Название задания').fill('Описание эксперимента');
  await admin.getByLabel('Условие задания').fill('Опишите критерии успеха.');
  await admin.locator('form button[name=action][value=homework]').click();
  await section(first).getByRole('link',{name:'Описание эксперимента',exact:true}).waitFor();
  await openAdd(section(first),'Воркшоп');
  await admin.getByLabel('Для какой группы').selectOption(other);
  await admin.getByRole('button',{name:'Продолжить'}).click();
  assert.equal(await admin.getByLabel('Связанный урок').inputValue(),first);
  await admin.locator('input[name=title]').fill('Воркшоп второго потока');
  await admin.locator('input[name=starts_at]').fill('2032-04-14T14:00');
  await admin.locator('input[name=ends_at]').fill('2032-04-14T15:00');
  await admin.getByRole('button',{name:'Добавить встречу'}).click();
  await section(first).getByRole('link',{name:'Воркшоп второго потока',exact:true}).waitFor();
  await student.goto(studentBase+'?lesson='+first);
  assert.equal(await root.getByText('Воркшоп второго потока',{exact:true}).count(),0);
  await admin.setViewportSize({width:320,height:820});
  assert.equal(await admin.locator('html').evaluate(el=>el.scrollWidth),320);
  const mobileActions=localSurvey.locator('details[data-row-menu]');
  await mobileActions.locator('summary').click();
  await mobileActions.getByRole('button',{name:/ниже/}).waitFor();
  await admin.keyboard.press('Escape');
  assert.equal(await mobileActions.getAttribute('open'),null);
  if (process.env.DEMO_DIR) {
    await mkdir(process.env.DEMO_DIR,{recursive:true});
    await outline.scrollIntoViewIfNeeded();
    await admin.screenshot({path:join(process.env.DEMO_DIR,'program-mobile.png')});
    await admin.setViewportSize({width:1280,height:900});
    await outline.screenshot({path:join(process.env.DEMO_DIR,'program-desktop.png')});
    await admin.getByRole('button',{name:'Включить темную тему'}).click();
    await admin.locator('html[data-theme=dark]').waitFor({state:'attached'});
    await outline.screenshot({path:join(process.env.DEMO_DIR,'program-dark.png')});
  }
  await admin.setViewportSize({width:1280,height:900});
  await localSurvey.getByRole('link',{name:/Удалить/}).click();
  await admin.getByRole('link',{name:'Отмена',exact:true}).click();
  await localSurvey.getByRole('link',{name:/Удалить/}).click();
  await admin.getByRole('button',{name:'Удалить навсегда'}).click();
  assert.equal((await db.query('SELECT id FROM nps_surveys WHERE id=$1',[single.id])).rowCount,0);
  assert.equal(await rootSurvey.count(),1);
  const workshopId=randomUUID();
  await db.query("INSERT INTO course_meetings(id,assignment_id,title,starts_at,ends_at) VALUES ($1,$2,'Встреча из календаря',now()+interval '1 week',now()+interval '1 week 1 hour')",[workshopId,assignment]);
  await section(second).getByRole('link',{name:'Запланировать воркшоп'}).click();
  await admin.getByLabel('Запланированный воркшоп из календаря').selectOption(workshopId);
  await admin.getByRole('button',{name:'Привязать к уроку'}).click();
  await resource(second,'workshop:'+workshopId).getByRole('link',{name:'Встреча из календаря',exact:true}).waitFor();
  assert.equal((await db.query('SELECT lesson_id FROM course_meetings WHERE id=$1',[workshopId])).rows[0].lesson_id,second);
  assert.equal((await post(admin,base+'?add=lesson-workshop&lesson='+first,{action:'attach-workshop',meeting_id:workshopId})).status(),400);

  const questions=[
    {kind:'text',prompt:'Как называется величина?',points:2,options:[],correct:'',explanation:''},
    {kind:'long',prompt:'Обоснуйте выбор',points:3,options:[],correct:'',explanation:''},
    {kind:'matching',prompt:'Сопоставьте единицы',points:2,options:[],correct:'',explanation:'',pairs:[{left:'Длина',right:'Метр'},{left:'Время',right:'Секунда'}]},
  ];
  const lessonDraft=(title,quiz=[])=>({title,video:'',notes:'',notesFormat:'markdown',quiz});
  const exam=await writeLesson(course,null,lessonForm(lessonDraft('Итоговый квиз',questions),''),false);
  const incomplete=await writeLesson(course,null,lessonForm(lessonDraft(''),''),false);
  await admin.goto(base);
  const oldSnapshot=await admin.locator('[name=draft_snapshot]').inputValue();
  await admin.getByRole('button',{name:'Опубликовать изменения',exact:true}).click();
  await admin.getByRole('link',{name:'Исправить урок'}).waitFor();
  assert.equal((await db.query('SELECT published_revision_id FROM lessons WHERE id=$1',[exam.id])).rows[0].published_revision_id,null);
  await writeLesson(course,incomplete.id,lessonForm(lessonDraft('Заключение'),incomplete.editToken),false);
  assert.equal((await post(admin,base,{action:'publish',draft_snapshot:oldSnapshot})).status(),409);
  await admin.goto(base);
  await admin.getByRole('button',{name:'Опубликовать изменения',exact:true}).click();
  await admin.getByText(/Все сохраненные правки уроков доступны/).waitFor();
  assert.equal((await db.query('SELECT count(*)::int AS count FROM lessons WHERE id=ANY($1::uuid[]) AND published_revision_id IS NOT NULL',[[exam.id,incomplete.id]])).rows[0].count,2);

  const testForm=new globalThis.FormData();
  testForm.set('request_id',randomUUID());
  testForm.set('title','Итоговый тест группы');
  appendQuiz(testForm,questions);
  const writtenTest=await saveTest({id:adminId,role:'admin'},assignment,null,testForm,true);
  const [teacherId,foreignTeacher]=[randomUUID(),randomUUID()];
  await transaction(async c=>{
    const hash=await passwordHash(password);
    for (const [id,assigned] of [[teacherId,assignment],[foreignTeacher,other]]) {
      await c.query('INSERT INTO "user"(id,name,email,role,"emailVerified",activated_at) VALUES ($1,$2,$3,$2,true,now())',[id,'teacher',id+'@practico.test']);
      await setCredential(c,id,hash);
      await c.query('INSERT INTO teaching_assignments(teacher_id,assignment_id) VALUES ($1,$2)',[id,assigned]);
    }
  });
  const teacher=await browser.newPage({baseURL:origin});
  const outsider=await browser.newPage({baseURL:origin});
  await Promise.all([login(teacher,teacherId+'@practico.test',password),login(outsider,foreignTeacher+'@practico.test',password)]);
  for (const [kind,path,label,title] of [
    ['quiz',studentBase+'/lessons/'+exam.id+'?view=quiz','Сдать квиз','Итоговый квиз'],
    ['test',studentBase+'/tests/'+writtenTest,'Сдать тест','Итоговый тест группы'],
  ]) {
    assert.equal((await student.goto(path)).status(),200);
    await student.getByRole('button',{name:label,exact:true}).waitFor();
    await student.getByLabel('Ваш ответ',{exact:true}).fill('Скорость');
    await student.getByLabel('Ваш развернутый ответ').fill('Скорость измеряется отношением пути ко времени.');
    await student.getByLabel('Длина',{exact:true}).selectOption({label:'Метр'});
    await student.getByLabel('Время',{exact:true}).selectOption({label:'Секунда'});
    await student.getByRole('button',{name:label,exact:true}).click();
    await student.getByText('На проверке у преподавателя',{exact:true}).waitFor();
    assert.equal(await student.locator('.result-score').count(),0);
    const attempt=new URL(student.url()).searchParams.get('result');
    const review='/manage-tests/reviews?kind='+kind+'&attempt='+attempt;
    await teacher.goto('/teacher');
    await teacher.getByRole('link',{name:/Проверить письменные ответы/}).click();
    await teacher.locator('main').getByRole('link',{name:new RegExp(title)}).click();
    await teacher.getByText('Скорость',{exact:true}).waitFor();
    assert.equal((await outsider.request.get(review)).status(),404);
    assert.equal((await post(outsider,review,{})).status(),404);
    assert.equal((await admin.request.get(review)).status(),200);
    const points=teacher.locator('input[type=number]');
    await points.nth(0).fill('2');
    await points.nth(1).fill('2');
    await teacher.getByLabel('Комментарий студенту (необязательно)').first().fill('Верное определение.');
    await teacher.getByRole('button',{name:'Завершить проверку'}).click();
    await teacher.getByText('Итог · 6 из 7',{exact:true}).waitFor();
    assert.equal((await post(teacher,review,{})).status(),409);
    await student.reload();
    await student.locator('.result-score').filter({hasText:'6 из 7'}).waitFor();
    await student.getByText('Верное определение.',{exact:false}).first().waitFor();
  }
  console.log('PASS written assessment: short and long answers, matching, assigned reviewers, replay, grades in both student histories');
  console.log('PASS course program: lesson and activity moves, stale tabs, scoped tests, three survey placements, independent forms, learner order, release, confirmed removal and mobile layout');
} finally {
  await browser.close();
  await db.end();
}
