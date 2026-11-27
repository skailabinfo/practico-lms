import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { auth, mailScope } from './auth.ts';
import { authSecret, origin } from './config.ts';
import { seeOther } from './http.ts';
import { db } from './db.ts';

export async function connectionRequest(url: URL) {
  const signedQuery = url.search.slice(1);
  if (!signedQuery || !await verifyOAuthQueryParams(signedQuery, authSecret)) return null;
  const clientId = url.searchParams.get('client_id');
  const redirect = url.searchParams.get('redirect_uri');
  if (!clientId || !redirect) return null;
  const { rows:[client] } = await db.query<{clientName:string|null}>(
    'SELECT name AS "clientName" FROM "oauthClient" WHERE "clientId"=$1 AND disabled IS NOT TRUE', [clientId],
  );
  if (!client) return null;
  return { signedQuery, name:client.clientName || 'MCP-клиент', destination:new URL(redirect).origin,
    mail:(url.searchParams.get('scope') ?? '').split(' ').includes(mailScope),
    offline:(url.searchParams.get('scope') ?? '').split(' ').includes('offline_access') };
}

// Only Better Auth can supply the continuation URL for a signed authorization request.
export async function submitConnection(path: 'sign-in/email' | 'oauth2/consent', request: Request, body: object) {
  const headers = new Headers(request.headers);
  headers.set('content-type', 'application/json');
  headers.set('accept', 'application/json');
  headers.delete('sec-fetch-mode');
  headers.delete('content-length');
  const result = await auth.handler(new Request(origin + '/api/auth/' + path, {
    method:'POST', headers, body:JSON.stringify(body),
  }));
  if (!result.ok) return null;
  const continuation = await result.json();
  if (continuation.redirect !== true || typeof continuation.url !== 'string') return null;
  return seeOther(continuation.url, result.headers.getSetCookie());
}
