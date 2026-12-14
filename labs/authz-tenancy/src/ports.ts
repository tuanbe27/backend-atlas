import type { Pool } from 'pg';

export type Scope = 'loopback' | 'link-local' | 'private' | 'public' | 'unknown';
export interface Target {
  scope: Scope;
  // Opaque, already resolved destination. Never perform a second lookup.
  pin: string;
}

export interface Images {
  resolve(host: string): Promise<Target[]>;
  read(target: Target, url: URL, options: { redirect: 'manual' }): Promise<Response>;
}

export interface Trust {
  issuer: string;
  audience: string;
  shop: string;
  keys(url: URL, options: { redirect: 'manual'; signal: AbortSignal }): Promise<Response>;
}

export interface Lab {
  db: Pool;
  trust: Trust;
  clock(): number; // Unix seconds
  writeLog(line: string): void;
  signingKey: Buffer; // Separate webhook key per shop.
  images: Images;
}
