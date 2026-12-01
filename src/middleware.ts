import { defineMiddleware } from 'astro:middleware';
import { auth, adminScope, isStaff, courseManagementScope, contentScope, mailScope, appearanceScope, mcpResource, studentMcpResource, studyScope, teacherMcpResource, teachingScope, type Identity } from './server/auth.ts';
import { origin } from './server/config.ts';
import { managedRouteCourse, managesCourse } from './server/course-settings.ts';
import { db } from './server/db.ts';
import { inaccessible } from './server/http.ts';
import { themePreferencePath } from './lib/appearance.ts';
import { readThemePreferences } from './server/appearance.ts';

export const onRequest = defineMiddleware(async (context, next) => {
  const { request, url, locals } = context;
  locals.user = null;
  const admin = url.pathname === '/admin' || url.pathname.startsWith('/admin/');
  const editorRoute = /^\/admin(?:\/(?:profile|notes-preview|courses(?:\/[a-f0-9-]+(?:\/(?:lessons\/(?:new|[a-f0-9-]+)(?:\/preview)?|files\/[a-f0-9-]+))?)?))?\/?$/.test(url.pathname);
  const teacher = url.pathname === '/teacher' || url.pathname.startsWith('/teacher/');
  const sharedManagement = url.pathname.startsWith('/manage-tests/') || url.pathname.startsWith('/manage-releases/');
  const brandingAsset = url.pathname.startsWith('/appearance-assets/');
  const attachment = url.pathname.startsWith('/homework-files/');
  const student = url.pathname === '/courses' || url.pathname.startsWith('/courses/');
  const themeProfile = url.pathname===themePreferencePath || url.pathname===themePreferencePath+'/';
  if (['GET','HEAD'].includes(request.method)) {
    if (url.pathname==='/.well-known/oauth-authorization-server/api/auth') return auth.handler(request);
    const metadata='/.well-known/oauth-protected-resource';
    const learner=url.pathname===metadata+'/mcp/student';
    const instructor=url.pathname===metadata+'/mcp/teacher';
    if (learner || instructor || url.pathname===metadata || url.pathname===metadata+'/mcp') {
      const response=await auth.handler(new Request(origin+metadata+'/mcp'));
      if (!response.ok) return response;
      const document={...await response.json(),resource:learner ? studentMcpResource : instructor ? teacherMcpResource : mcpResource,
        scopes_supported:learner ? [studyScope] : instructor ? [teachingScope,courseManagementScope] : [contentScope,mailScope,appearanceScope,courseManagementScope,adminScope]};
      return new Response(request.method==='HEAD'?null:JSON.stringify(document),{
        headers:{'Content-Type':'application/json','Cache-Control':'no-cache'},
      });
    }
  }
  const machineEndpoint = ['/api/v1/enrollments', '/api/v1/enrollments/', '/mcp', '/mcp/student', '/mcp/teacher', '/api/auth/oauth2/register', '/api/auth/oauth2/token', '/api/auth/oauth2/revoke', '/api/auth/oauth2/introspect'].includes(url.pathname);
  const tokenRequest = machineEndpoint && !request.headers.has('cookie') && !request.headers.has('origin');
  const protectedPage = admin || student || teacher || attachment || sharedManagement || themeProfile;
  const needsSession = protectedPage || brandingAsset || ['/', '/login', '/logout', '/connect/consent'].includes(url.pathname);
  const allowedOrigin = request.headers.get('origin') === origin;
  let response: Response;

  if (['GET','HEAD','OPTIONS'].includes(request.method) || allowedOrigin || tokenRequest) {
    if (needsSession && request.headers.has('cookie')) {
      const session = await auth.api.getSession({ headers:request.headers });
      if (session) {
        const { rows: [user] } = await db.query<Identity & {theme_preferences:unknown}>(
          'SELECT id,name,email,role,theme_preferences FROM "user" WHERE id=$1 AND activated_at IS NOT NULL', [session.user.id],
        );
        if (user) {
          const {theme_preferences,...identity} = user;
          locals.user = identity;
          locals.themePreference = readThemePreferences(theme_preferences);
        }
      }
    }
    if (admin && locals.user?.role==='teacher') {
      const courseId = managedRouteCourse(url.pathname);
      if (courseId && await managesCourse(locals.user,courseId)) locals.managedCourseId=courseId;
    }
    if (protectedPage && !locals.user) {
      const integrations=['/admin/profile','/teacher/profile'].includes(url.pathname) && url.searchParams.get('tab')==='integrations';
      const scheduleArchive=url.pathname==='/teacher/schedule' && url.searchParams.get('view')==='archive';
      let destination=url.pathname+(integrations ? '?tab=integrations' : scheduleArchive ? '?view=archive' : '');
      if (themeProfile) destination = themePreferencePath;
      if (url.pathname.startsWith('/admin/participants/')) {
        const key=url.searchParams.has('group')?'group':'selected';
        const groupId=url.searchParams.get(key);
        const params=new URLSearchParams();
        if (groupId && /^[a-f0-9-]{36}$/i.test(groupId)) params.set(key,groupId);
        const directory=url.searchParams.get('directory');
        if (directory && /^(?:none|[a-f0-9-]{36})$/i.test(directory)) params.set('directory',directory);
        if (params.size) destination=url.pathname+'?'+params;
      } else if (['/admin/groups/participants','/admin/groups/participants/enroll'].includes(url.pathname)) {
        const group=url.searchParams.get('group');
        if (group && /^(?:none|[a-f0-9-]{36})$/i.test(group)) destination+='?group='+group;
      }
      response = context.redirect(`/login?next=${encodeURIComponent(destination)}`);
    } else if ((admin && !locals.managedCourseId && (!isStaff(locals.user) || (locals.user?.role === 'editor' && !editorRoute))) || (student && locals.user?.role !== 'student') || (teacher && locals.user?.role !== 'teacher') ||
      (sharedManagement && locals.user?.role !== 'teacher' && locals.user?.role !== 'admin')) {
      response = inaccessible();
    } else {
      response = await next();
    }
  } else {
    response = new Response('Действие недоступно.', { status:403 });
  }
  const headers = new Headers(response.headers);
  if (!brandingAsset || !headers.get('Cache-Control')?.startsWith('public,')) headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('Referrer-Policy', 'strict-origin');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  return new Response(response.body, { status:response.status, statusText:response.statusText, headers });
});
