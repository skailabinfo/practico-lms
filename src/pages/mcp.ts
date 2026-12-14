import type { APIRoute } from 'astro';
import { handleContentMcp } from '@/server/content-mcp.ts';

export const ALL: APIRoute = ({request}) => handleContentMcp(request);
