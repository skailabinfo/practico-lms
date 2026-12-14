import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { passwordHash, setCredential } from '../src/server/auth.ts';
import { calendarMonth, courseCalendarPath, dayKey } from '../src/server/calendar.ts';
import { lessonForm, writeLesson } from '../src/server/lesson-editor.ts';
import { db, transaction } from '../src/server/db.ts';

const origin=process.env.APP_ORIGIN;
for (const value of [origin,process.env.DATABASE_URL]) {
  assert.ok(['127.0.0.1','localhost'].includes(new URL(value).hostname));
}
const [group,firstCourse,secondCourse,assignment,otherAssignment,firstHost,secondHost,noSlots,studentId] =
  Array.from({length:9},()=>randomUUID());
const credentials = id => id+'@practico.test';
const password = randomUUID();
const firstName = 'Анна Белова';
const secondName = 'Михаил Исаев';
const absentName = 'Преподаватель без слотов';
const zoom = 'https://zoom.us/my/practico-qa-consultation';
const month = calendarMonth(null,dayKey(new Date())).next;
const day = month+'-05';
const nextDay = month+'-06';
const teacherPath = '/teacher/'+assignment+'/consultations';
const studentPath = '/courses/'+assignment+'/consultations';
const otherPath = '/courses/'+otherAssignment+'/consultations';
const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
const page = () => browser.newPage({baseURL:origin,viewport:{width:1280,height:900}});
const [teacher,student] = await Promise.all([page(),page()]);
for (const target of [teacher,student]) target.setDefaultTimeout(10_000);

async function login(target,id,destination) {
  await target.goto('/login?next='+encodeURIComponent(destination));
  await target.getByLabel('Email',{exact:true}).fill(credentials(id));
  await target.getByLabel('Пароль',{exact:true}).fill(password);
  await Promise.all([target.waitForURL('**'+destination),target.getByRole('button',{name:'Войти',exact:true}).click()]);
}
const post = (target,path,form) => target.request.post(path,{headers:{origin},form,maxRedirects:0});
const book = slot => ({action:'book',slot_id:slot,request_id:randomUUID()});
async function screenshot(target,name) {
  if (!process.env.DEMO_DIR) return;
  await mkdir(process.env.DEMO_DIR,{recursive:true});
  await target.locator('html').evaluate(el=>el.ownerDocument.fonts.ready.then(()=>true));
  await target.screenshot({path:join(process.env.DEMO_DIR,name+'.png'),animations:'disabled'});
}

try {
  const hash = await passwordHash(password);
  await transaction(async client=>{
    for (const [id,name,role] of [[firstHost,firstName,'teacher'],[secondHost,secondName,'teacher'],
      [noSlots,absentName,'teacher'],[studentId,'Участник проверки','student']]) {
      await client.query('INSERT INTO "user" (id,name,email,role,"emailVerified",activated_at) VALUES ($1,$2,$3,$4,true,now())',
        [id,name,credentials(id),role]);
      await setCredential(client,id,hash);
    }
    await client.query("INSERT INTO groups(id,name,timezone,consultation_zoom_url) VALUES ($1,'Группа практики','Europe/Moscow','https://zoom.us/test')",[group]);
    await client.query("INSERT INTO courses(id,title,status) VALUES ($1,'Практический курс','published'),($2,'Другой курс группы','published')",[firstCourse,secondCourse]);
    await client.query("INSERT INTO course_assignments(id,course_id,group_id,status) VALUES ($1,$2,$3,'active'),($4,$5,$3,'active')",
      [assignment,firstCourse,group,otherAssignment,secondCourse]);
    await client.query('INSERT INTO teaching_assignments(teacher_id,assignment_id) SELECT unnest($1::text[]),$2',[ [firstHost,secondHost,noSlots],assignment ]);
    await client.query('INSERT INTO group_memberships(group_id,user_id,consultation_limit) VALUES ($1,$2,2)',[group,studentId]);
  });
  await login(teacher,firstHost,'/teacher/'+assignment+'/students');
  await teacher.getByRole('link',{name:'Консультации',exact:true}).click();
  assert.equal(new URL(teacher.url()).pathname,teacherPath);
  await teacher.getByRole('link',{name:'Открыть время для записи'}).click();
  await teacher.locator('[name=window_date]').fill(day);
  await teacher.locator('[name=window_from]').fill('10:00');
  await teacher.locator('[name=window_until]').fill('11:00');
  await teacher.getByText('Слотов для записи: 2',{exact:true}).waitFor();
  await teacher.getByRole('button',{name:'Открыть запись',exact:true}).click();
  await teacher.getByText('Открыто слотов для записи: 2.',{exact:true}).waitFor();
  const {rows:firstSlots} = await db.query('SELECT id FROM consultation_slots WHERE host_id=$1 AND group_id=$2 ORDER BY starts_at',[firstHost,group]);
  assert.equal(firstSlots.length,2);

  const second = await page();
  second.setDefaultTimeout(10_000);
  await login(second,secondHost,teacherPath);
  for (const [date,start,end] of [[day,'10:00','11:00'],[nextDay,'12:00','13:00']]) {
    const opened = await post(second,teacherPath,{action:'add-availability',assignment_id:assignment,
      window_date:date,window_from:start,window_until:end,duration:'60',slot_zoom:zoom});
    assert.equal(opened.status(),303);
  }
  const {rows:secondSlots} = await db.query('SELECT id FROM consultation_slots WHERE host_id=$1 AND group_id=$2 ORDER BY starts_at',[secondHost,group]);
  assert.equal(secondSlots.length,2);
  assert.equal((await teacher.request.get('/teacher/'+otherAssignment+'/consultations')).status(),404);
  assert.equal((await post(teacher,teacherPath,{action:'close-slot',assignment_id:otherAssignment,slot_id:firstSlots[0].id})).status(),404);
  assert.equal((await post(teacher,teacherPath,{action:'close-slot',assignment_id:assignment,slot_id:secondSlots[0].id})).status(),400);

  const schedulePath='/teacher/schedule';
  const admin=await page();
  await admin.goto('/login');
  await admin.getByLabel('Email',{exact:true}).fill(process.env.ADMIN_EMAIL);
  await admin.getByLabel('Пароль',{exact:true}).fill(process.env.ADMIN_PASSWORD);
  await Promise.all([admin.waitForURL('**/admin/groups'),admin.getByRole('button',{name:'Войти',exact:true}).click()]);
  const adminCalendar='/admin/courses/'+firstCourse+'/calendar?assignment='+assignment;
  const lessonZoom='https://zoom.us/my/practico-qa-class';
  const scheduledTitle='Занятие с преподавателем';
  const legacyTitle='Занятие до назначения преподавателя';
  await db.query(`INSERT INTO course_meetings(assignment_id,title,starts_at,ends_at,zoom_url)
    VALUES ($1,$2,$3,$4,$5)`,[assignment,legacyTitle,day+'T14:00:00+03:00',day+'T15:00:00+03:00',lessonZoom]);
  await teacher.getByRole('link',{name:'Расписание',exact:true}).click();
  assert.equal(new URL(teacher.url()).pathname,schedulePath);
  assert.equal(await teacher.getByRole('link',{name:'Расписание',exact:true}).getAttribute('aria-current'),'page');
  assert.equal(await teacher.getByRole('heading',{name:legacyTitle,exact:true}).count(),0);
  await admin.goto(adminCalendar);
  await admin.getByText('Преподаватель не назначен',{exact:true}).waitFor();
  await admin.getByRole('link',{name:'Назначить занятие',exact:true}).click();
  await admin.getByLabel('Преподаватель',{exact:true}).selectOption(firstHost);
  await admin.getByLabel('Название встречи',{exact:true}).fill(scheduledTitle);
  await admin.getByLabel('Начало (МСК)',{exact:true}).fill(day+'T16:00');
  await admin.getByLabel('Окончание (МСК)',{exact:true}).fill(day+'T17:00');
  await admin.getByLabel('Ссылка для подключения',{exact:true}).fill(lessonZoom);
  await admin.getByRole('button',{name:'Добавить встречу',exact:true}).click();
  await admin.getByText('Встреча сохранена.',{exact:true}).waitFor();
  const row=(target,title)=>target.locator('li').filter({has:target.getByRole('heading',{name:title,exact:true})});
  await row(admin,scheduledTitle).getByText(firstName,{exact:true}).waitFor();
  await teacher.reload();
  await row(teacher,scheduledTitle).getByText(/16:00 – 17:00 МСК/u).waitFor();
  await row(teacher,scheduledTitle).getByText('Группа практики · Практический курс',{exact:true}).waitFor();
  assert.equal(await row(teacher,scheduledTitle).getByRole('link',{name:'Открыть Zoom'}).getAttribute('href'),lessonZoom);
  await screenshot(teacher,'teacher-schedule');
  await teacher.setViewportSize({width:320,height:820});
  await teacher.reload();
  await teacher.getByRole('heading',{name:'Расписание',exact:true}).waitFor();
  assert.equal(await teacher.locator('html').evaluate(root=>root.scrollWidth),320);
  await screenshot(teacher,'teacher-schedule-mobile');
  await teacher.getByRole('button',{name:'Включить темную тему',exact:true}).click();
  await teacher.locator('html[data-theme="dark"]').waitFor({state:'attached'});
  await row(teacher,scheduledTitle).getByRole('link',{name:'Открыть Zoom'}).waitFor();
  await screenshot(teacher,'teacher-schedule-mobile-dark');
  await teacher.setViewportSize({width:1280,height:900});
  await second.goto(schedulePath);
  assert.equal(await second.getByRole('heading',{name:scheduledTitle,exact:true}).count(),0);
  await row(admin,scheduledTitle).getByRole('link',{name:'Изменить',exact:true}).click();
  assert.equal(await admin.getByLabel('Преподаватель',{exact:true}).inputValue(),firstHost);
  await admin.getByLabel('Преподаватель',{exact:true}).selectOption(secondHost);
  await admin.getByLabel('Начало (МСК)',{exact:true}).fill(nextDay+'T09:30');
  await admin.getByLabel('Окончание (МСК)',{exact:true}).fill(nextDay+'T10:30');
  await admin.getByRole('button',{name:'Сохранить изменения',exact:true}).click();
  await row(admin,scheduledTitle).getByText(secondName,{exact:true}).waitFor();
  await teacher.reload();
  assert.equal(await teacher.getByRole('heading',{name:scheduledTitle,exact:true}).count(),0);
  await second.reload();
  await row(second,scheduledTitle).getByText(/09:30 – 10:30 МСК/u).waitFor();
  await row(admin,scheduledTitle).getByRole('button',{name:'Отменить встречу',exact:true}).click();
  await admin.getByText('Встреча отменена.',{exact:true}).waitFor();
  await second.reload();
  assert.equal(await second.getByRole('heading',{name:scheduledTitle,exact:true}).count(),0);
  await second.getByRole('link',{name:'Архив',exact:true}).click();
  await row(second,scheduledTitle).getByText('Отменено',{exact:true}).waitFor();
  assert.equal(await second.getByRole('link',{name:'Открыть Zoom'}).count(),0);

  await row(admin,legacyTitle).getByRole('link',{name:'Изменить',exact:true}).click();
  await admin.getByLabel('Преподаватель',{exact:true}).selectOption(firstHost);
  await admin.getByRole('button',{name:'Сохранить изменения',exact:true}).click();
  await row(admin,legacyTitle).getByText(firstName,{exact:true}).waitFor();
  await teacher.reload();
  await row(teacher,legacyTitle).getByText(/14:00 – 15:00 МСК/u).waitFor();
  const forbidden=await post(admin,'/admin/courses/'+secondCourse+'/calendar',{
    action:'save',assignment_id:otherAssignment,teacher_id:firstHost,title:'Занятие в другой группе курса',
    starts_at:day+'T18:00',ends_at:day+'T19:00',
  });
  assert.equal(forbidden.status(),400);
  assert.match(await forbidden.text(),/преподавателя с доступом/u);
  console.log('PASS teacher schedule: assignment picker, existing meetings, Moscow time, mobile layout, reassignment and cancelled archive');

  await login(student,studentId,studentPath);
  assert.equal((await student.request.get(schedulePath)).status(),404);
  await student.getByRole('link',{name:'Записаться',exact:true}).click();
  const hosts = student.getByRole('navigation',{name:'Преподаватель'});
  const firstChoice = hosts.getByRole('link',{name:firstName,exact:true});
  const secondChoice = hosts.getByRole('link',{name:secondName,exact:true});
  assert.equal(await hosts.getByRole('link').count(),2);
  assert.equal(await firstChoice.getAttribute('aria-current'),'true');
  assert.equal(await hosts.getByText(absentName).count(),0);
  await student.getByRole('radio',{name:'10:00 – 10:30 МСК'}).check();
  await secondChoice.press('Enter');
  assert.equal(await secondChoice.getAttribute('aria-current'),'true');
  assert.equal(await student.getByRole('radio',{checked:true}).count(),0);
  assert.equal(await student.getByRole('radio',{name:'10:00 – 11:00 МСК'}).count(),1);
  await student.locator(`.picker-day[href*="day=${nextDay}"]`).click();
  await student.reload();
  assert.equal(await secondChoice.getAttribute('aria-current'),'true');
  assert.equal(await student.getByRole('radio',{name:'12:00 – 13:00 МСК'}).count(),1);
  assert.equal((await post(student,otherPath,book(firstSlots[0].id))).status(),400);
  assert.doesNotMatch(await student.content(),/practico-qa-consultation/);
  await screenshot(student,'consultation-teacher-picker');
  await student.setViewportSize({width:320,height:820});
  await student.locator('.picker-hosts').scrollIntoViewIfNeeded();
  assert.equal(await student.locator('html').evaluate(el=>el.scrollWidth),320);
  await screenshot(student,'consultation-teacher-picker-mobile');
  await student.getByRole('radio',{name:'12:00 – 13:00 МСК'}).check();
  await student.getByRole('status').getByText(new RegExp(secondName)).waitFor();
  await student.getByRole('button',{name:'Подтвердить запись'}).click();
  const receipt = student.locator('.just-booked');
  await receipt.getByText(secondName,{exact:true}).waitFor();
  assert.equal(await receipt.getByRole('link',{name:'Открыть Zoom'}).getAttribute('href'),zoom);
  const bookingId = new URL(student.url()).searchParams.get('booked');
  const {rows:[booking]} = await db.query('SELECT slot_id FROM consultation_bookings WHERE id=$1',[bookingId]);
  assert.equal(booking.slot_id,secondSlots[1].id);
  await student.goto(courseCalendarPath(assignment,month,{event:'meeting-'+bookingId}));
  await student.locator('#event-details').getByText(secondName,{exact:true}).waitFor();
  assert.equal(await student.locator('#event-details').getByRole('link',{name:'Открыть Zoom'}).getAttribute('href'),zoom);
  assert.equal((await post(teacher,teacherPath,{action:'cancel-slot-booking',assignment_id:assignment,slot_id:booking.slot_id,booking_id:bookingId})).status(),400);
  await second.goto(teacherPath);
  const bookedRow = second.locator('#slot-'+booking.slot_id);
  await bookedRow.getByRole('link',{name:'Отменить консультацию'}).click();
  await bookedRow.getByRole('button',{name:'Да, отменить',exact:true}).click();
  await second.getByText('Время закрыто.',{exact:true}).waitFor();
  await db.query('DELETE FROM teaching_assignments WHERE teacher_id=$1 AND assignment_id=$2',[firstHost,assignment]);
  assert.equal((await post(student,studentPath,book(firstSlots[0].id))).status(),400);
  assert.equal((await teacher.request.get(teacherPath)).status(),404);
  await teacher.goto(schedulePath);
  assert.equal(await teacher.getByRole('heading',{name:legacyTitle,exact:true}).count(),0);
  await student.goto(studentPath+'?choose=1');
  assert.equal(await student.locator('.picker-host-name').innerText(),secondName);
  await student.getByText('Доступно 2 из 2',{exact:true}).waitFor();
  console.log('PASS teacher availability, per-host dates and booking, private Zoom, assignment grants, cancellation and mobile picker');

  const coursePath='/admin/courses/'+firstCourse;
  const settings=coursePath+'/settings';
  const learning='/courses/'+assignment;
  const resource=await writeLesson(firstCourse,null,lessonForm({
    title:'Практика курса',notes:'Материал для участника',notesFormat:'markdown',video:'',
    quiz:[{prompt:'Выберите верный ответ',options:['Первый','Второй'],correct:'0',explanation:'Разбор ответа'}],
  },''),true);
  const lessonPath=learning+'/lessons/'+resource.id;
  const editor=coursePath+'/lessons/'+resource.id;
  assert.equal((await teacher.request.get(settings)).status(),404);
  await admin.goto(coursePath);
  await admin.getByRole('link',{name:'Настройки курса',exact:true}).click();
  await admin.getByLabel('Преподаватель',{exact:true}).selectOption(firstHost);
  await admin.getByRole('button',{name:'Назначить администратором'}).click();
  await teacher.goto('/teacher');
  await teacher.getByRole('heading',{name:'Управление курсами'}).waitFor();
  assert.equal((await teacher.request.get(settings)).status(),200);
  assert.equal((await teacher.request.get('/admin/courses/'+secondCourse+'/settings')).status(),404);
  assert.equal((await teacher.request.get('/admin/team')).status(),404);
  assert.equal((await post(teacher,settings,{action:'grant',teacher_id:secondHost})).status(),404);
  assert.equal((await student.request.get(settings)).status(),404);
  await student.goto(lessonPath+'?view=quiz');
  await student.getByRole('radio',{name:'Первый',exact:true}).check();
  await student.getByRole('button',{name:'Сдать квиз'}).click();
  await student.getByRole('heading',{name:'Результат квиза'}).waitFor();
  const resultUrl=student.url();
  assert.equal((await post(teacher,editor,{action:'visibility',show_notes:'on'})).status(),303);
  assert.equal((await student.request.get(lessonPath+'?view=notes')).status(),200);
  assert.equal((await student.request.get(lessonPath+'?view=quiz')).status(),404);
  assert.equal((await student.request.get(resultUrl)).status(),404);
  assert.equal((await post(student,lessonPath,{action:'quiz',revision_id:resource.editToken,submission_id:randomUUID()})).status(),404);
  assert.equal((await post(teacher,editor,{action:'visibility',show_notes:'on',show_quiz:'on'})).status(),303);
  assert.equal((await student.request.get(resultUrl)).status(),200);
  const groupForm=admin.locator('#consultation-groups');
  await groupForm.locator('summary').click();
  await groupForm.getByRole('combobox').selectOption('off');
  await groupForm.getByRole('button',{name:'Сохранить'}).click();
  assert.equal((await student.request.get(studentPath)).status(),404);
  assert.equal((await student.request.get(otherPath)).status(),200);
  await groupForm.getByRole('combobox').selectOption('on');
  await groupForm.getByRole('button',{name:'Сохранить'}).click();
  assert.equal((await student.request.get(studentPath)).status(),200);
  await teacher.goto(settings);
  await teacher.getByLabel('Консультации',{exact:true}).uncheck();
  await teacher.getByLabel('Конспекты',{exact:true}).uncheck();
  await teacher.getByLabel('Домашние задания',{exact:true}).uncheck();
  await teacher.getByLabel('Тесты по группам',{exact:true}).uncheck();
  await teacher.getByRole('button',{name:'Сохранить модули'}).click();
  for (const hidden of [studentPath,learning+'/homework',learning+'/tests',lessonPath+'?view=notes'])
    assert.equal((await student.request.get(hidden)).status(),404,hidden);
  assert.equal((await student.request.get(resultUrl)).status(),200);
  assert.equal((await post(student,studentPath,book(secondSlots[0].id))).status(),404);
  assert.equal((await student.request.get(otherPath)).status(),200);
  await admin.reload();
  await admin.getByLabel('Консультации',{exact:true}).check();
  await admin.getByLabel('Конспекты',{exact:true}).check();
  await admin.getByRole('button',{name:'Сохранить модули'}).click();
  assert.equal((await student.request.get(studentPath)).status(),200);
  assert.equal((await student.request.get(lessonPath+'?view=notes')).status(),200);
  await admin.getByRole('button',{name:'Снять права администратора курса у '+firstName}).click();
  assert.equal((await teacher.request.get(editor)).status(),404);
  assert.equal((await post(teacher,editor,{action:'visibility'})).status(),404);
  console.log('PASS course administrator grant and revocation, lesson and course switches, same-group second course, booking access and retained quiz result');
} finally {
  await browser.close();
  await db.end();
}
