import type { APIRoute } from 'astro';
import { auth } from '@/server/auth.ts';
import { seeOther } from '@/server/http.ts';

export const POST: APIRoute = async ({ request }) => {
  const result = await auth.api.signOut({ headers: request.headers, asResponse: true });
  return seeOther('/login', result.headers.getSetCookie());
};
