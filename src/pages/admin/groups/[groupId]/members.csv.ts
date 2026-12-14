import type { APIRoute } from 'astro';
import { db } from '@/server/db.ts';
import { exportMembers, type MemberInput } from '@/server/member-csv.ts';
import { isUuid } from '@/server/validation.ts';
import { inaccessible } from '@/server/http.ts';

export const GET: APIRoute = async ({params}) => {
  const id = params.groupId;
  if (!isUuid(id) || !(await db.query('SELECT FROM groups WHERE id=$1',[id])).rowCount) return inaccessible();
  const {rows} = await db.query<MemberInput>(
    `SELECT u.name,u.email,m.consultation_limit AS "limit" FROM group_memberships m
     JOIN "user" u ON u.id=m.user_id WHERE m.group_id=$1 AND m.revoked_at IS NULL ORDER BY lower(u.name),u.email`,[id]);
  return new Response(exportMembers(rows),{headers:{'Content-Type':'text/csv; charset=utf-8',
    'Content-Disposition':`attachment; filename="participants-${id}.csv"`}});
};
