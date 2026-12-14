import { URLSearchParams } from 'node:url';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { db, transaction } from '../src/server/db.ts';
import { passwordHash, setCredential } from '../src/server/auth.ts';

const origin = process.env.APP_ORIGIN;
assert.ok(['localhost','127.0.0.1'].includes(new URL(origin).hostname));
assert.ok(['localhost','127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname));
const resource = origin + '/mcp';
const callbackServer = createServer((_request, response) => {
  response.writeHead(200, {'content-type':'text/plain', 'cache-control':'no-store'});
  response.end('OAuth callback received');
});
await new Promise((resolve,reject) => {
  callbackServer.once('error',reject);
  callbackServer.listen(0,'127.0.0.1',resolve);
});
const redirect = 'http://127.0.0.1:' + callbackServer.address().port + '/callback';
const password = randomBytes(24).toString('base64url');
const id = randomUUID();
const email = id + '@practico.test';
const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
const page = await browser.newPage();
page.setDefaultTimeout(10000);
await page.route(/youtube(?:-nocookie)?\.com/, route => route.abort());
const client = new Client({name:'practico-integration',version:'1.0.0'});

async function read(response) {
  const body = await response.json();
  assert.ok(response.ok, body.error_description || body.error || 'OAuth request failed: ' + response.status);
  return body;
}
try {
  const challenge = await fetch(resource,{method:'POST'});
  assert.equal(challenge.status,401);
  const discoveryUrl = challenge.headers.get('www-authenticate').match(/resource_metadata="([^"]+)"/)[1];
  const metadata = await read(await fetch(discoveryUrl));
  assert.equal(metadata.resource,resource);
  const issuer = new URL(metadata.authorization_servers[0]);
  const server = await read(await fetch(issuer.origin + '/.well-known/oauth-authorization-server' + issuer.pathname));
  assert.equal(server.issuer,issuer.href);
  assert.ok(server.code_challenge_methods_supported.includes('S256'));
  const registration = await read(await fetch(server.registration_endpoint,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({client_name:'Проверка Practico', redirect_uris:[redirect], grant_types:['authorization_code','refresh_token'],
      response_types:['code'], scope:'content:write mail:write appearance:write courses:manage offline_access', token_endpoint_auth_method:'none'})}));
  const webClient = await read(await fetch(server.registration_endpoint,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({client_name:'Проверка веб-клиента', redirect_uris:['https://chatgpt.com/connector_platform_oauth_redirect'],
      token_endpoint_auth_method:'client_secret_post',grant_types:['authorization_code','refresh_token'],response_types:['code']})}));
  assert.ok(webClient.client_id && webClient.client_secret);
  console.log('Discovery, authentication challenge and public client registration passed');
  await transaction(async connection => {
    await connection.query('INSERT INTO "user" (id,name,email,role,"emailVerified",activated_at) VALUES ($1,$2,$3,$4,true,now())',
      [id,'MCP QA',email,'admin']);
    await setCredential(connection,id,await passwordHash(password));
  });

  async function authorize(decision, login, scope='content:write offline_access', {target=resource,clientId=registration.client_id,account=email,allowsAppearance=true}={}) {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomUUID();
    const params = new URLSearchParams({client_id:clientId, redirect_uri:redirect, resource:target,
      response_type:'code',scope,prompt:'consent',state,code_challenge_method:'S256',
      code_challenge:createHash('sha256').update(verifier).digest('base64url')});
    await page.goto(server.authorization_endpoint + '?' + params);
    if (login) {
      await page.getByLabel('Email',{exact:true}).fill(account);
      await page.getByLabel('Пароль',{exact:true}).fill(password);
      await page.getByRole('button',{name:'Войти',exact:true}).click();
    }
    await page.getByRole('heading',{name:'Доступ к материалам'}).waitFor();
    if (decision === 'forbidden') {
      assert.equal(await page.getByRole('button',{name:'Разрешить доступ'}).count(),0);
      return;
    }
    if (scope.includes('appearance:write')) {
      const visible = await page.getByText(/Приложение сможет менять оформление/).isVisible();
      assert.equal(visible,allowsAppearance);
    }
    await page.getByRole('button',{name:decision === 'allow' ? 'Разрешить доступ' : 'Отказать'}).click();
    await page.waitForURL(redirect + '**');
    const callback = new URL(page.url());
    assert.equal(callback.searchParams.get('state'),state);
    if (decision === 'deny') assert.equal(callback.searchParams.get('error'),'access_denied');
    return {code:callback.searchParams.get('code'),verifier};
  }
  const exchange = (grant) => fetch(server.token_endpoint,{method:'POST',
    body:new URLSearchParams({client_id:registration.client_id,resource,...grant})});
  await authorize('deny',true);
  const grant = await authorize('allow',false);
  const codeRequest = {grant_type:'authorization_code',redirect_uri:redirect,code:grant.code,code_verifier:grant.verifier};
  const tokens = await read(await exchange(codeRequest));
  assert.ok(tokens.access_token && tokens.refresh_token);
  const refreshed = await read(await exchange({grant_type:'refresh_token', refresh_token:tokens.refresh_token}));
  assert.ok(refreshed.access_token && refreshed.refresh_token);
  const otherGrant = await authorize('allow',false);
  const wrongProof = await exchange({...codeRequest,code:otherGrant.code,code_verifier:randomBytes(32).toString('base64url')});
  assert.equal(wrongProof.ok,false);
  console.log('Browser login, explicit consent, refusal, S256 token exchange and refresh passed');

  await client.connect(new StreamableHTTPClientTransport(new URL(resource),{
    requestInit:{headers:{Authorization:'Bearer ' + refreshed.access_token}},
  }));
  assert.match(client.getInstructions(),/get_authoring_guide/);
  const {tools} = await client.listTools();
  assert.deepEqual(tools.map(tool=>tool.name).sort(),['create_course','create_lesson','get_admin_capabilities','get_authoring_guide','get_lesson','get_nps_results',
    'list_courses','list_lessons','list_nps_surveys','save_nps_survey','update_lesson']);
  assert.ok(!tools.some(t=>t.name==='list_team' || t.name==='publish_lesson'));
  const platformGrant=await client.callTool({name:'get_admin_capabilities',arguments:{}});
  assert.equal(platformGrant.isError,true);
  assert.match(platformGrant._meta['mcp/www_authenticate'][0],/platform:manage/u);
  const stepUp=await client.callTool({name:'get_nps_results',arguments:{}});
  assert.equal(stepUp.isError,true);
  assert.match(stepUp._meta['mcp/www_authenticate'][0],/insufficient_scope.*error_description/u);
  assert.match(stepUp._meta['mcp/www_authenticate'][0],/scope="content:write courses:manage"/u);
  assert.equal(tools.find(tool => tool.name === 'get_authoring_guide').annotations.readOnlyHint,true);
  for (const name of ['create_lesson','update_lesson']) {
    assert.match(tools.find(tool => tool.name === name).description,/get_authoring_guide/);
  }
  const call = (name,args) => client.callTool({name,arguments:args});
  async function data(name,args) {
    const reply = await call(name,args);
    assert.ok(!reply.isError,reply.content[0].text);
    return JSON.parse(reply.content[0].text);
  }
  const guide = await data('get_authoring_guide',{});
  assert.equal(guide.notes.markdown.maxLength,40000);
  assert.equal(guide.notes.html.maxLength,160000);
  const {courseId,status} = await data('create_course',{title:'Проверка MCP'});
  assert.equal(status,'draft');
  assert.ok((await data('list_courses',{})).some(row => row.id === courseId));
  const created = await data('create_lesson',{courseId,title:'Первый урок',video:'https://youtu.be/dQw4w9WgXcQ',
    notes:{format:'markdown',content:'# Практика'},quiz:[{prompt:'Сколько?',options:['Один','Два'],correctIndex:1}]});
  const {lessonId,previewUrl} = created;
  assert.equal(created.status,'draft');
  assert.equal((await data('list_lessons',{courseId}))[0].id,lessonId);
  const key = {courseId,lessonId};
  const draft = await data('get_lesson',key);
  assert.equal(draft.editToken,created.editToken);
  for (const format of ['markdown','html']) {
    const tooLong = {format,content:'а'.repeat(guide.notes[format].maxLength + 1)};
    assert.ok((await call('update_lesson',{...key,editToken:draft.editToken,changes:{notes:tooLong}})).isError);
  }
  const notes = {format:'html',content:guide.notes.html.template.replace('Тема занятия','План эксперимента')};
  const saved = await data('update_lesson',{...key,editToken:draft.editToken,changes:{notes}});
  const edited = await data('get_lesson',key);
  assert.deepEqual(edited.notes,notes);
  assert.equal(edited.editToken,saved.editToken);
  assert.notEqual(saved.editToken,created.editToken);
  assert.equal(edited.video,draft.video);
  assert.deepEqual(edited.quiz,draft.quiz);
  assert.equal(edited.publishedVersion,null);
  const stale = await call('update_lesson',{...key,editToken:draft.editToken,changes:{title:'Устаревшее изменение'}});
  assert.equal(stale.isError,true);
  assert.equal((await data('get_lesson',key)).title,draft.title);
  const badQuiz = await call('update_lesson',{...key,editToken:edited.editToken,changes:{quiz:[{prompt:'?',options:['a','b'],correctIndex:2}]}});
  assert.ok(badQuiz.isError);
  assert.equal((await page.goto(previewUrl)).status(),200);
  await page.getByRole('heading',{name:'Первый урок',exact:true}).first().waitFor();
  const handout = page.frameLocator('iframe[title="HTML-конспект"]');
  await handout.getByRole('heading',{name:'План эксперимента'}).waitFor();
  const panelColor = await handout.locator('aside').evaluate(node => node.ownerDocument.defaultView.getComputedStyle(node).backgroundColor);
  assert.equal(panelColor,'rgb(233, 241, 252)');
  await handout.getByText('Проверить себя',{exact:true}).click();
  assert.ok(await handout.getByText('Разбор решения.').isVisible());
  console.log('MCP guide discovery, format limits, draft readback, styled HTML preview, quiz, video and edit conflict passed');
  await page.getByRole('button',{name:'Одобрить и опубликовать'}).click();
  const published = await data('get_lesson',key);
  assert.equal(published.publishedVersion,1);
  assert.equal(published.previewUrl,null);
  const advanced = [
    {kind:'multiple',prompt:'Четные числа',options:['2','3','4'],correctIndices:[0,2],points:2},
    {kind:'boolean',prompt:'Равны ли два и три?',correctIndex:1},
    {kind:'text',prompt:'Столица России',accepted:['Москва','Город Москва'],points:3},
  ];
  const mixed = await data('update_lesson',{...key,editToken:published.editToken,changes:{quiz:advanced}});
  const mixedQuiz = (await data('get_lesson',key)).quiz;
  assert.deepEqual(mixedQuiz[0].correctIndices,advanced[0].correctIndices);
  assert.equal(mixedQuiz[1].correctIndex,1);
  assert.deepEqual(mixedQuiz[2].accepted,advanced[2].accepted);
  assert.equal(mixedQuiz[2].points,3);
  assert.equal((await page.goto(mixed.previewUrl+'?view=quiz')).status(),200);
  await page.getByRole('checkbox',{name:'4',exact:true}).waitFor();
  await page.getByRole('radio',{name:'Неверно',exact:true}).waitFor();
  await page.getByLabel('Ваш ответ',{exact:true}).waitFor();
  await data('update_lesson',{...key,editToken:mixed.editToken,changes:{quiz:[]}});
  const revision = await db.query('SELECT r.quiz FROM lesson_revisions r JOIN lessons l ON l.published_revision_id=r.id WHERE l.id=$1',[lessonId]);
  assert.equal(revision.rows[0].quiz.length,1);
  assert.equal((await data('get_lesson',key)).quiz.length,0);
  console.log('Human approval created revision 1; subsequent MCP quiz edit preserved the published revision');
  const mailGrant=await authorize('allow',false,'content:write mail:write offline_access');
  const mailTokens=await read(await exchange({...codeRequest,code:mailGrant.code,code_verifier:mailGrant.verifier}));
  const mailClient=new Client({name:'qa-mail',version:'1'});
  try {
    await mailClient.connect(new StreamableHTTPClientTransport(new URL(resource),{requestInit:{headers:{Authorization:'Bearer '+mailTokens.access_token}}}));
    const invoke=(name,args)=>mailClient.callTool({name,arguments:args});
    const copy={subject:'QA HTML',format:'html',body:'<p>{{имя}}</p>'};
    const template=JSON.parse((await invoke('create_mail_template',copy)).content[0].text);
    const updated={...copy,id:template.id,revision:template.revision,body:'<strong>{{email}}</strong>'};
    assert.ok(!(await invoke('update_mail_template',updated)).isError);
    assert.ok((await invoke('update_mail_template',updated)).isError);
    assert.equal(JSON.parse((await invoke('get_mail_template',{id:template.id})).content[0].text).body,updated.body);
    assert.ok(JSON.parse((await invoke('list_mail_templates',{})).content[0].text).some(t=>t.id===template.id));
  } finally { await mailClient.close(); }
  const groupA=randomUUID(), groupB=randomUUID(), assignmentA=randomUUID(), assignmentB=randomUUID();
  await transaction(async c=>{
    await c.query("INSERT INTO groups(id,name,timezone) VALUES($1,'Первая','Europe/Moscow'),($2,'Вторая','Europe/Moscow')",[groupA,groupB]);
    await c.query("INSERT INTO course_assignments(id,course_id,group_id,status) VALUES($1,$3,$4,'draft'),($2,$3,$5,'draft')",[assignmentA,assignmentB,courseId,groupA,groupB]);
  });
  const appearanceGrant=await authorize('allow',false,'content:write appearance:write courses:manage offline_access');
  const appearanceTokens=await read(await exchange({...codeRequest,code:appearanceGrant.code,code_verifier:appearanceGrant.verifier}));
  assert.ok(appearanceTokens.scope.split(' ').includes('appearance:write'));
  const appearanceClient=new Client({name:'qa-appearance',version:'1'});
  const {rows:[beforeAppearance]}=await db.query('SELECT config,revision FROM platform_appearance WHERE singleton');
  try {
    await appearanceClient.connect(new StreamableHTTPClientTransport(new URL(resource),{requestInit:{headers:{Authorization:'Bearer '+appearanceTokens.access_token}}}));
    assert.match(appearanceClient.getInstructions(),/get_appearance/);
    const tools=(await appearanceClient.listTools()).tools;
    assert.ok(tools.some(tool=>tool.name==='update_platform_appearance' && tool._meta?.securitySchemes[0].scopes.includes('appearance:write')));
    assert.ok(!tools.some(tool=>tool.name==='update_mail_template'));
    const invoke=(name,args)=>appearanceClient.callTool({name,arguments:args});
    const result=async(name,args)=>{
      const reply=await invoke(name,args);
      assert.ok(!reply.isError,reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    };
    assert.ok(tools.some(tool=>tool.name==='get_course_modules' && tool._meta.securitySchemes[0].scopes.includes('courses:manage')));
    const surveyId=randomUUID();
    const config={courseId,surveyId,revision:0,lessonId,assignmentId:null,title:'Отзыв об уроке',question:'Порекомендуете урок?',lowLabel:'Нет',highLabel:'Да',
      commentMode:'optional',commentPrompt:'Почему?',named:false,isOpen:false};
    assert.equal((await result('save_nps_survey',config)).surveyId,surveyId);
    const savedSurvey=(await result('list_nps_surveys',{courseId})).find(s=>s.id===surveyId);
    assert.equal(savedSurvey.lesson_id,lessonId);
    assert.equal(savedSurvey.is_open,false);
    assert.equal((await result('get_nps_results',{surveyId})).nps,null);
    const initial=await result('get_course_modules',{courseId});
    assert.ok(initial.lessons.some(lesson=>lesson.id===lessonId && lesson.notes_enabled));
    const releaseTarget={scope:'course',id:courseId};
    const release=await result('get_lesson_release_settings',releaseTarget);
    assert.equal(release.mode,'all');
    const updated=await result('update_lesson_release_settings',{...releaseTarget,revision:release.revision,mode:'scheduled',lessons:[{lessonId,opensAt:'2032-02-01T12:00:00+03:00'}]});
    assert.equal((await result('get_lesson_release_settings',releaseTarget)).lessons.find(x=>x.lessonId===lessonId).opensAt,'2032-02-01T09:00:00.000Z');
    await result('update_lesson_release_settings',{...releaseTarget,revision:updated.revision,mode:'all'});
    const hidden=await result('update_course_modules',{courseId,snapshot:initial.snapshot,changes:{notes_enabled:false}});
    assert.equal(hidden.modules.notes_enabled,false);
    assert.equal(hidden.modules.quizzes_enabled,true);
    assert.ok((await invoke('update_course_modules',{courseId,snapshot:initial.snapshot,changes:{tests_enabled:false}})).isError);
    await result('update_course_modules',{courseId,snapshot:hidden.snapshot,changes:{notes_enabled:true}});
    for (const enabled of [false,true]) {
      await result('set_lesson_modules',{...key,notesEnabled:true,quizzesEnabled:enabled});
      assert.equal((await result('get_course_modules',{courseId})).lessons.find(lesson=>lesson.id===lessonId).quizzes_enabled,enabled);
    }
    const materialGroup={courseId,assignmentId:assignmentB};
    const {revision}=await result('get_group_material_access',materialGroup);
    await result('set_group_material_access',{...materialGroup,revision,changes:{notes:false,lessons:[{lessonId,notes:null,quiz:false}]}});
    const groupState=await result('get_group_material_access',materialGroup);
    assert.equal(groupState.lessons[0].effectiveNotes,false);
    assert.equal(groupState.lessons[0].effectiveQuiz,false);
    const options=await result('get_appearance_options',{});
    assert.equal(options.navigation.positions.right,'Справа');
    const personal=await result('get_admin_theme',{});
    assert.equal((await result('set_admin_theme',{change:{setting:'mode',value:'dark'}})).mode,'dark');
    assert.equal((await result('set_admin_theme',{change:{setting:'mode',value:personal.mode}})).mode,personal.mode);
    const base=await result('get_appearance',{});
    assert.deepEqual((await result('set_admin_theme',{change:{setting:'light',value:base.theme.themes.staff.light}})).light,base.theme.themes.staff.light);
    assert.deepEqual((await result('set_admin_theme',{change:{setting:'light',value:personal.light}})).light,personal.light);
    const changes={palette:{accent:'#096c56'},navigation:{
      position:'right',style:'solid',order:['program','calendar'],items:[{id:'calendar',label:'Расписание',icon:'clock'}],
    },studentHome:{progress:false}};
    const changed=await result('update_platform_appearance',{revision:base.revision,changes});
    assert.equal(changed.theme.palette.accent,'#096c56');
    assert.equal(changed.theme.palette.text,base.theme.palette.text);
    assert.deepEqual(changed.theme.navigation.items.slice(0,2).map(item=>item.id),['program','calendar']);
    assert.equal(changed.theme.navigation.items[1].label,'Расписание');
    assert.equal(changed.theme.studentHome.progress,false);
    assert.ok((await invoke('update_platform_appearance',{revision:base.revision,changes:{name:'Старая версия'}})).isError);
    assert.ok((await invoke('update_platform_appearance',{revision:changed.revision,changes:{palette:{text:'#ffffff'}}})).isError);
    assert.equal((await result('get_appearance',{})).revision,changed.revision);
    const themed=await result('update_platform_appearance',{revision:changed.revision,changes:{themes:{
      staff:{defaultMode:'dark',dark:{accent:'#c4a9ff'}},
    }}});
    assert.equal(themed.theme.themes.staff.defaultMode,'dark');
    assert.equal(themed.theme.themes.staff.dark.accent,'#c4a9ff');
    assert.deepEqual(themed.theme.themes.student,changed.theme.themes.student);
    assert.deepEqual(themed.theme.themes.staff.light,changed.theme.themes.staff.light);
    assert.equal((await page.goto(changed.settingsUrl)).status(),200);
    assert.equal(await page.getByLabel('Расположение меню').inputValue(),'right');
    const inherited=await result('get_appearance',{courseId});
    assert.equal(inherited.overrides.navigation,null);
    assert.equal(inherited.theme.navigation.position,'right');
    const customized=await result('update_course_appearance',{courseId,revision:inherited.revision,changes:{
      accent:'#17715c',navigation:{position:'drawer',items:[{id:'feedback',visible:false}]},studentHome:{progress:true},
    }});
    assert.equal(customized.theme.navigation.position,'drawer');
    assert.equal(customized.theme.studentHome.progress,true);
    const base64=(await readFile('public/brand/access-folds.webp')).toString('base64');
    const uploaded=await result('set_appearance_image',{courseId,revision:customized.revision,slot:'cover',base64});
    assert.equal(uploaded.theme.cover.mode,'image');
    assert.equal((await fetch(uploaded.coverImage)).status,404);
    assert.equal((await page.request.get(uploaded.coverImage)).status(),200);
    const removed=await result('set_appearance_image',{courseId,revision:uploaded.revision,slot:'cover',base64:null});
    assert.equal(removed.coverImage,null);
    const reset=await result('update_course_appearance',{courseId,revision:removed.revision,changes:{accent:null,cover:null,navigation:null,studentHome:null}});
    assert.equal(reset.theme.navigation.position,'right');
    assert.equal(reset.theme.studentHome.progress,false);
    await db.query('UPDATE "user" SET role=$2 WHERE id=$1',[id,'editor']);
    assert.ok(!(await appearanceClient.listTools()).tools.some(tool=>tool.name==='update_platform_appearance'));
  } finally {
    await appearanceClient.close();
    await db.query('UPDATE platform_appearance SET config=$1,revision=$2 WHERE singleton',[JSON.stringify(beforeAppearance.config),beforeAppearance.revision]);
  }
  console.log('Admin appearance scope, partial changes, revisions, course inheritance, private cover and live role check passed');
  const editorGrant = await authorize('allow',false,'content:write mail:write appearance:write courses:manage offline_access',{allowsAppearance:false});
  const editorTokens = await read(await exchange({...codeRequest,code:editorGrant.code,code_verifier:editorGrant.verifier}));
  assert.ok(!editorTokens.scope.split(' ').includes('appearance:write'));
  assert.ok(!editorTokens.scope.split(' ').includes('courses:manage'));
  const editorClient = new Client({name:'practico-editor',version:'1.0.0'});
  try {
    await editorClient.connect(new StreamableHTTPClientTransport(new URL(resource),{
      requestInit:{headers:{Authorization:'Bearer '+editorTokens.access_token}},
    }));
    assert.ok(!(await editorClient.listTools()).tools.some(t=>t.name==='update_mail_template' || t.name.includes('nps')));
    const reply=await editorClient.callTool({name:'create_lesson',arguments:{courseId,title:'Черновик редактора'}});
    assert.ok(!reply.isError);
    const created=JSON.parse(reply.content[0].text);
    assert.equal((await page.goto(created.previewUrl)).status(),200);
    assert.equal(await page.getByRole('button',{name:'Одобрить и опубликовать'}).count(),0);
    assert.equal((await page.request.post(created.previewUrl,{headers:{origin},form:{action:'approve',edit_token:created.editToken}})).status(),404);
  } finally { await editorClient.close(); }
  console.log('Personal editor OAuth grant, MCP draft, preview and administrator-only approval passed');
  await db.query('UPDATE "user" SET role=$2 WHERE id=$1',[id,'student']);
  assert.equal((await fetch(resource,{headers:{Authorization:'Bearer ' + refreshed.access_token}})).status,403);
  await authorize('forbidden',false);
  console.log('Staff resource denied after role change');
  const study=resource+'/student';
  const studyChallenge=await fetch(study,{method:'POST'});
  assert.equal(studyChallenge.status,401);
  const studyMetadata=await read(await fetch(studyChallenge.headers.get('www-authenticate').match(/resource_metadata="([^"]+)"/)[1]));
  assert.equal(studyMetadata.resource,study);
  assert.deepEqual(studyMetadata.scopes_supported,['study:read']);
  assert.deepEqual(metadata.scopes_supported,['content:write','mail:write','appearance:write','courses:manage','platform:manage']);
  const studyRegistration=await read(await fetch(server.registration_endpoint,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({client_name:'Учебный чат',redirect_uris:[redirect],grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'})}));
  const studentGrant=async(login=false,account=email)=>{
    const allowed=await authorize('allow',login,'study:read offline_access',{target:study,clientId:studyRegistration.client_id,account});
    return read(await fetch(server.token_endpoint,{method:'POST',body:new URLSearchParams({grant_type:'authorization_code',redirect_uri:redirect,
      code:allowed.code,code_verifier:allowed.verifier,resource:study,client_id:studyRegistration.client_id})}));
  };
  const tokensA=await studentGrant();
  assert.ok(tokensA.refresh_token);
  assert.deepEqual(tokensA.scope.split(' ').sort(),['offline_access','study:read']);
  assert.ok([401,403].includes((await fetch(resource,{headers:{Authorization:'Bearer '+tokensA.access_token}})).status));
  assert.ok([401,403].includes((await fetch(study,{headers:{Authorization:'Bearer '+refreshed.access_token}})).status));
  const studentB=randomUUID(), peer=randomUUID();
  const secondEmail=studentB+'@practico.test';
  await transaction(async c=>{
    await c.query(`INSERT INTO "user"(id,name,email,role,activated_at,"emailVerified") VALUES($1,'Другой участник',$2,'student',now(),true),($3,'Одногруппник',$4,'student',now(),true)`,[studentB,secondEmail,peer,peer+'@practico.test']);
    await setCredential(c,studentB,await passwordHash(password));
    await c.query("UPDATE courses SET status='published' WHERE id=$1",[courseId]);
    await c.query('INSERT INTO group_memberships(group_id,user_id,consultation_limit) VALUES($1,$2,1),($3,$4,0),($1,$5,1)',[groupA,id,groupB,studentB,peer]);
    await c.query("UPDATE course_assignments SET status='active' WHERE id=ANY($1::uuid[])",[[assignmentA,assignmentB]]);
    await c.query(`INSERT INTO course_meetings(assignment_id,lesson_id,lesson_course_id,title,starts_at,ends_at,zoom_url,cancelled_at)
       VALUES($1,$3,$4,'Воркшоп А',now()+interval '2 days',now()+interval '2 days 1 hour','https://zoom.us/j/12345678901',null),
             ($2,$3,$4,'Воркшоп Б',now()+interval '1 day',now()+interval '1 day 1 hour','https://zoom.us/j/12345678902',null),
             ($1,null,null,'Прошедшая встреча',now()-interval '2 days',now()-interval '2 days -1 hour','https://zoom.us/j/12345678903',null),
             ($1,null,null,'Отменено',now(),now()+interval '1 hour','https://zoom.us/j/12345678904',now())`,[assignmentA,assignmentB,lessonId,courseId]);
    const slots=await c.query(`INSERT INTO consultation_slots(group_id,host_id,starts_at,ends_at,zoom_url)
      VALUES ($1,$2,now()+interval '1 day',now()+interval '1 day 1 hour','https://zoom.us/j/12345678905'),
             ($1,$2,now()+interval '4 days',now()+interval '4 days 1 hour','https://zoom.us/j/12345678906') RETURNING id,zoom_url`,[groupA,id]);
    for (const slot of slots.rows) await c.query('INSERT INTO consultation_bookings(slot_id,group_id,user_id,request_id) VALUES($1,$2,$3,$4)',[slot.id,groupA,slot.zoom_url.endsWith('5')?id:peer,randomUUID()]);
  });
  const connectStudent=async token=>{
    const connection=new Client({name:'student-chat',version:'1'});
    await connection.connect(new StreamableHTTPClientTransport(new URL(study),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
    return connection;
  };
  const studentClient=await connectStudent(tokensA.access_token);
  const studentData=async(connection,name,args={})=>{
    const result=await connection.callTool({name,arguments:args});
    assert.ok(!result.isError,result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  try {
    const {tools}=await studentClient.listTools();
    assert.equal(tools.length,9);
    assert.ok(tools.every(t=>t.annotations.readOnlyHint));
    assert.deepEqual((await studentData(studentClient,'list_my_courses')).map(x=>x.assignmentId),[assignmentA]);
    const params={assignmentId:assignmentA};
    const outline=await studentData(studentClient,'get_course_outline',params);
    assert.deepEqual(outline.lessons.map(x=>x.lessonId),[lessonId]);
    const matches=await studentData(studentClient,'search_course_materials',{...params,query:'эксперимент'});
    assert.equal(matches[0].lessonId,lessonId);
    const material=await studentData(studentClient,'read_lesson_material',{...params,lessonId});
    assert.match(material.notes,/План эксперимента/);
    assert.doesNotMatch(JSON.stringify(material),/correctId|correctIndex|<style|\.practice\s*\{/);
    await db.query('UPDATE lessons SET notes_enabled=false,quizzes_enabled=false WHERE id=$1',[lessonId]);
    const restricted=await studentData(studentClient,'read_lesson_material',{...params,lessonId});
    assert.equal(restricted.notesUrl,null);
    assert.equal(restricted.quizUrl,null);
    assert.doesNotMatch(JSON.stringify(restricted),/План эксперимента/u);
    assert.deepEqual(await studentData(studentClient,'search_course_materials',{...params,query:'эксперимент'}),[]);
    await db.query('UPDATE lessons SET notes_enabled=true,quizzes_enabled=true WHERE id=$1',[lessonId]);
    await db.query("UPDATE course_assignments SET release_mode='manual' WHERE id=$1",[assignmentA]);
    const held=(await studentData(studentClient,'get_course_outline',params)).lessons[0];
    assert.equal(held.available,false);
    assert.equal(held.url,null);
    assert.deepEqual(held.materials,[]);
    assert.deepEqual(await studentData(studentClient,'search_course_materials',{...params,query:'эксперимент'}),[]);
    assert.ok((await studentClient.callTool({name:'read_lesson_material',arguments:{...params,lessonId}})).isError);
    await db.query('UPDATE course_assignments SET release_mode=NULL WHERE id=$1',[assignmentA]);
    assert.equal(material.quizUrl,origin+'/courses/'+assignmentA+'/lessons/'+lessonId+'?view=quiz');
    assert.equal((await page.goto(material.url)).status(),200);
    const schedule=await studentData(studentClient,'list_course_meetings',params);
    assert.deepEqual(schedule.meetings.map(m=>m.zoomUrl),['https://zoom.us/j/12345678905','https://zoom.us/j/12345678901']);
    assert.match(schedule.meetings[1].startsAt,/МСК/);
    assert.equal((await page.goto(schedule.meetings[1].url)).status(),200);
    await db.query('UPDATE group_memberships SET consultation_limit=0 WHERE group_id=$1 AND user_id=$2',[groupA,id]);
    const withoutConsultations=await studentData(studentClient,'list_course_meetings',params);
    assert.deepEqual(withoutConsultations.meetings.map(m=>m.kind),['workshop']);
    const past=await studentData(studentClient,'list_course_meetings',{...params,when:'past'});
    assert.deepEqual(past.meetings.map(m=>m.zoomUrl),[null]);
    assert.equal((await studentClient.callTool({name:'get_course_outline',arguments:{assignmentId:assignmentB}})).isError,true);
    assert.equal((await studentClient.callTool({name:'read_lesson_material',arguments:{assignmentId:assignmentB,lessonId}})).isError,true);
    await page.getByRole('button',{name:'Меню профиля'}).click();
    await page.getByRole('link',{name:'Подключить AI-помощника'}).click();
    await page.getByRole('heading',{name:'AI-помощник',exact:true}).waitFor();
    assert.equal(await page.getByLabel('Адрес MCP-сервера').inputValue(),study);
    const picker=page.getByRole('tablist',{name:'Выбор MCP-клиента'});
    const marks=picker.locator('img');
    assert.deepEqual(await picker.getByRole('tab').allInnerTexts(),['ChatGPT','Claude','Claude Code','Codex']);
    assert.equal(await marks.count(),4);
    await marks.evaluateAll(images=>Promise.all(images.map(image=>image.decode())));
    assert.equal(await picker.getByRole('tab',{name:'ChatGPT',exact:true}).getAttribute('aria-selected'),'true');
    const setupUrl=page.url();
    await page.locator('body').evaluate(body=>Object.defineProperty(body.ownerDocument.defaultView.navigator,'clipboard',{configurable:true,value:{
      writeText:async text=>{ body.dataset.copiedValue=text; },
    }}));
    await page.getByRole('button',{name:'Копировать'}).click();
    await page.getByRole('button',{name:'Скопировано'}).waitFor();
    assert.equal(await page.locator('body').getAttribute('data-copied-value'),study);
    await picker.getByRole('tab',{name:'Claude',exact:true}).click();
    assert.equal(await page.getByLabel('Адрес MCP-сервера').inputValue(),study);
    assert.equal(await page.getByRole('link',{name:'Открыть подключения Claude'}).getAttribute('href'),'https://claude.ai/customize/connectors');
    await picker.getByRole('tab',{name:'Claude Code',exact:true}).click();
    assert.equal(await page.getByLabel('Команды подключения').inputValue(),'claude mcp add --transport http practico-study '+study);
    await picker.getByRole('tab',{name:'Codex',exact:true}).click();
    assert.match(await page.getByLabel('Команды подключения').inputValue(),/study:read,offline_access/);
    assert.equal(page.url(),setupUrl);
    assert.equal(await page.locator('body').getAttribute('data-copied-value'),study);
    await picker.getByRole('tab',{name:'Codex',exact:true}).press('Home');
    assert.equal(await picker.getByRole('tab',{selected:true}).innerText(),'ChatGPT');
    assert.equal(await page.getByLabel('Адрес MCP-сервера').inputValue(),study);
    assert.equal(page.url(),setupUrl);
    await page.context().clearCookies();
    const tokensB=await studentGrant(true,secondEmail);
    const secondClient=await connectStudent(tokensB.access_token);
    try {
      assert.deepEqual((await studentData(secondClient,'list_my_courses')).map(x=>x.assignmentId),[assignmentB]);
      const groupParams={assignmentId:assignmentB};
      const hidden=await studentData(secondClient,'read_lesson_material',{...groupParams,lessonId});
      assert.equal(hidden.notesUrl,null);
      assert.equal(hidden.quizUrl,null);
      assert.doesNotMatch(JSON.stringify(hidden),/План эксперимента/u);
      const hiddenOutline=await studentData(secondClient,'get_course_outline',groupParams);
      assert.ok(!hiddenOutline.lessons[0].materials.some(m=>m==='notes'||m==='quiz'));
      assert.deepEqual(await studentData(secondClient,'search_course_materials',{...groupParams,query:'эксперимент'}),[]);
      const visible=await studentData(studentClient,'read_lesson_material',{...params,lessonId});
      assert.match(visible.notes,/План эксперимента/u);
      assert.ok(visible.quizUrl);
      assert.equal((await studentData(studentClient,'search_course_materials',{...params,query:'эксперимент'}))[0].lessonId,lessonId);
      const theirs=await studentData(secondClient,'list_course_meetings',{assignmentId:assignmentB});
      assert.deepEqual(theirs.meetings.map(m=>m.zoomUrl),['https://zoom.us/j/12345678902']);
    } finally { await secondClient.close(); }
    await db.query('UPDATE group_memberships SET revoked_at=now() WHERE group_id=$1 AND user_id=$2',[groupA,id]);
    assert.deepEqual(await studentData(studentClient,'list_my_courses'),[]);
    assert.ok((await studentClient.callTool({name:'list_course_meetings',arguments:params})).isError);
  } finally { await studentClient.close(); }
  console.log('Student OAuth, client setup, published lesson search, schedule, personal Zoom links, isolation and revocation passed');
} finally {
  await client.close();
  await browser.close();
  await new Promise(resolve => callbackServer.close(resolve));
  await db.end();
}
