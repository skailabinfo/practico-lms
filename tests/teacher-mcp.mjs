import { checkPlatformMcp } from './admin-mcp-operations.mjs';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { URLSearchParams } from 'node:url';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { passwordHash, setCredential } from '../src/server/auth.ts';
import { dayKey } from '../src/server/calendar.ts';
import { changeBooking } from '../src/server/consultations.ts';
import { submitTest, takeTest } from '../src/server/course-tests.ts';
import { db, transaction } from '../src/server/db.ts';
import { answerSurvey } from '../src/server/nps.ts';
import { saveCourseHomework, submitHomework } from '../src/server/homework.ts';
import { lessonForm, writeLesson } from '../src/server/lesson-editor.ts';
import { writeMeeting } from '../src/server/meetings.ts';

const origin = process.env.APP_ORIGIN;
for (const url of [origin,process.env.DATABASE_URL]) assert.ok(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const resource = origin+'/mcp/teacher';
const scope = 'teaching:manage';
const callback = createServer((_request,response)=>response.end('OAuth callback received'));
await new Promise((resolve,reject)=>{
  callback.once('error',reject);
  callback.listen(0,'127.0.0.1',resolve);
});
const redirect = 'http://127.0.0.1:'+callback.address().port+'/callback';
const ids=Array.from({length:8},()=>randomUUID());
const [teacher,student,peer,course,group,other,assignment,otherAssignment]=ids;
const email=id=>id+'@practico.test';
const password=randomBytes(24).toString('base64url');
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
const client=new Client({name:'practico-teacher-qa',version:'1.0.0'});
const formOf=fields=>{
  const form=new globalThis.FormData();
  for (const [key,value] of Object.entries(fields)) form.set(key,String(value));
  return form;
};
async function json(response) {
  const body=await response.json();
  assert.ok(response.ok,body.error_description || body.error || 'Request failed: '+response.status);
  return body;
}
const call=(name,args)=>client.callTool({name,arguments:args});
async function result(name,args={}) {
  const response=await call(name,args);
  assert.equal(Boolean(response.isError),false,name+' '+response.content[0]?.text);
  return JSON.parse(response.content[0].text);
}
async function denied(name,args) {
  assert.equal((await call(name,args)).isError,true,name);
}

try {
  const hash=await passwordHash(password);
  await transaction(async connection=>{
    for (const [id,name,role] of [[teacher,'Преподаватель MCP','teacher'],[student,'Анна Участник','student'],[peer,'Участник другой группы','student']]) {
      await connection.query('INSERT INTO "user"(id,name,email,role,"emailVerified",activated_at) VALUES ($1,$2,$3,$4,true,now())',[id,name,email(id),role]);
      await setCredential(connection,id,hash);
    }
    await connection.query("INSERT INTO groups(id,name,timezone) VALUES ($1,'Группа преподавателя','Europe/Moscow'),($2,'Другая группа','Europe/Moscow')",[group,other]);
    await connection.query("INSERT INTO courses(id,title,status,homework_enabled) VALUES ($1,'Курс преподавателя','published',true)",[course]);
    await connection.query("INSERT INTO course_assignments(id,course_id,group_id,status) VALUES ($1,$2,$3,'active'),($4,$2,$5,'active')",[assignment,course,group,otherAssignment,other]);
    await connection.query('INSERT INTO course_managers(course_id,teacher_id) VALUES ($1,$2)',[course,teacher]);
    await connection.query('INSERT INTO teaching_assignments(teacher_id,assignment_id) VALUES ($1,$2)',[teacher,assignment]);
    await connection.query('INSERT INTO group_memberships(group_id,user_id,consultation_limit) VALUES ($1,$2,1),($3,$4,1)',[group,student,other,peer]);
  });
  const {id:lessonId}=await writeLesson(course,null,lessonForm({
    title:'Рабочий сценарий',video:'',notes:'Разбор работ',notesFormat:'markdown',quiz:[],
  },''),true);

  const challenge=await fetch(resource,{method:'POST'});
  assert.equal(challenge.status,401);
  const metadata=await json(await fetch(challenge.headers.get('www-authenticate').match(/resource_metadata="([^"]+)"/u)[1]));
  assert.equal(metadata.resource,resource);
  assert.deepEqual(metadata.scopes_supported,[scope,'courses:manage']);
  const issuer=new URL(metadata.authorization_servers[0]);
  const auth=await json(await fetch(issuer.origin+'/.well-known/oauth-authorization-server'+issuer.pathname));
  const registration=await json(await fetch(auth.registration_endpoint,{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({client_name:'Practico Teacher QA',redirect_uris:[redirect],grant_types:['authorization_code','refresh_token'],
      response_types:['code'],token_endpoint_auth_method:'none'}),
  }));
  const teacherPage=await browser.newPage({baseURL:origin,viewport:{width:320,height:820}});
  const studentPage=await browser.newPage({baseURL:origin});
  async function signIn(page,id,path) {
    await page.goto('/login');
    await page.getByLabel('Email',{exact:true}).fill(email(id));
    await page.getByLabel('Пароль',{exact:true}).fill(password);
    await Promise.all([
      page.waitForURL(url=>url.pathname.startsWith(path)),
      page.getByRole('button',{name:'Войти',exact:true}).click(),
    ]);
  }
  await Promise.all([signIn(teacherPage,teacher,'/teacher'),signIn(studentPage,student,'/courses')]);
  async function authorize(page,allowed,target=resource,requested=scope+' offline_access') {
    const verifier=randomBytes(32).toString('base64url');
    const state=randomUUID();
    const query=new URLSearchParams({
      client_id:registration.client_id,redirect_uri:redirect,resource:target,response_type:'code',scope:requested,prompt:'consent',state,
      code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url'),
    });
    await page.goto(auth.authorization_endpoint+'?'+query);
    assert.equal(new URL(page.url()).pathname,'/connect/consent');
    await page.getByRole('heading',{name:target===resource ? 'Доступ к кабинету преподавателя' : 'Доступ к материалам',exact:true}).waitFor();
    const allow=page.getByRole('button',{name:'Разрешить доступ',exact:true});
    if (!allowed) {
      assert.equal(await allow.count(),0);
      return null;
    }
    await Promise.all([page.waitForURL(redirect+'**'),allow.click()]);
    const params=new URL(page.url()).searchParams;
    assert.equal(params.get('state'),state);
    return json(await fetch(auth.token_endpoint,{method:'POST',body:new URLSearchParams({
      grant_type:'authorization_code',client_id:registration.client_id,code:params.get('code'),
      redirect_uri:redirect,code_verifier:verifier,resource:target,
    })}));
  }
  await authorize(studentPage,false);
  const tokens=await authorize(teacherPage,true,resource,scope+' courses:manage content:write study:read offline_access');
  assert.ok(tokens.access_token && tokens.refresh_token);
  assert.deepEqual(tokens.scope.split(' ').sort(),['courses:manage','offline_access',scope]);
  await authorize(teacherPage,false,origin+'/mcp','content:write offline_access');
  const studentTokens=await authorize(studentPage,true,origin+'/mcp/student','study:read offline_access');
  assert.ok([401,403].includes((await fetch(resource,{headers:{Authorization:'Bearer '+studentTokens.access_token}})).status));
  for (const path of ['/mcp','/mcp/student']) {
    assert.ok([401,403].includes((await fetch(origin+path,{headers:{Authorization:'Bearer '+tokens.access_token}})).status));
  }
  const rotated=await json(await fetch(auth.token_endpoint,{method:'POST',body:new URLSearchParams({
    grant_type:'refresh_token',client_id:registration.client_id,refresh_token:tokens.refresh_token,resource,
  })}));
  await client.connect(new StreamableHTTPClientTransport(new URL(resource),{requestInit:{headers:{Authorization:'Bearer '+rotated.access_token}}}));
  await teacherPage.goto('/teacher');
  await teacherPage.getByRole('button',{name:'Открыть навигацию'}).click();
  await teacherPage.getByRole('link',{name:'Профиль',exact:true}).click();
  await teacherPage.getByRole('link',{name:'Интеграции',exact:true}).click();
  assert.equal(await teacherPage.getByLabel('Адрес MCP-сервера').inputValue(),resource);
  await teacherPage.getByText(/Выдан доступ: Practico Teacher QA/u).waitFor();
  await teacherPage.getByRole('tab',{name:'Codex',exact:true}).click();
  assert.match(await teacherPage.getByLabel('Команды подключения').inputValue(),/practico-teacher.*--scopes teaching:manage,courses:manage,offline_access/u);
  assert.equal(await teacherPage.locator('html').evaluate(root=>root.scrollWidth),320);
  if (process.env.DEMO_DIR) {
    await mkdir(process.env.DEMO_DIR,{recursive:true});
    await teacherPage.screenshot({path:join(process.env.DEMO_DIR,'teacher-integrations-mobile.png'),animations:'disabled'});
    await teacherPage.setViewportSize({width:1280,height:1000});
    await teacherPage.getByRole('tab',{name:'ChatGPT',exact:true}).click();
    await teacherPage.screenshot({path:join(process.env.DEMO_DIR,'teacher-integrations.png'),animations:'disabled'});
  }
  console.log('Teacher OAuth discovery, scoped grant, refresh, account isolation and mobile integrations passed');

  const {tools}=await client.listTools();
  assert.ok(tools.every(tool=>tool._meta.securitySchemes[0].scopes.includes(scope)));
  assert.equal(tools.find(tool=>tool.name==='cancel_consultation').annotations.destructiveHint,true);
  assert.equal((await result('get_nps_results')).total,0);
  assert.ok(!tools.some(tool=>tool.name==='save_nps_survey' || tool.name==='list_nps_surveys'));
  assert.ok(!tools.some(tool=>tool.name==='get_homework_file'));
  assert.deepEqual((await result('list_my_groups')).items.map(item=>item.assignmentId),[assignment]);
  assert.deepEqual((await result('list_managed_courses')).map(item=>item.id),[course]);
  const courseRelease={scope:'course',id:course};
  const initialRelease=await result('get_lesson_release_settings',courseRelease);
  assert.equal(initialRelease.mode,'all');
  const manual=await result('update_lesson_release_settings',{...courseRelease,revision:initialRelease.revision,mode:'manual',lessons:[{lessonId,manualOpen:true}]});
  await result('update_lesson_release_settings',{...courseRelease,revision:manual.revision,mode:'all'});
  const managerSettings=await result('get_course_modules',{courseId:course});
  assert.equal(managerSettings.lessons[0].id,lessonId);
  const cohort={courseId:course,assignmentId:otherAssignment};
  const access=await result('get_group_material_access',cohort);
  const cohortEdit=await result('set_group_material_access',{...cohort,revision:access.revision,changes:{notes:false}});
  assert.equal((await result('get_group_material_access',cohort)).lessons[0].effectiveNotes,false);
  await denied('set_group_material_access',{...cohort,revision:access.revision,changes:{quiz:false}});
  assert.equal((await result('get_group_material_access',{...cohort,assignmentId:assignment})).notes,true);
  await denied('get_course_modules',{courseId:randomUUID()});
  await denied('create_test',{assignmentId:otherAssignment,requestId:randomUUID(),draft:{title:'Вне назначенной группы'}});
  await result('set_group_consultation_access',{courseId:course,assignmentId:otherAssignment,enabled:false});
  await db.query('DELETE FROM course_managers WHERE teacher_id=$1 AND course_id=$2',[teacher,course]);
  await denied('get_course_modules',{courseId:course});
  await denied('get_group_material_access',cohort);
  await denied('set_group_material_access',{...cohort,revision:cohortEdit.revision,changes:{notes:true}});
  await denied('get_lesson_release_settings',courseRelease);
  await denied('get_lesson_release_settings',{scope:'group',id:otherAssignment});
  const ownRelease={scope:'group',id:assignment};
  const ownRules=await result('get_lesson_release_settings',ownRelease);
  const custom=await result('update_lesson_release_settings',{...ownRelease,revision:ownRules.revision,mode:'manual',lessons:[{lessonId,manualOpen:false}]});
  await result('update_lesson_release_settings',{...ownRelease,revision:custom.revision,mode:'inherit'});
  await denied('set_lesson_modules',{courseId:course,lessonId,notesEnabled:false,quizzesEnabled:false});
  const groupKey={assignmentId:assignment};
  assert.equal((await result('get_group',groupKey)).lessons[0].id,lessonId);
  const classDay=dayKey(new Date(Date.now()+3*86400000));
  const classZoom='https://zoom.us/j/12345678909';
  await writeMeeting(course,formOf({action:'save',assignment_id:assignment,teacher_id:teacher,lesson_id:lessonId,title:'Воркшоп преподавателя',
    starts_at:classDay+'T14:00',ends_at:classDay+'T15:00',zoom_url:classZoom}));
  const classes=await result('list_my_classes',groupKey);
  assert.equal(classes.total,1);
  assert.equal(classes.timeZone,'Europe/Moscow');
  assert.equal(classes.items[0].startsAt,classDay+'T14:00');
  assert.equal(classes.items[0].lesson,'Рабочий сценарий');
  assert.equal(classes.items[0].zoomUrl,classZoom);
  await db.query('UPDATE course_meetings SET zoom_url=$2 WHERE id=$1',[classes.items[0].meetingId,'https://zoom.us/my/'+encodeURIComponent('Анна')]);
  const [privateLink]=(await result('list_my_classes',groupKey)).items;
  assert.equal(privateLink.zoomUrl,null);
  assert.equal(privateLink.url,origin+'/teacher/schedule#meeting-'+privateLink.meetingId);
  await denied('list_my_classes',{assignmentId:otherAssignment});
  await denied('get_group',{assignmentId:otherAssignment});
  const [member]=(await result('list_group_students',groupKey)).items;
  assert.match(member.studentId,/^st_[0-9a-f]{24}$/u);
  assert.deepEqual(Object.keys(member).sort(),['comments','studentId']);
  assert.equal((await result('list_group_students',{...groupKey,query:'Анна'})).total,0);
  assert.equal((await result('list_group_students',{...groupKey,query:email(student)})).total,0);
  await denied('get_student_feedback',{...groupKey,studentId:peer});
  const feedback={...groupKey,studentId:member.studentId,requestId:randomUUID(),subject:'Рабочий сценарий',message:'Проверьте критерий завершения.'};
  const sent=await result('add_student_feedback',feedback);
  assert.equal((await result('add_student_feedback',feedback)).feedbackId,sent.feedbackId);
  const history=await result('get_student_feedback',{...groupKey,studentId:member.studentId});
  assert.equal(history.feedback.items[0].id,sent.feedbackId);
  assert.ok(!JSON.stringify(history).includes(feedback.message));
  await denied('add_student_feedback',{...feedback,assignmentId:otherAssignment,studentId:peer,requestId:randomUUID()});

  const {taskId}=await result('create_homework',{...groupKey,requestId:randomUUID(),title:'Проверка работы',instructions:'Составьте план.',lessonId});
  const taskKey={...groupKey,taskId};
  const initial=await result('get_homework',taskKey);
  assert.equal(initial.lessonId,lessonId);
  const update={...taskKey,title:initial.title,instructions:'Составьте план и критерий.',lessonId,revision:initial.revision};
  await result('update_homework',update);
  await denied('update_homework',update);
  const saved=await result('get_homework',taskKey);
  const general=await saveCourseHomework(course,formOf({request_id:randomUUID(),title:'Задание курса',instructions:'Общее условие.'}));
  assert.equal((await result('get_homework',{...groupKey,taskId:general})).canEdit,false);
  await denied('update_homework',{...update,taskId:general,revision:1});
  const upload=formOf({revision:saved.revision,answer:'Вложение с результатом.'});
  const bytes='Результат\n'.repeat(4000);
  upload.set('files',new File([bytes],'расчет.txt'));
  assert.equal(await submitHomework(student,assignment,taskId,upload),true);
  const mine=(await result('list_homework_submissions',{...taskKey,status:'pending'})).items[0];
  const work=await result('get_homework_submission',{...taskKey,submissionId:mine.submissionId});
  assert.equal(work.studentId,member.studentId);
  assert.equal(work.hasAnswer,true);
  assert.equal(mine.fileCount,1);
  assert.equal(work.fileCount,1);
  for (const field of ['files','name','answer','feedback','workUrl']) assert.ok(!(field in work));
  assert.ok(!JSON.stringify(work).includes(student));
  const fileId=randomUUID();
  const outdated=await call('get_homework_file',{...groupKey,fileId,offset:0}).catch(()=>null);
  assert.ok(!outdated || outdated.isError);
  const review={...taskKey,submissionId:mine.submissionId,decision:'revision'};
  await denied('review_homework',review);
  await result('review_homework',{...review,feedback:'Добавьте критерий.'});
  assert.equal(await submitHomework(student,assignment,taskId,formOf({revision:saved.revision,previous:mine.submissionId,answer:'Критерий добавлен.'})),true);
  const retry=(await result('list_homework_submissions',{...taskKey,status:'pending'})).items[0];
  await result('review_homework',{...taskKey,submissionId:retry.submissionId,decision:'accepted',feedback:'Работа принята.'});
  assert.equal((await result('list_homework_submissions',taskKey)).total,2);
  assert.equal((await result('list_homework',groupKey)).items.find(task=>task.taskId===taskId).pending,0);
  console.log('Teacher feedback, anonymous roster and protected homework attachments passed');

  const quiz=[
    {prompt:'Выберите один вариант',options:['Первый','Второй'],correct:'0'},
    {kind:'multiple',prompt:'Выберите два критерия',options:['Срок','Качество','Цена'],correctChoices:['0','1'],points:3},
    {kind:'boolean',prompt:'Результат проверяемый?',correct:'0'},
    {kind:'text',prompt:'Укажите единицу',accepted:['балл'],explanation:'Единица измерения.'},
  ];
  const preview=await result('preview_test',{...groupKey,quiz});
  assert.equal(preview.maximum,6);
  assert.ok(preview.questions.every(question=>!question.correctId && !question.accepted));
  const {testId}=await result('create_test',{...groupKey,requestId:randomUUID(),draft:{title:'Проверка навыков',quiz,attemptLimit:'2',showAnswers:false}});
  const testKey={...groupKey,testId};
  const draft=await result('get_test',testKey);
  const edit={...testKey,editToken:draft.editToken,changes:{passPercent:'80',introduction:'Решите четыре задачи.'}};
  await result('update_test',edit);
  await denied('update_test',edit);
  await denied('publish_test',{...testKey,editToken:draft.editToken});
  await denied('get_test',{assignmentId:otherAssignment,testId});
  const current=await result('get_test',testKey);
  await result('publish_test',{...testKey,editToken:current.editToken});
  assert.equal((await result('list_tests',groupKey)).items[0].version,1);
  const submission=randomUUID();
  const published=await takeTest(assignment,testId,student,submission);
  const answers=Object.fromEntries(published.questions.map(question=>[
    question.id,question.kind==='exact' ? 'балл' : question.kind==='multiple' ? question.options.slice(0,2).map(option=>option.id) : question.options[0].id,
  ]));
  const attemptId=await submitTest(student,assignment,testId,published.test.revision_id,submission,answers);
  assert.equal((await result('list_test_results',testKey)).items[0].score,6);
  const attempt=await result('get_test_result',{...testKey,attemptId});
  assert.equal(attempt.questions.length,4);
  assert.ok(attempt.questions.every(q=>!('submitted' in q)));
  assert.equal(attempt.studentId,member.studentId);
  assert.ok(!JSON.stringify(attempt).includes(student));
  assert.equal(attempt.passed,true);
  assert.equal(attempt.passPercent,80);
  assert.equal(attempt.timeZone,'Europe/Moscow');
  const written=await result('create_test',{...groupKey,requestId:randomUUID(),draft:{title:'Письменная работа',quiz:[{kind:'long',prompt:'Обоснуйте решение',points:3}]}});
  const writtenKey={...groupKey,testId:written.testId};
  const savedWritten=await result('get_test',writtenKey);
  await result('publish_test',{...writtenKey,editToken:savedWritten.editToken});
  const delivery=randomUUID();
  const page=await takeTest(assignment,written.testId,student,delivery);
  const secretAnswer='Мой личный ответ для преподавателя';
  const question=page.questions[0];
  const submitted=await submitTest(student,assignment,written.testId,page.test.revision_id,delivery,{[question.id]:secretAnswer});
  const key={...groupKey,kind:'test',attemptId:submitted};
  assert.ok((await result('list_written_reviews',groupKey)).items.some(row=>row.attemptId===submitted));
  const info=await result('get_written_review',key);
  assert.equal(info.questions[0].maximum,3);
  assert.equal(info.score,null);
  assert.ok(!JSON.stringify(info).includes(secretAnswer));
  assert.ok(!JSON.stringify(info).includes(student));
  await denied('get_written_review',{...key,assignmentId:otherAssignment});
  const marks=[{id:question.id,points:2,comment:'Есть аргументы.'}];
  await result('grade_written_review',{...key,marks});
  assert.equal((await result('get_written_review',key)).score,2);
  await denied('grade_written_review',{...key,marks});
  assert.equal((await result('list_written_reviews',{...groupKey,status:'reviewed'})).items[0].attemptId,submitted);
  console.log('Teacher test preview, legacy autograding and private written reviews passed');

  const date=dayKey(new Date(Date.now()+4*86400000));
  const schedule={...groupKey,durationMinutes:30,windows:[{date,from:'10:00',until:'11:00'}]};
  const slotPreview=await result('preview_consultation_slots',schedule);
  assert.equal(slotPreview.items[0].startsAt,date+'T10:00');
  assert.equal(slotPreview.total,2);
  const zoomUrl='https://zoom.us/my/practico-teacher-qa';
  assert.equal((await result('open_consultation_slots',{...schedule,zoomUrl})).opened,2);
  await denied('open_consultation_slots',schedule);
  const foreignSlot=randomUUID();
  await db.query(`INSERT INTO consultation_slots(id,group_id,host_id,starts_at,ends_at)
    SELECT $1,$2,id,$4::timestamptz,$4::timestamptz+interval '30 minutes' FROM "user" WHERE email=$3`,
    [foreignSlot,group,process.env.ADMIN_EMAIL,date+'T12:00:00+03:00']);
  await denied('close_consultation_slot',{...groupKey,slotId:foreignSlot});
  const opened=(await result('list_consultation_slots',groupKey)).items;
  assert.equal(opened.length,2);
  assert.ok(opened.every(s=>!('participant' in s)));
  const [{slotId},{slotId:freeId}]=opened;
  assert.equal((await db.query('SELECT zoom_url FROM consultation_slots WHERE id=$1',[slotId])).rows[0].zoom_url,zoomUrl);
  const bookingId=await changeBooking(student,assignment,formOf({action:'book',slot_id:slotId,request_id:randomUUID()}));
  assert.equal((await result('list_consultation_slots',groupKey)).items[0].bookingId,bookingId);
  await denied('close_consultation_slot',{...groupKey,slotId});
  await denied('cancel_consultation',{...groupKey,slotId,bookingId:randomUUID(),confirmed:true});
  await result('close_consultation_slot',{...groupKey,slotId:freeId});
  await result('cancel_consultation',{...groupKey,slotId,bookingId,confirmed:true});
  assert.equal((await result('list_consultation_slots',{...groupKey,period:'past'})).total,2);
  assert.ok((await db.query('SELECT cancelled_at FROM consultation_bookings WHERE id=$1',[bookingId])).rows[0].cancelled_at);
  await denied('preview_consultation_slots',{...schedule,assignmentId:otherAssignment});
  const colleague=randomUUID(), manager=randomUUID();
  await transaction(async connection=>{
    for (const [id,role,label] of [[colleague,'teacher','Ведущий Б'],[manager,'admin','Администратор опросов']]) {
      await connection.query('INSERT INTO "user"(id,name,email,role,"emailVerified",activated_at) VALUES ($1,$2,$3,$4,true,now())',[id,label,email(id),role]);
      await setCredential(connection,id,hash);
    }
    await connection.query('INSERT INTO teaching_assignments(teacher_id,assignment_id) VALUES ($1,$2)',[colleague,assignment]);
    await connection.query('INSERT INTO group_memberships(group_id,user_id) VALUES ($1,$2)',[group,peer]);
  });
  async function connectRole(id,target,scopes,path) {
    const page=await browser.newPage({baseURL:origin});
    await signIn(page,id,path);
    const grant=await authorize(page,true,target,scopes);
    await page.close();
    const c=new Client({name:'nps-access-check',version:'1.0.0'});
    await c.connect(new StreamableHTTPClientTransport(new URL(target),{requestInit:{headers:{Authorization:'Bearer '+grant.access_token}}}));
    return c;
  }
  const adminClient=await connectRole(manager,origin+'/mcp','content:write courses:manage platform:manage mail:write','/admin');
  const peerClient=await connectRole(colleague,resource,scope,'/teacher');
  async function mcp(c,name,args) {
    const reply=await c.callTool({name,arguments:args});
    assert.ok(!reply.isError,name);
    return JSON.parse(reply.content[0].text);
  }
  const learnerClient=await connectRole(student,origin+'/mcp/student','study:read','/courses');
  try {
    await checkPlatformMcp({admin:adminClient,teacher:client,student:learnerClient,groupId:group,courseId:course,
      assignmentId:assignment,otherAssignment,teacherId:teacher,taskId,testId});
  } finally {await learnerClient.close();}
  const surveyId=randomUUID();
  const config={surveyId,courseId:course,lessonId:null,assignmentId:assignment,revision:0,title:'Проверка опроса',
    question:'Порекомендуете курс?',lowLabel:'Нет',highLabel:'Да',commentMode:'optional',commentPrompt:'Почему?',isOpen:false};
  try {
    assert.equal((await mcp(adminClient,'save_nps_survey',config)).surveyId,surveyId);
    const [created]=await mcp(adminClient,'list_nps_surveys',{courseId:course});
    assert.equal(created.is_open,false);
    await mcp(adminClient,'save_nps_survey',{...config,revision:created.revision,isOpen:true});
    const bad='Контакт Анна Участник, privacy-qa@example.test, +7 (999) 111-22-33';
    for(const [who,host,score,reason] of [[student,teacher,10,'practice'],[peer,colleague,6,'pace']]) {
      assert.equal(await answerSurvey(who,assignment,surveyId,formOf({revision:2,score,reason,teacher_id:host,comment:bad})),true);
    }
    await db.query('UPDATE nps_responses SET display_name=$1 WHERE survey_id=$2',['Старая подпись',surveyId]);
    for(const [c,expected,nps] of [[adminClient,[6,10],0],[client,[10],100],[peerClient,[6],-100]]) {
      const report=await mcp(c,'get_nps_results',{surveyId});
      assert.deepEqual(report.items.map(row=>row.score).sort((a,b)=>a-b),expected);
      assert.equal(report.total,expected.length);
      assert.equal(report.nps,nps);
      assert.equal(report.nextPage,null);
      for(const row of report.items) {
        assert.equal(row.hasComment,true);
        assert.equal(row.reason,row.score===10?'practice':'pace');
        assert.deepEqual(Object.keys(row).sort(),['assignmentId','courseId','hasComment','reason','score','surveyId','teacherId']);
      }
      const out=JSON.stringify(report);
      for(const value of ['Анна','privacy-qa','+7 (999)','Старая подпись',student,peer]) assert.ok(!out.includes(value));
    }
    assert.equal((await client.callTool({name:'get_nps_results',arguments:{surveyId,teacherId:colleague}})).isError,true);
    await mcp(adminClient,'save_nps_survey',{...config,revision:2,isOpen:false});
    await db.query('DELETE FROM teaching_assignments WHERE teacher_id=$1 AND assignment_id=$2',[colleague,assignment]);
    assert.equal((await mcp(peerClient,'get_nps_results',{surveyId})).total,0);
    console.log('MCP NPS: admin created, opened and closed survey; same-group responses: admin=2, teacher A=1, teacher B=1, revoked teacher=0. Privacy checks passed.');
  } finally {
    await Promise.all([adminClient.close(),peerClient.close()]);
  }
  await db.query('DELETE FROM teaching_assignments WHERE teacher_id=$1 AND assignment_id=$2',[teacher,assignment]);
  assert.deepEqual((await result('list_my_groups')).items,[]);
  assert.deepEqual((await result('list_my_classes')).items,[]);
  await denied('get_homework',taskKey);
  await denied('get_student_feedback',{...groupKey,studentId:member.studentId});
  await denied('create_homework',{...groupKey,requestId:randomUUID(),title:'Нет доступа',instructions:'Нет доступа.'});
  await db.query("UPDATE \"user\" SET role='student' WHERE id=$1",[teacher]);
  assert.equal((await fetch(resource,{headers:{Authorization:'Bearer '+rotated.access_token}})).status,403);
  console.log('Teacher consultation lifecycle and immediate assignment and role revocation passed');
} finally {
  await client.close();
  await browser.close();
  await new Promise(resolve=>callback.close(resolve));
  await db.end();
}
