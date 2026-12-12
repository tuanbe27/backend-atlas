import { Queue } from 'bullmq';
import { Pool } from 'pg';
import { OrderJobData } from './queue';

export async function cleanupExpiredRuns(
  pool: Pool,
  dlq: Queue<OrderJobData>,
): Promise<{ runs: number; dlqJobs: number }> {
  const { rows } = await pool.query('SELECT id FROM runs WHERE expires_at <= now()');

  let dlqJobs = 0;
  for (const row of rows) {
    const runId = row.id;
    const jobs = await dlq.getJobs(['waiting', 'failed', 'delayed'], 0, -1, true);
    for (const job of jobs) {
      if (job.data.runId === runId) {
        await job.remove();
        dlqJobs += 1;
      }
    }
    await pool.query('DELETE FROM runs WHERE id = $1', [runId]);
  }

  return { runs: rows.length, dlqJobs };
}

export async function cleanupExpiredSqsRuns(pool: Pool): Promise<{ runs: number }> {
  const result = await pool.query('DELETE FROM runs WHERE expires_at <= now()');
  return { runs: result.rowCount ?? 0 };
}
