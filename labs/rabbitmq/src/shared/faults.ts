import { BadRequestException } from '@nestjs/common';
import { labMode } from './config';
import { pool } from './db';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export async function arm(runId: string, input: string, worker = 'consumer-a') {
  if (!labMode) return;
  const [name, val, remaining, ...extra] = input.split(':');
  let target = '', count = 1;
  if (extra.length) throw new BadRequestException('Invalid lab fault');
  switch (name) {
    case 'consumer-crash-before-ack':
    case 'close-channel-before-ack':
      if (val !== undefined) throw new BadRequestException('Invalid lab fault');
      break;
    case 'consumer-fail':
      if (!uuid.test(val ?? '') || !/^[1-9]\d?$/.test(remaining ?? '')) throw new BadRequestException('Invalid lab fault');
      target = val; count = Number(remaining);
      break;
    case 'poison':
      if (!uuid.test(val ?? '') || remaining !== undefined) throw new BadRequestException('Invalid lab fault');
      target = val;
      break;
    case 'slow-consumer':
      if (!/^[1-9]\d{0,3}$/.test(val ?? '') || remaining !== undefined ||
        !/^[a-z0-9-]{1,35}$/.test(worker)) throw new BadRequestException('Invalid lab fault');
      target = worker; count = Number(val);
      break;
    default: throw new BadRequestException('Invalid lab fault');
  }
  await pool.query(
    'INSERT INTO rabbit_faults(run_id,name,target,remaining) VALUES($1,$2,$3,$4) ' +
    'ON CONFLICT (run_id,name,target) DO UPDATE SET remaining=$4', [runId,name,target,count]);
}

export async function takeFault(runId: string, name: string, target = '') {
  if (!labMode) return false;
  const { rowCount } = await pool.query(
    'UPDATE rabbit_faults SET remaining=remaining-1 WHERE run_id=$1 AND name=$2 AND target=$3 AND remaining>0',
    [runId,name,target]);
  return (rowCount ?? 0) > 0;
}

export async function readFault(runId: string, name: string, target: string) {
  if (!labMode) return 0;
  const {rows} = await pool.query('SELECT remaining FROM rabbit_faults WHERE run_id=$1 AND name=$2 AND target=$3',
    [runId,name,target]);
  return Number(rows[0]?.remaining ?? 0);
}
