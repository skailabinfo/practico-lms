import type { APIRoute } from 'astro';

export const GET: APIRoute = ({ url, redirect }) => redirect('/admin/groups/participants'+url.search, 302);
