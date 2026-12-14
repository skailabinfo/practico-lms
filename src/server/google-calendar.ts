import { createHash, randomBytes } from 'node:crypto';
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authSecret, origin } from './config.ts';
import { db } from './db.ts';
import { FieldError } from './validation.ts';

const scope = 'https://www.googleapis.com/auth/calendar.freebusy';
export const calendarCallback = origin + '/admin/google-calendar/callback';
export const calendarCookie = 'practico_calendar_consent';
export const calendarCookieOptions = {
  path:'/admin/google-calendar/callback', httpOnly:true, sameSite:'lax' as const, secure:origin.startsWith('https:'),
};
const unavailable = 'Не удалось проверить календарь. Попробуйте еще раз через несколько минут.';
type Client = {client_id:string; sealed_secret:string};
type Calendar = {host_id:string; sealed_refresh_token:string; needs_reconnect:boolean};
type Window = {starts_at:Date; ends_at:Date};
type Query = PoolClient | typeof db;
const secretKey = (purpose:string) => 'practico:google-calendar:' + purpose + ':' + authSecret;
const seal = (value:string,purpose:string) => symmetricEncrypt({data:value,key:secretKey(purpose)});
const unseal = (value:string,purpose:string) => symmetricDecrypt({data:value,key:secretKey(purpose)});

export async function calendarSettings(hostId:string) {
  const {rows:[row]} = await db.query<{client_id:string|null; connected:boolean; needs_reconnect:boolean|null}>(
    `SELECT (SELECT client_id FROM consultation_google_client) AS client_id,
            COALESCE((SELECT true FROM consultation_google_calendars WHERE host_id=$1),false) AS connected,
            (SELECT needs_reconnect FROM consultation_google_calendars WHERE host_id=$1) AS needs_reconnect`,[hostId]);
  return row;
}

export async function configureCalendarClient(id:string, secret:string) {
  if (!/^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(id) || id.length>255 || !secret || secret.length>512)
    throw new FieldError('Введите Client ID веб-приложения Google и его Client Secret.');
  const result = await db.query(
    `INSERT INTO consultation_google_client (client_id,sealed_secret) VALUES ($1,$2)
     ON CONFLICT (singleton) DO UPDATE SET client_id=EXCLUDED.client_id,sealed_secret=EXCLUDED.sealed_secret
     WHERE consultation_google_client.client_id=EXCLUDED.client_id OR NOT EXISTS (SELECT 1 FROM consultation_google_calendars)`,
    [id,await seal(secret,'client')]);
  if (!result.rowCount) throw new FieldError('Для смены приложения сначала отключите подключенные календари.');
}

async function readClient(connection:Query) {
  const {rows:[client]} = await connection.query<Client>('SELECT client_id,sealed_secret FROM consultation_google_client');
  if (!client) throw new FieldError('Сначала настройте приложение Google.');
  return client;
}

export async function beginCalendarConsent(hostId:string) {
  const {client_id} = await readClient(db);
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id,redirect_uri:calendarCallback,response_type:'code',scope,state,access_type:'offline',prompt:'consent select_account',
    code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url'),
  }).toString();
  const cookie = await seal(JSON.stringify({state,verifier,client_id,expires:Date.now()+600_000}),'consent:'+hostId);
  return {url:url.href,cookie};
}

class GrantExpired extends Error {}
const tokenResponse = z.object({access_token:z.string().min(1),refresh_token:z.string().min(1).optional()});
async function exchange(client:Client, grant:Record<string,string>) {
  const response = await fetch('https://oauth2.googleapis.com/token',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    body:new URLSearchParams({...grant,client_id:client.client_id,client_secret:await unseal(client.sealed_secret,'client')}),
  });
  const json = await response.json();
  if (!response.ok) {
    if (json?.error === 'invalid_grant') throw new GrantExpired();
    throw new Error('Google token exchange unavailable');
  }
  return tokenResponse.parse(json);
}

const instant = z.iso.datetime({offset:true}).transform(value=>new Date(value).getTime());
const busyResponse = z.object({
  timeMin:instant,timeMax:instant,
  calendars:z.record(z.string(),z.object({
    busy:z.array(z.object({start:instant,end:instant}).refine(item=>item.start<item.end)), errors:z.array(z.unknown()).optional(),
  })),
});

async function readBusy(token:string,start:Date,end:Date) {
  const response = await fetch('https://www.googleapis.com/calendar/v3/freeBusy',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({timeMin:start.toISOString(),timeMax:end.toISOString(),items:[{id:'primary'}]}),
  });
  if (!response.ok) throw new Error('Google Calendar unavailable');
  const data = busyResponse.parse(await response.json());
  const calendars = Object.values(data.calendars);
  if (calendars.length!==1 || calendars[0].errors?.length || data.timeMin>+start || data.timeMax<+end)
    throw new Error('Incomplete Google Calendar response');
  return calendars[0].busy;
}

export async function finishCalendarConsent(hostId:string,cookie:string,state:string,code:string) {
  try {
    const consent = JSON.parse(await unseal(cookie,'consent:'+hostId));
    if (!code || !state || consent.state!==state || consent.expires<Date.now()) throw new Error();
    const client = await readClient(db);
    if (consent.client_id!==client.client_id) throw new Error();
    const grant = await exchange(client,{grant_type:'authorization_code',code,code_verifier:consent.verifier,redirect_uri:calendarCallback});
    if (!grant.refresh_token) throw new Error();
    const now = new Date(Math.floor(Date.now()/1000)*1000);
    await readBusy(grant.access_token,now,new Date(+now+60_000));
    const token = await seal(grant.refresh_token,'host:'+hostId);
    const result = await db.query(
      `INSERT INTO consultation_google_calendars(host_id,sealed_refresh_token)
       SELECT $1,$2 FROM consultation_google_client WHERE client_id=$3 FOR SHARE
       ON CONFLICT (host_id) DO UPDATE SET sealed_refresh_token=EXCLUDED.sealed_refresh_token, needs_reconnect=false`,
      [hostId,token,client.client_id]);
    if (!result.rowCount) throw new Error();
  } catch {
    throw new FieldError('Календарь не подключен. Начните подключение заново и разрешите смотреть занятость.');
  }
}

export async function disconnectCalendar(hostId:string) {
  await db.query('DELETE FROM consultation_google_calendars WHERE host_id=$1',[hostId]);
}

// Unconnected hosts use the existing LMS schedule. Connected hosts need a positive free/busy check.
export async function calendarBlocks<T extends Window & {host_id:string}>(slots:T[], connection:Query=db) {
  const blocked = new Map<T,'busy'|'unavailable'>();
  if (!slots.length) return blocked;
  const byHost = Map.groupBy(slots,slot=>slot.host_id);
  const {rows:calendars} = await connection.query<Calendar>(
    'SELECT host_id,sealed_refresh_token,needs_reconnect FROM consultation_google_calendars WHERE host_id=ANY($1::text[])',[[...byHost.keys()]]);
  if (!calendars.length) return blocked;
  const client = await readClient(connection);
  for (const calendar of calendars) {
    const hostSlots = byHost.get(calendar.host_id)!.sort((a,b)=>+a.starts_at-(+b.starts_at));
    try {
      if (calendar.needs_reconnect) throw new Error('Reconnect required');
      const refresh = await unseal(calendar.sealed_refresh_token,'host:'+calendar.host_id);
      const {access_token} = await exchange(client,{grant_type:'refresh_token',refresh_token:refresh});
      // Query only months with offered slots, even if a group spans several years.
      const months = Map.groupBy(hostSlots,slot=>slot.starts_at.toISOString().slice(0,7));
      for (const dates of months.values()) {
        const lastEnd = dates.reduce((end,s)=>s.ends_at>end ? s.ends_at : end, dates[0].ends_at);
        const busy = await readBusy(access_token,dates[0].starts_at,lastEnd);
        for (const slot of dates)
          if (busy.some(span=>span.start<+slot.ends_at && span.end>+slot.starts_at)) blocked.set(slot,'busy');
      }
    } catch (error) {
      for (const slot of hostSlots) blocked.set(slot,'unavailable');
      if (error instanceof GrantExpired) await connection.query(
        'UPDATE consultation_google_calendars SET needs_reconnect=true WHERE host_id=$1 AND sealed_refresh_token=$2',
        [calendar.host_id,calendar.sealed_refresh_token]);
    }
  }
  return blocked;
}

export function requireCalendarCheck(status:'busy'|'unavailable'|undefined) {
  if (status==='unavailable') throw new FieldError(unavailable);
  if (status==='busy') throw new FieldError('Это время занято. Выберите другой слот.');
}
