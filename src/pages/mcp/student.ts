import type { APIRoute } from 'astro';
import { handleStudentMcp } from '@/server/student-mcp.ts';

export const ALL:APIRoute=({request})=>handleStudentMcp(request);
