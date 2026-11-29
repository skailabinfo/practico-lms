import { makePrivacyFilter } from '../lib/redact-personal-data.ts';
import { db } from './db.ts';

export async function mcpPrivacyFilter() {
  const {rows}=await db.query<{name:string}>(`SELECT name FROM "user" WHERE role='student'
    UNION SELECT display_name AS name FROM nps_responses WHERE display_name IS NOT NULL`);
  return makePrivacyFilter(rows.map(row=>row.name));
}
