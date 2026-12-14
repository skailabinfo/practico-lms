import type { APIRoute } from 'astro';
import { auth } from '@/server/auth.ts';
import { inaccessible } from '@/server/http.ts';

export const GET: APIRoute = ({ request, params }) =>
  ['get-session','oauth2/authorize','jwks'].includes(params.all ?? '') ? auth.handler(request) : inaccessible();


export const POST: APIRoute = ({ request, params }) =>
  ['oauth2/register','oauth2/token','oauth2/revoke','oauth2/introspect'].includes(params.all ?? '') && !request.headers.has('cookie')
    ? auth.handler(request) : inaccessible();
