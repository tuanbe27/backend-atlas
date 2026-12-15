// Test-only naive variants. Each one removes exactly one defence that src/ applies,
// so a control test can show that the defence is what stops the payload.
// Nothing in src/ imports this folder, and no route, flag or variable enables it.
import { timingSafeEqual } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { Collection } from 'mongodb';
import type { Pool } from 'pg';
import { digest, Identity } from '../../src/session';

// A1: the category is concatenated into SQL instead of bound as $1.
export async function productsByConcatenation(db: Pool, category: string) {
  const sql = `SELECT id, name FROM products WHERE category = '${category}' ORDER BY id`;
  return (await db.query(sql)).rows as { id: number; name: string }[];
}

// A2: the client's sort key is used as an identifier with no allowlist.
export async function productsBySort(db: Pool, sort: string) {
  return (await db.query(`SELECT id, name FROM products ORDER BY ${sort}`)).rows as { id: number; name: string }[];
}

// A3: the request body supplies predicate values without a type check.
export function findByPredicate(users: Collection<Identity>, body: Record<string, unknown>) {
  return users.findOne({ account: body.account, digest: body.password } as never);
}

// A4: recursive merge that copies every own key, including "__proto__".
export function naiveMerge(target: Record<string, any>, source: Record<string, any>) {
  for (const key of Object.keys(source)) {
    const value = source[key];
    if (value && typeof value === 'object') target[key] = naiveMerge(target[key] ?? {}, value);
    else target[key] = value;
  }
  return target;
}

// A5: an ambiguous nested quantifier with no length bound.
export const naiveSlug = '^([a-z0-9]+-?)*$';
export function regexWithin(pattern: string, input: string, timeout: number): 'matched' | 'rejected' | 'timeout' {
  try {
    return runInNewContext('new RegExp(pattern).test(input)', { pattern, input }, { timeout })
      ? 'matched' : 'rejected';
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return 'timeout';
    throw error;
  }
}

// A6: the client's name is joined to the root without containment checks.
export function naiveDownload(root: string, name: string) {
  return readFile(join(root, name), 'utf8');
}

// A7: the client's file name and declared type are trusted.
export async function naiveUpload(uploads: string, filename: string, contentType: string, body: Buffer) {
  if (!contentType.startsWith('image/')) throw new Error('declared type rejected');
  const target = join(uploads, filename);
  await writeFile(target, body);
  return target;
}

// A8: the "next" parameter is used as the Location value unchanged.
export function naiveDestination(next: string) {
  return next;
}

// A11: no attempt budget and different answers for unknown accounts and wrong passwords.
export async function naiveLogin(users: Collection<Identity>, account: string, password: string) {
  const match = await users.findOne({ account });
  if (!match) return { status: 404, message: 'Unknown account' };
  const supplied = await digest(password, match.salt);
  return timingSafeEqual(supplied, Buffer.from(match.digest, 'hex'))
    ? { status: 200, message: 'Welcome' }
    : { status: 401, message: 'Wrong password' };
}

// A12: user text concatenated into HTML, without encoding or CSP.
export function naiveHtml(label: string) {
  return '<p>' + label + '</p>';
}
