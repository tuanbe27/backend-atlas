import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { required } from './config';

export function encryptionKey(): Buffer {
  const raw = required('TOKEN_ENC_KEY');
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32 || key.toString('base64') !== raw) throw new Error('Invalid config: TOKEN_ENC_KEY');
  return key;
}
export function encrypt(value: string, key = encryptionKey()): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}
export function decrypt(value: Buffer, key = encryptionKey()): string {
  const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
  decipher.setAuthTag(value.subarray(12, 28));
  return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8');
}
