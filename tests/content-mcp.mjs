import { URLSearchParams } from 'node:url';
import { createServer } from 'node:http';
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
      response_types:['code'], scope:'content:write mail:write offline_access', token_endpoint_auth_method:'none'})}));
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

  async function authorize(decision, login, scope='content:write offline_access') {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomUUID();
    const params = new URLSearchParams({client_id:registration.client_id, redirect_uri:redirect, resource,
      response_type:'code',scope,prompt:'consent',state,code_challenge_method:'S256',
      code_challenge:createHash('sha256').update(verifier).digest('base64url')});
    await page.goto(server.authorization_endpoint + '?' + params);
    if (login) {
      await page.getByLabel('Email',{exact:true}).fill(email);
      await page.getByLabel('Пароль',{exact:true}).fill(password);
      await page.getByRole('button',{name:'Войти',exact:true}).click();
    }
    await page.getByRole('heading',{name:'Доступ к материалам'}).waitFor();
    if (decision === 'forbidden') {
      assert.equal(await page.getByRole('button',{name:'Разрешить доступ'}).count(),0);
      return;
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
  assert.deepEqual(tools.map(tool => tool.name).sort(),['create_course','create_lesson','get_authoring_guide','get_lesson','list_courses','list_lessons','update_lesson']);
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
  await data('update_lesson',{...key,editToken:published.editToken,changes:{quiz:[]}});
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
  await db.query('UPDATE "user" SET role=$2 WHERE id=$1',[id,'editor']);
  const editorGrant = await authorize('allow',false,'content:write mail:write offline_access');
  const editorTokens = await read(await exchange({...codeRequest,code:editorGrant.code,code_verifier:editorGrant.verifier}));
  const editorClient = new Client({name:'practico-editor',version:'1.0.0'});
  try {
    await editorClient.connect(new StreamableHTTPClientTransport(new URL(resource),{
      requestInit:{headers:{Authorization:'Bearer '+editorTokens.access_token}},
    }));
    assert.ok(!(await editorClient.listTools()).tools.some(t=>t.name==='update_mail_template'));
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
  console.log('Student consent and access with previously issued administrator token denied');
} finally {
  await client.close();
  await browser.close();
  await new Promise(resolve => callbackServer.close(resolve));
  await db.end();
}
