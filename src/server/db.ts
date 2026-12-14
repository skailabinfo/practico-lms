import pg from 'pg';
import { databaseUrl } from './config.ts';

export const db = new pg.Pool({ connectionString: databaseUrl, max: 10 });
db.on('error', () => console.error('postgres_idle_connection_error'));

export async function transaction<T>(run: (connection: pg.PoolClient) => Promise<T>): Promise<T> {
  const connection = await db.connect();
  try {
    await connection.query('BEGIN');
    const result = await run(connection);
    await connection.query('COMMIT');
    return result;
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    connection.release();
  }
}
