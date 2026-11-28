import type { APIRoute } from 'astro';
import { appearanceAsset } from '@/server/appearance.ts';
import { inaccessible } from '@/server/http.ts';
import { isUuid } from '@/server/validation.ts';

export const GET: APIRoute = async ({params,locals}) => {
  if (!isUuid(params.assetId)) return inaccessible();
  const asset = await appearanceAsset(params.assetId,locals.user);
  if (!asset) return inaccessible();
  return new Response(new Uint8Array(asset.bytes),{headers:{
    'Content-Type':asset.mime_type,
    'Cache-Control':asset.course_id ? 'private, no-store' : 'public, max-age=86400, immutable',
    'Content-Security-Policy':"sandbox; default-src 'none'",
  }});
};
