import { BadRequestException } from '@nestjs/common';
import { labMode } from './config';
import { pool } from './db';

export function retention(fault?: string) {
  if (!fault) return;
  if (!labMode || !/^topic-retention-ms:[1-9]\d{2,6}$/.test(fault)) throw new BadRequestException();
  return fault.split(':')[1];
}

export async function setFault(run: string, fault: string) {
  if (!labMode) return;
  if (!/^(consumer-crash-after-db|export-crash-after-write|skip-messages:[1-9]\d{0,2})$/.test(fault))
    throw new BadRequestException('Invalid fault, set retention on run creation');
  const [name,n] = fault.split(':');
  await pool.query('INSERT INTO faults VALUES ($1,$2,$3) ON CONFLICT(run_id,name) DO UPDATE SET remaining=$3',
    [run,name,Number(n ?? 1)]);
}

export async function takeFault(run: string, name: string) {
  return labMode && !!(await pool.query(
    'UPDATE faults SET remaining=remaining-1 WHERE run_id=$1 AND name=$2 AND remaining>0',[run,name])).rowCount;
}
