import { defineMiddleware } from 'astro:middleware';
import { auth, isStaff, type Identity } from './server/auth.ts';
import { origin } from './server/config.ts';
import { db } from './server/db.ts';
import { inaccessible } from './server/http.ts';

export const onRequest = defineMiddleware(async (context, next) => {
  const { request, url, locals } = context;
  locals.user = null;
  const admin = url.pathname === '/admin' || url.pathname.startsWith('/admin/');
  const editorRoute = /^\/admin(?:\/(?:profile|notes-preview|courses(?:\/[a-f0-9-]+(?:\/lessons\/(?:new|[a-f0-9-]+)(?:\/preview)?)?)?))?\/?$/.test(url.pathname);
  const student = url.pathname === '/courses' || url.pathname.startsWith('/courses/');
  const discovery = [
    '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-authorization-server/api/auth',
  ].includes(url.pathname);
  if (discovery && ['GET', 'HEAD'].includes(request.method)) return auth.handler(request);
  const machineEndpoint = ['/mcp', '/api/auth/oauth2/register', '/api/auth/oauth2/token', '/api/auth/oauth2/revoke', '/api/auth/oauth2/introspect'].includes(url.pathname);
  const tokenRequest = machineEndpoint && !request.headers.has('cookie') && !request.headers.has('origin');
  const needsSession = admin || student || ['/', '/login', '/logout', '/connect/consent'].includes(url.pathname);
  const allowedOrigin = request.headers.get('origin') === origin;
  let response: Response;

  if (['GET','HEAD','OPTIONS'].includes(request.method) || allowedOrigin || tokenRequest) {
    if (needsSession && request.headers.has('cookie')) {
      const session = await auth.api.getSession({ headers:request.headers });
      if (session) {
        const { rows: [user] } = await db.query<Identity>(
          'SELECT id,name,email,role FROM "user" WHERE id=$1 AND activated_at IS NOT NULL', [session.user.id],
        );
        locals.user = user ?? null;
      }
    }
    if ((admin || student) && !locals.user) {
      let destination=url.pathname==='/admin/profile' && url.searchParams.get('tab')==='integrations' ? '/admin/profile?tab=integrations' : url.pathname;
      if (url.pathname.startsWith('/admin/participants/')) {
        const key=url.searchParams.has('group')?'group':'selected';
        const groupId=url.searchParams.get(key);
        if (groupId && /^[a-f0-9-]{36}$/i.test(groupId)) destination=url.pathname+'?'+key+'='+groupId;
      }
      response = context.redirect(`/login?next=${encodeURIComponent(destination)}`);
    } else if ((admin && (!isStaff(locals.user) || (locals.user?.role === 'editor' && !editorRoute))) || (student && locals.user?.role !== 'student')) {
      response = inaccessible();
    } else {
      response = await next();
    }
  } else {
    response = new Response('Действие недоступно.', { status:403 });
  }
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'private, no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('Referrer-Policy', 'strict-origin');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  return new Response(response.body, { status:response.status, statusText:response.statusText, headers });
});
