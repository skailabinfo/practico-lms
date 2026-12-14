import type { APIRoute } from 'astro';
import { isThemeMode } from '@/lib/appearance.ts';
import { saveThemePreference } from '@/server/appearance.ts';
import { homeFor } from '@/server/auth.ts';
import { origin } from '@/server/config.ts';
import { readLimitedForm } from '@/server/forms.ts';
import { inaccessible, runForm, seeOther } from '@/server/http.ts';
import { studentAssignment } from '@/server/student.ts';
import { FieldError, field, isUuid } from '@/server/validation.ts';

export const GET: APIRoute = async ({locals,url,redirect}) => {
  const user = locals.user;
  if (!user) return inaccessible();
  if (user.role==='admin') return redirect('/admin/appearance#account-palettes');
  const courseId = url.searchParams.get('course') ?? '';
  if (user.role==='student' && isUuid(courseId) && await studentAssignment(user.id,courseId)) {
    return redirect('/courses/'+courseId);
  }
  return redirect(homeFor(user));
};

export const POST: APIRoute = async ({locals,request}) => {
  const user = locals.user;
  if (!user) return inaccessible();
  const json = request.headers.get('accept')==='application/json';
  let problem = '';
  const result = await runForm(async()=>{
    const form = await readLimitedForm(request,8192,'Проверьте параметры оформления.');
    if (field(form,'action')!=='set-mode') return inaccessible();
    const mode = field(form,'mode');
    if (!isThemeMode(mode) && !(user.role==='admin' && mode==='default')) throw new FieldError('Выберите светлую или темную тему.');
    if (!await saveThemePreference(user.id,'mode',mode==='default' ? null : mode)) return inaccessible();
    if (json) return new Response(null,{status:204});
    const returnTo = field(form,'return_to');
    if (returnTo.startsWith('/')) {
      const target = URL.parse(returnTo,origin);
      if (target?.origin===origin && !target.pathname.startsWith('//')) return seeOther(target.pathname+target.search+target.hash);
    }
    return seeOther(homeFor(user));
  },issue=>{problem=issue.message;});
  return result ?? (json ? Response.json({error:problem},{status:400}) : new Response(problem,{
    status:400,headers:{'Content-Type':'text/plain; charset=utf-8'},
  }));
};
