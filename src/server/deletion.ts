import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { db, transaction } from './db.ts';
import { enqueueAccess } from './mail.ts';
import { isUuid } from './validation.ts';

const targets = {
  course: {
    label: 'Удалить курс', table: 'courses',
    query: `SELECT c.title AS name, (SELECT count(*) FROM lessons WHERE course_id=c.id) AS lessons,
      (SELECT count(*) FROM nps_surveys WHERE course_id=c.id) AS surveys,
      (SELECT count(*) FROM nps_responses WHERE course_id=c.id) AS survey_responses,
      (SELECT count(*) FROM homework_tasks t WHERE t.course_id=c.id) AS homework,
      (SELECT count(*) FROM homework_submissions s JOIN course_assignments a ON a.id=s.assignment_id WHERE a.course_id=c.id) AS works,
      (SELECT count(*) FROM course_tests t JOIN course_assignments a ON a.id=t.assignment_id WHERE a.course_id=c.id) AS tests,
      (SELECT count(*) FROM test_attempts q JOIN course_tests t ON t.id=q.test_id JOIN course_assignments a ON a.id=t.assignment_id WHERE a.course_id=c.id) AS test_attempts,
      (SELECT count(*) FROM teacher_feedback f JOIN course_assignments a ON a.id=f.assignment_id WHERE a.course_id=c.id) AS feedback,
      (SELECT count(*) FROM course_assignments WHERE course_id=c.id) AS groups,
      (SELECT count(*) FROM quiz_attempts WHERE course_id=c.id) AS attempts FROM courses c WHERE c.id=$1`,
    consequence: 'Будут удалены все уроки курса, его назначения группам, встречи, прогресс, квизы, отдельные тесты, обратная связь и домашние задания со всеми ответами и файлами. Группы и аккаунты участников сохранятся.',
    list: '/admin/courses',
  },
  group: {
    label: 'Удалить группу', table: 'groups',
    query: `SELECT g.name, (SELECT count(*) FROM group_memberships WHERE group_id=g.id) AS members,
      (SELECT count(*) FROM nps_surveys s JOIN course_assignments a ON a.id=s.assignment_id WHERE a.group_id=g.id) AS surveys,
      (SELECT count(*) FROM nps_responses r JOIN course_assignments a ON a.id=r.assignment_id WHERE a.group_id=g.id) AS survey_responses,
      (SELECT count(*) FROM homework_tasks t JOIN course_assignments a ON a.id=t.assignment_id WHERE a.group_id=g.id) AS homework,
      (SELECT count(*) FROM homework_submissions s JOIN course_assignments a ON a.id=s.assignment_id WHERE a.group_id=g.id) AS works,
      (SELECT count(*) FROM course_tests t JOIN course_assignments a ON a.id=t.assignment_id WHERE a.group_id=g.id) AS tests,
      (SELECT count(*) FROM test_attempts q JOIN course_tests t ON t.id=q.test_id JOIN course_assignments a ON a.id=t.assignment_id WHERE a.group_id=g.id) AS test_attempts,
      (SELECT count(*) FROM teacher_feedback f JOIN course_assignments a ON a.id=f.assignment_id WHERE a.group_id=g.id) AS feedback,
      (SELECT count(*) FROM course_assignments WHERE group_id=g.id) AS courses,
      (SELECT count(*) FROM quiz_attempts q JOIN course_assignments a ON a.id=q.assignment_id WHERE a.group_id=g.id) AS attempts
      FROM groups g WHERE g.id=$1`,
    consequence: 'Участники потеряют доступ через эту группу. Расписание, записи на консультации, прогресс, тесты с результатами, обратная связь и домашние задания группы со всеми ответами и файлами будут удалены. Сами курсы и аккаунты сохранятся.',
    list: '/admin/groups',
  },
  lesson: {
    label: 'Удалить урок', table: 'lessons',
    query: `SELECT COALESCE(r.title,NULLIF(d.title,''),'Урок без названия') AS name, l.course_id,
      (SELECT count(*) FROM lesson_revisions WHERE lesson_id=l.id) AS revisions,
      (SELECT count(*) FROM course_tests WHERE lesson_id=l.id) AS tests,
      (SELECT count(*) FROM test_attempts q JOIN course_tests t ON q.test_id=t.id WHERE t.lesson_id=l.id) AS test_attempts,
      (SELECT count(*) FROM nps_surveys WHERE lesson_id=l.id) AS surveys,
      (SELECT count(*) FROM nps_responses n JOIN nps_surveys s ON s.id=n.survey_id WHERE s.lesson_id=l.id) AS survey_responses,
      (SELECT count(*) FROM homework_tasks WHERE lesson_id=l.id) AS homework,
      (SELECT count(*) FROM quiz_attempts WHERE lesson_id=l.id) AS attempts
      FROM lessons l LEFT JOIN lesson_revisions r ON r.id=l.published_revision_id
      LEFT JOIN lesson_drafts d ON d.lesson_id=l.id WHERE l.id=$1`,
    consequence: 'Черновик, опубликованные редакции, прогресс, квиз, тесты групп и опросы этого урока будут удалены вместе с результатами и ответами. Домашние задания опубликованного урока переместятся в программу курса. Задания неопубликованного урока удалятся вместе с черновиком. Связанные встречи останутся в календаре.',
    list: '/admin/courses',
  },
  homework: {
    label:'Удалить домашнее задание',table:'homework_tasks',list:'/admin/courses',
    query:`SELECT t.title AS name,t.course_id,t.revision,(SELECT count(*) FROM homework_submissions s WHERE s.task_id=t.id) AS works
      FROM homework_tasks t WHERE t.id=$1`,
    consequence:'Задание, сданные по нему работы, файлы и комментарии преподавателей будут удалены.',
  },
  test: {
    label:'Удалить тест группы',table:'course_tests',list:'/admin/courses',
    query:`SELECT t.draft->>'title' AS name,a.course_id,t.edit_token,(SELECT count(*) FROM test_attempts q WHERE q.test_id=t.id) AS test_attempts
      FROM course_tests t JOIN course_assignments a ON a.id=t.assignment_id WHERE t.id=$1`,
    consequence:'Тест группы, его редакции, попытки и оценки участников будут удалены.',
  },
  nps: {
    label:'Удалить NPS-опрос',table:'nps_surveys',list:'/admin/courses',
    query:`SELECT s.title AS name,s.course_id,s.revision,(SELECT count(*) FROM nps_responses n WHERE n.survey_id=s.id) AS survey_responses
      FROM nps_surveys s WHERE s.id=$1`,
    consequence:'Форма и собранные по ней ответы будут удалены. Чтобы сохранить результаты, можно закрыть прием ответов в настройках опроса.',
  },
  participant: {
    label: 'Удалить аккаунт участника', table: '"user"',
    query: `SELECT u.name,u.email, (SELECT count(*) FROM group_memberships WHERE user_id=u.id) AS groups,
      (SELECT count(*) FROM homework_submissions WHERE student_id=u.id) AS works,
      (SELECT count(*) FROM test_attempts WHERE student_id=u.id) AS test_attempts,
      (SELECT count(*) FROM teacher_feedback WHERE student_id=u.id) AS feedback,
      (SELECT count(*) FROM nps_responses WHERE student_id=u.id) AS survey_responses,
      (SELECT count(*) FROM quiz_attempts WHERE user_id=u.id) AS attempts FROM "user" u WHERE u.id=$1 AND u.role='student'`,
    consequence: 'Участник потеряет вход в кабинет и доступ во всех группах. Его прогресс, результаты квизов и тестов, обратная связь, ответы на домашние задания с файлами, приглашения и записи на консультации будут удалены.',
    list: '/admin/groups/participants',
  },
} as const;

export type DeletionKind = keyof typeof targets;
export function validTarget(kind: string | undefined, id: string | undefined): kind is DeletionKind {
  if (!kind || !Object.hasOwn(targets, kind) || !id) return false;
  return kind === 'participant' ? id.length <= 255 : isUuid(id);
}

const countLabels = {
  surveys: 'NPS-опросов', survey_responses: 'Ответов на NPS-опросы',
  tests: 'Тестов', test_attempts: 'Попыток тестов', feedback: 'Личных комментариев',
  homework: 'Домашних заданий', works: 'Сданных работ с учетом доработок',
  lessons: 'Уроков', groups: 'Групп', attempts: 'Попыток квиза',
  courses: 'Назначений курсов', members: 'Участников', revisions: 'Редакций',
};

export async function deletionPreview(kind: DeletionKind, id: string, client: Pick<PoolClient, 'query'> = db) {
  const target = targets[kind];
  const { rows: [row] } = await client.query<Record<string, string>>(target.query, [id]);
  if (!row) return null;
  const counts = Object.entries(countLabels)
    .filter(([key]) => key in row)
    .map(([key, label]) => ({ label, value: Number(row[key]) }));
  const stamp = createHash('sha256').update(JSON.stringify([kind, id, row])).digest('hex');
  const back = row.course_id ? `/admin/courses/${row.course_id}` : target.list;
  const cancel = kind === 'course' || kind === 'group' ? `${back}/${id}` : back;
  return { name: row.name, email: row.email, label: target.label, consequence: target.consequence, back, cancel, counts, stamp };
}

export async function deleteConfirmed(kind: DeletionKind, id: string, expected: string) {
  return transaction(async client => {
    if (kind === 'lesson') {
      // Serialize removal and renumbering with lesson creation in this course.
      await client.query('SELECT id FROM courses WHERE id=(SELECT course_id FROM lessons WHERE id=$1) FOR UPDATE', [id]);
    }
    const table = targets[kind].table;
    const predicate = kind === 'participant' ? "id=$1 AND role='student'" : 'id=$1';
    const lock = await client.query(`SELECT id FROM ${table} WHERE ${predicate} FOR UPDATE`, [id]);
    if (!lock.rowCount) return { state: 'missing' } as const;
    const preview = await deletionPreview(kind, id, client);
    if (!preview || preview.stamp !== expected) return { state: 'changed' } as const;

    // Reissue pending invitations if their owners can still join through another assignment.
    let invited: string[] = [];
    if (kind === 'course' || kind === 'group') {
      const scope = kind === 'course' ? 'a.course_id' : 'a.group_id';
      const result = await client.query<{ user_id: string }>(`SELECT i.user_id FROM invitations i
        JOIN course_assignments a ON a.id=i.assignment_id JOIN "user" u ON u.id=i.user_id
        WHERE ${scope}=$1 AND i.used_at IS NULL AND i.revoked_at IS NULL AND u.activated_at IS NULL
        ORDER BY u.id FOR UPDATE OF u`, [id]);
      invited = result.rows.map(row => row.user_id);
    }
    if (kind === 'participant') await client.query('DELETE FROM verification WHERE value=$1', [id]);
    if (kind === 'lesson') {
      await client.query(`DELETE FROM homework_tasks t USING lessons l WHERE l.id=$1
        AND t.lesson_id=l.id AND l.published_revision_id IS NULL`,[id]);
      const { rows: [removed] } = await client.query('DELETE FROM lessons WHERE id=$1 RETURNING course_id,position', [id]);
      const {rows:[{last}]}=await client.query('SELECT COALESCE(max(position),0) AS last FROM lessons WHERE course_id=$1',[removed.course_id]);
      await client.query('UPDATE lessons SET position=position+$3 WHERE course_id=$1 AND position>$2',[removed.course_id,removed.position,last]);
      await client.query('UPDATE lessons SET position=position-$2-1 WHERE course_id=$1 AND position>$2',[removed.course_id,last]);
    } else {
      await client.query(`DELETE FROM ${table} WHERE ${predicate}`, [id]);
    }
    for (const userId of invited) {
      const { rows: [next] } = await client.query(`SELECT a.id,m.grant_id FROM group_memberships m
        JOIN groups g ON g.id=m.group_id JOIN course_assignments a ON a.group_id=g.id AND membership_includes_assignment(m,a.id)
        JOIN courses c ON c.id=a.course_id WHERE m.user_id=$1 AND m.revoked_at IS NULL
        AND g.status='active' AND a.status='active' AND c.status='published' ORDER BY a.created_at,a.id LIMIT 1`, [userId]);
      if (next) await enqueueAccess(client, userId, next.id, next.grant_id);
    }
    return { state: 'deleted', back: preview.back } as const;
  });
}
