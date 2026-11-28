import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import pg from 'pg';

// Use a disposable local database so the test never changes a configured calendar.
const url=new URL(process.env.DATABASE_URL);
assert.ok(['localhost','127.0.0.1'].includes(url.hostname));
const owner=new pg.Client({connectionString:url.href});
const name='calendar_test_'+randomUUID().replaceAll('-','');
await owner.connect();
await owner.query('CREATE DATABASE '+name);
url.pathname='/'+name;
process.env.DATABASE_URL=url.href;
const {db}=await import('../src/server/db.ts');
const originalFetch=globalThis.fetch;
try {
  execFileSync(process.execPath,['scripts/migrate.ts'],{env:process.env});
  const {beginCalendarConsent,finishCalendarConsent,configureCalendarClient,calendarSettings,disconnectCalendar}=await import('../src/server/google-calendar.ts');
  const {availableIntervals,consultationCalendar,changeBooking,writeSlot,managedSlots}=await import('../src/server/consultations.ts');
  const {studentAssignment}=await import('../src/server/student.ts');
  const form=values=>{
    const data=new globalThis.FormData();
    for (const [key,value] of Object.entries(values)) data.set(key,value);
    return data;
  };
  const clientId='example.apps.googleusercontent.com';
  const secret='test-client-secret';
  const refresh='test-refresh-token';
  const host=randomUUID(), other=randomUUID(), user=randomUUID();
  const group=randomUUID(), course=randomUUID(), assignmentId=randomUUID();
  await db.query(`INSERT INTO "user" (id,email,name,role) VALUES ($1,'host@test.invalid','Ведущий','admin'),
    ($2,'manual@test.invalid','Второй ведущий','admin'),($3,'user@test.invalid','Участник','student')`,[host,other,user]);
  await db.query("INSERT INTO groups(id,name,timezone) VALUES ($1,'QA','Europe/Moscow')",[group]);
  await db.query("INSERT INTO courses(id,title,status) VALUES ($1,'QA','published')",[course]);
  await db.query("INSERT INTO course_assignments(id,group_id,course_id,status) VALUES ($1,$2,$3,'active')",[assignmentId,group,course]);
  await db.query('INSERT INTO group_memberships(group_id,user_id,consultation_limit) VALUES ($1,$2,1)',[group,user]);
  await configureCalendarClient(clientId,secret);
  const consent=await beginCalendarConsent(host);
  const auth=new URL(consent.url).searchParams;
  assert.equal(auth.get('scope'),'https://www.googleapis.com/auth/calendar.freebusy');
  assert.equal(auth.get('access_type'),'offline');
  const date=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
  const interval=(start,end)=>({start:date+'T'+start+':00+03:00',end:date+'T'+end+':00+03:00'});
  let busy=[],mode='ok',exchanges=0;
  globalThis.fetch=async (input,init)=>{
    const json=(value,status=200)=>globalThis.Response.json(value,{status});
    if (input==='https://oauth2.googleapis.com/token') {
      const grant=init.body;
      assert.equal(grant.get('client_secret'),secret);
      if (grant.get('grant_type')==='authorization_code') {
        exchanges++;
        assert.equal(grant.get('code'),'test-code');
        assert.equal(createHash('sha256').update(grant.get('code_verifier')).digest('base64url'),auth.get('code_challenge'));
        return json({access_token:'access',refresh_token:refresh});
      }
      assert.equal(grant.get('refresh_token'),refresh);
      return mode==='revoked' ? json({error:'invalid_grant'},400) : json({access_token:'access'});
    }
    assert.equal(input,'https://www.googleapis.com/calendar/v3/freeBusy');
    const {timeMin,timeMax,items}=JSON.parse(init.body);
    assert.deepEqual(items,[{id:'primary'}]);
    assert.equal(init.headers.Authorization,'Bearer access');
    if (mode==='offline') return json({},503);
    const calendar=mode==='partial' ? {errors:[{reason:'notFound'}],busy:[]} : {busy};
    return json({timeMin,timeMax,calendars:{primary:calendar}});
  };
  const connect=(who,state)=>finishCalendarConsent(who,consent.cookie,state,'test-code');
  await assert.rejects(connect(other,auth.get('state')));
  await assert.rejects(connect(host,'wrong-state'));
  assert.equal(exchanges,0);
  await connect(host,auth.get('state'));
  assert.equal((await calendarSettings(host)).connected,true);
  assert.notEqual((await db.query('SELECT sealed_refresh_token FROM consultation_google_calendars')).rows[0].sealed_refresh_token,refresh);
  assert.notEqual((await db.query('SELECT sealed_secret FROM consultation_google_client')).rows[0].sealed_secret,secret);
  const window=form({action:'add-availability',duration:'30',window_date:date,window_from:'10:00',window_until:'11:30'});
  busy=[interval('10:35','10:40'),interval('09:00','10:00'),interval('11:30','12:00')];
  assert.equal((await availableIntervals(host,window)).slots.length,2);
  assert.equal(await writeSlot(host,group,window),2);
  assert.equal(await writeSlot(other,group,form({action:'add-slot',slot_start:date+'T12:00',slot_end:date+'T12:30'})),1);
  const assignment=await studentAssignment(user,assignmentId);
  const list=()=>consultationCalendar(user,assignment);
  const first=await list();
  assert.equal(first.available.length,3);
  const slot=first.available[0];
  const request=form({action:'book',slot_id:slot.id,request_id:randomUUID()});
  busy=[interval('10:00','10:30')];
  assert.equal((await list()).available.some(item=>item.id===slot.id),false);
  assert.equal((await managedSlots(group)).find(item=>item.id===slot.id).calendarBlock,'busy');
  await assert.rejects(changeBooking(user,assignmentId,request),/время занято/);
  assert.equal((await list()).remaining,1);
  for (mode of ['partial','offline']) {
    const result=await list();
    assert.deepEqual(result.available.map(item=>item.host_id),[other]);
    assert.equal(result.calendarUnavailable,true);
    await assert.rejects(changeBooking(user,assignmentId,request),/Не удалось проверить/);
    await assert.rejects(writeSlot(host,group,window),/Не удалось проверить/);
  }
  mode='ok'; busy=[];
  const booking=await changeBooking(user,assignmentId,request);
  mode='offline';
  assert.equal(await changeBooking(user,assignmentId,request),booking);
  assert.equal((await list()).history[0].booking_id,booking);
  await changeBooking(user,assignmentId,form({action:'confirm-cancel',booking_id:booking}));
  mode='revoked';
  assert.equal((await list()).available.length,1);
  assert.equal((await calendarSettings(host)).needs_reconnect,true);
  await disconnectCalendar(host);
  assert.equal((await list()).available.length,3);
  console.log('PASS Google OAuth/PKCE, encrypted credentials, Moscow slots, partial overlap, adjacent meetings, host isolation, live booking conflicts, outage, cancellation, revoked access and disconnect');
} finally {
  globalThis.fetch=originalFetch;
  await db.end();
  await owner.query('DROP DATABASE '+name);
  await owner.end();
}
