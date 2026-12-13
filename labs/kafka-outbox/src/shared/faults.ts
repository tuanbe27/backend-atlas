import { BadRequestException } from '@nestjs/common';
import { labMode } from './config';
import { pool } from './db';

export async function setFault(runId: string, input: string) {
  if (!labMode) return;
  const [name, value = '', ...rest] = input.split(':');
  const oneShot = ['relay-crash-after-send','projector-crash-after-db','projector-crash-before-db','rollback-order'];
  if (rest.length || !(oneShot.includes(name) && !value
    || name === 'kafka-fail-send' && /^[1-9]\d{0,2}$/.test(value)
    || ['poison','next-order-id'].includes(name) && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value))) {
    throw new BadRequestException('Invalid fault');
  }
  await pool.query(
    'INSERT INTO faults VALUES($1,$2,$3,$4) ON CONFLICT (run_id,name) DO UPDATE SET value=$3,remaining=$4',
    [runId, name, value, name === 'kafka-fail-send' ? Number(value) : 1]);
}
export async function takeFault(runId: string, name: string, match?: string): Promise<string | undefined> {
  if (!labMode) return;
  const { rows } = await pool.query(
    'UPDATE faults SET remaining=remaining-1 WHERE run_id=$1 AND name=$2 AND remaining>0 ' +
    'AND ($3::text IS NULL OR value=$3) RETURNING value', [runId,name,match ?? null]);
  return rows[0]?.value;
}

let local = labMode && (process.env.LAB_FAULT || process.env.LAB_BUG);
export function takeLocalFault(name: string) {
  if (name !== local) return false;
  local = undefined;
  return true;
}
