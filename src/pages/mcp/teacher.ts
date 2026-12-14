import type { APIRoute } from 'astro';
import { handleTeacherMcp } from '@/server/teacher-mcp.ts';

export const ALL: APIRoute = ({request}) => handleTeacherMcp(request);
