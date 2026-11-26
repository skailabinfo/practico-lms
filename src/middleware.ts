import { defineMiddleware } from 'astro:middleware';
import { auth, type Identity } from './server/auth.ts';
import { origin } from './server/config.ts';
import { db } from './server/db.ts';
import { inaccessible } from './server/http.ts';

export const onRequest = defineMiddleware(async (context, next) => {
  const { request, url, locals } = context;
  locals.user = null;
  const admin = url.pathname === '/admin' || url.pathname.startsWith('/admin/');
  const student = url.pathname === '/courses' || url.pathname.startsWith('/courses/');
  const needsSession = admin || student || ['/', '/login', '/logout'].includes(url.pathname);
  const allowedOrigin = request.headers.get('origin') === origin;
  let response: Response;

  if (['GET','HEAD','OPTIONS'].includes(request.method) || allowedOrigin) {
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
      response = context.redirect(`/login?next=${encodeURIComponent(url.pathname)}`);
    } else if ((admin && locals.user?.role !== 'admin') || (student && locals.user?.role !== 'student')) {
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
