import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

async function invoke(client,name,args={}) {
  const response=await client.callTool({name,arguments:args});
  assert.ok(!response.isError,name+' '+response.content[0]?.text);
  return JSON.parse(response.content[0].text);
}

export async function checkPlatformMcp({admin,teacher,student,groupId,courseId,assignmentId,otherAssignment,teacherId,taskId,testId}) {
  const run=(name,args)=>invoke(admin,name,args);
  const study=(name,args)=>invoke(student,name,args);
  const unavailable=async(client,name,args)=>{
    let response;
    try {response=await client.callTool({name,arguments:args});}
    catch (error) {assert.match(error.message,/unknown tool|tool.*not found|not registered/iu);return;}
    assert.equal(response.isError,true,name);
  };
  const names=async client=>(await client.listTools()).tools.map(t=>t.name);
  assert.ok((await names(admin)).includes('send_mail'));
  for (const client of [teacher,student]) {
    assert.ok(!(await names(client)).includes('publish_course'));
    await unavailable(client,'publish_course',{courseId,confirmed:true});
    await unavailable(client,'list_team',{});
  }
  assert.deepEqual((await names(student)).sort(),[
    'get_course_outline','get_my_homework','get_my_test_results','list_course_activities','list_course_meetings',
    'list_my_consultations','list_my_courses','read_lesson_material','search_course_materials',
  ]);
  for (const name of ['review_homework','publish_test','update_lesson_release_settings','get_nps_results']) await unavailable(student,name,{});
  const integrations=await run('get_admin_integrations');
  assert.ok(Array.isArray(integrations.clients));
  assert.deepEqual(Object.keys(integrations.calendar).sort(),['configured','connected','needsReconnect']);
  assert.equal((await run('disconnect_my_calendar',{confirmed:true})).connected,false);
  const own={assignmentId};
  const activities=await study('list_course_activities',own);
  assert.ok(activities.homework.some(t=>t.taskId===taskId));
  assert.ok(activities.tests.some(t=>t.testId===testId));
  const missing=await study('list_course_activities',{...own,query:'missing-'+randomUUID()});
  assert.deepEqual([missing.homework,missing.tests,missing.surveys],[[],[],[]]);
  const task=await study('get_my_homework',{...own,taskId});
  assert.ok(task.attempts.some(a=>a.status==='accepted'));
  const attempts=await study('get_my_test_results',{...own,testId});
  assert.ok(attempts.length>0 && attempts[0].url.includes('?result='));
  assert.ok(!JSON.stringify([activities,task,attempts]).includes('Вложение с результатом.'));
  for (const [name,args] of [['list_course_activities',{}],['get_my_homework',{taskId}],['get_my_test_results',{testId}],['list_my_consultations',{}]]) {
    await unavailable(student,name,{assignmentId:otherAssignment,...args});
  }
  assert.ok(Array.isArray((await study('list_my_consultations',own)).available));
  const page=await run('get_group',{groupId});
  assert.ok(page.members.length>0);
  assert.ok(!JSON.stringify(page.members).match(/@|Анна|Участник/iu));
  const member={groupId,studentRef:page.members[0].studentRef};
  assert.match(member.studentRef,/^st_[0-9a-f]{24}$/u);
  await run('set_consultation_limit',{...member,limit:3});
  assert.ok((await run('get_group',{groupId})).members.some(m=>m.studentRef===member.studentRef && m.consultationLimit===3));
  const progress=await run('get_participant_progress',member);
  assert.ok(Array.isArray(progress.courses));
  const group=await run('create_group',{title:'Smoke MCP '+randomUUID()});
  assert.ok((await run('list_groups',{query:'Smoke MCP'})).some(g=>g.groupId===group.groupId));
  const created=await run('create_course',{title:'Smoke MCP '+randomUUID()});
  const fresh={courseId:created.courseId};
  const lesson=await run('create_lesson',{...fresh,title:'Урок проверки',notes:{format:'markdown',content:'Проверяем публикацию.'}});
  await unavailable(admin,'publish_lesson',{...fresh,lessonId:lesson.lessonId,editToken:randomUUID(),confirmed:true});
  await run('publish_lesson',{...fresh,lessonId:lesson.lessonId,editToken:lesson.editToken,confirmed:true});
  await run('publish_course',{...fresh,confirmed:true});
  const {id:assignment}=await run('assign_course',{...group,...fresh});
  await run('activate_assignment',{...group,assignmentId:assignment,confirmed:true});
  await run('set_teacher_assignment',{assignmentId:assignment,teacherId,enabled:true,confirmed:true});
  assert.ok((await run('list_team')).find(t=>t.id===teacherId).assignments.includes(assignment));
  await run('set_course_manager',{...fresh,teacherId,enabled:true,confirmed:true});
  const meeting={...fresh,assignmentId:assignment,lessonId:lesson.lessonId,teacherId,title:'Встреча Smoke',startsAt:'2033-06-01T12:00',endsAt:'2033-06-01T13:00',zoomUrl:'https://zoom.us/j/12345678909'};
  await run('save_meeting',meeting);
  const {meetings,timeZone}=await run('get_group_schedule',{assignmentId:assignment});
  assert.equal(timeZone,'Europe/Moscow');
  await run('set_group_schedule_timezone',{...fresh,assignmentId:assignment,previousTimeZone:timeZone,timeZone:'Asia/Jerusalem'});
  await unavailable(admin,'save_meeting',{...meeting,meetingId:meetings[0].id,timeZone});
  await run('save_meeting',{...meeting,meetingId:meetings[0].id,timeZone:'Asia/Jerusalem'});
  assert.equal((await run('get_group_schedule',{assignmentId:assignment})).timeZone,'Asia/Jerusalem');
  assert.equal(meetings[0].teacher_id,teacherId);
  await run('cancel_meeting',{...fresh,assignmentId:assignment,meetingId:meetings[0].id,confirmed:true});
  const homework={...fresh,taskId:randomUUID(),revision:0,assignmentId:null,lessonId:lesson.lessonId,title:'Условие',instructions:'Составьте план.'};
  await run('save_course_homework',homework);
  const [saved]=await run('list_course_homework',fresh);
  assert.equal(saved.id,homework.taskId);
  await run('save_course_homework',{...homework,revision:saved.revision,title:'Новое условие'});
  await unavailable(admin,'save_course_homework',{...homework,revision:saved.revision,title:'Устаревшее условие'});
  await run('set_group_homework_access',{...fresh,assignmentId:assignment,mode:'on'});
  const added=await run('enroll_existing_participant',{...member,targetGroupId:group.groupId,limit:2,confirmed:true});
  assert.notEqual(added.studentRef,member.studentRef);
  await unavailable(admin,'get_participant_progress',{...group,studentRef:member.studentRef});
  const template=await run('create_mail_template',{subject:'Проверка очереди',body:'Тестовое сообщение.',format:'text'});
  const mail={templateId:template.id,audience:{mode:'people',people:[{...group,studentRef:added.studentRef}]}};
  const preview=await run('preview_mail_dispatch',mail);
  assert.equal(preview.count,1);assert.ok(!JSON.stringify(preview).includes('@'));
  const send={...mail,requestId:randomUUID(),version:preview.version,confirmed:true};
  assert.equal((await run('send_mail',send)).queued,true);
  await run('send_mail',send);
  const history=await run('list_mail_history');
  const sent=history.filter(item=>item.subject==='Проверка очереди');
  assert.equal(sent.length,1);
  assert.equal(sent[0].total,1);
  assert.ok(history.every(item=>!Object.hasOwn(item,'recipient') && !JSON.stringify(item).includes('@')));
  await run('delete_mail_template',{id:template.id,revision:template.revision,confirmed:true});
  const deletion={target:{kind:'course',id:created.courseId}};
  const previewDelete=await run('preview_deletion',deletion);
  assert.equal((await run('confirm_deletion',{...deletion,stamp:'0'.repeat(64),confirmed:true})).state,'changed');
  assert.equal((await run('confirm_deletion',{...deletion,stamp:previewDelete.stamp,confirmed:true})).state,'deleted');
  assert.ok(!(await run('list_courses')).some(c=>c.id===created.courseId));
  console.log('MCP admin publication, enrollment, teaching, scheduling, mail, deletion and student read-only activities passed');
}
