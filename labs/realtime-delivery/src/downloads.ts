import { Injectable } from '@nestjs/common';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { IncomingMessage, ServerResponse } from 'node:http';

export const FILE = Buffer.from('download the rest of the file');
const hash = createHash('sha256').update(FILE).digest('hex');
export const ASSET = '/asset.' + hash.slice(0, 12) + '.txt';

@Injectable()
export class Downloads {
  private readonly key = randomBytes(32);

  private mac(pathAndQuery: string) {
    return createHmac('sha256', this.key).update(pathAndQuery).digest();
  }

  sign(path: string, size: string, expiry: number) {
    const target = path + '?' + new URLSearchParams({ size, exp: String(expiry) });
    return target + '&sig=' + this.mac(target).toString('hex');
  }

  // The lab signs exact request-target bytes. It never maps a path to the filesystem.
  accepts(target: string, now: number) {
    const parts = /^(\/files\/[a-z]+\?size=[a-z]+&exp=(\d+))&sig=([a-f0-9]{64})$/.exec(target);
    return !!parts && Number.isSafeInteger(Number(parts[2])) && now < Number(parts[2]) &&
      timingSafeEqual(this.mac(parts[1]), Buffer.from(parts[3], 'hex'));
  }

  asset(req: IncomingMessage, res: ServerResponse, ignoreRanges: boolean) {
    const tag = '"' + hash + '"';
    res.setHeader('Cache-Control', 'public, max-age=31536000');
    res.setHeader('ETag', tag);
    if (req.headers['if-none-match'] === tag) return res.writeHead(304).end();
    const range = req.headers.range;
    if (!range || ignoreRanges) return res.end(FILE);
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    const len = FILE.byteLength;
    const invalid = () => res.writeHead(416, { 'Content-Range': 'bytes */' + len }).end();
    if (!match || (!match[1] && !match[2])) return invalid();
    const start = match[1] ? Number(match[1]) : Math.max(0, len - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(len - 1, Number(match[2])) : len - 1;
    if (start > end || start >= len) return invalid();
    return res.writeHead(206, { 'Content-Range': 'bytes ' + start + '-' + end + '/' + len })
      .end(FILE.subarray(start, end + 1));
  }
}
