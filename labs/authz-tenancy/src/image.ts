import { BadRequestException } from '@nestjs/common';
import type { Images } from './ports';

export async function imageSize(images: Images, value: unknown) {
  try {
    if (typeof value !== 'string' || value.length > 512) throw new BadRequestException();
    const url = new URL(value);
    if (url.origin !== 'https://images.example.test' || url.username || url.password
      || url.search || url.hash || !/^\/[a-z0-9_-]+\.png$/.test(url.pathname)) {
      throw new BadRequestException();
    }
    const answers = await images.resolve(url.hostname);
    if (!answers.length || answers.some(answer => answer.scope !== 'public' || !answer.pin)) {
      throw new BadRequestException();
    }
    // The lab transport only reads from a synthetic pinned destination. It has no network access.
    const result = await images.read(answers[0], url, { redirect: 'manual' });
    if (result.status !== 200 || result.redirected || result.headers.get('content-type') !== 'image/png') {
      throw new BadRequestException();
    }
    return { bytes: (await result.arrayBuffer()).byteLength };
  } catch {
    throw new BadRequestException();
  }
}
