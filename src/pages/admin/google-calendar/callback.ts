import type { APIRoute } from 'astro';
import { calendarCookie, calendarCookieOptions, finishCalendarConsent } from '@/server/google-calendar.ts';
import { seeOther } from '@/server/http.ts';
import { FieldError } from '@/server/validation.ts';

export const GET:APIRoute = async ({cookies,locals,url}) => {
  const cookie = cookies.get(calendarCookie)?.value ?? '';
  cookies.delete(calendarCookie,{path:calendarCookieOptions.path});
  const result = (status:string) => seeOther('/admin/profile?calendar='+status+'#google-calendar');
  if (url.searchParams.get('error') === 'access_denied') return result('denied');
  try {
    await finishCalendarConsent(locals.user!.id,cookie,url.searchParams.get('state') ?? '',url.searchParams.get('code') ?? '');
    return result('connected');
  } catch (error) {
    if (error instanceof FieldError) return result('failed');
    throw error;
  }
};
