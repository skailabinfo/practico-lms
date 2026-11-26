import type { APIRoute } from 'astro';
import { auth } from '@/server/auth.ts';
import { inaccessible } from '@/server/http.ts';

export const GET: APIRoute = ({ request, params }) =>
  params.all === 'get-session' ? auth.handler(request) : inaccessible();
