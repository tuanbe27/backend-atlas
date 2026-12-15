// Test-only Nest app for the HTTP controls A9, A10 and A12.
// Each route keeps the defended contract except the one layer its control removes.
import 'reflect-metadata';
import {
  Controller, Get, Header, HttpCode, Inject, Module, Post, Query, Req, UnauthorizedException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Request } from 'express';
import { site } from '../../src/app';
import { naiveHtml } from './index';

const sessions = Symbol('sessions');

@Controller()
class NaiveBoundary {
  revisions = 0;

  constructor(@Inject(sessions) private readonly known: Set<string>) {}

  // A9: the session cookie is checked, Origin and the CSRF token are not.
  @Post('revision/cookie')
  @HttpCode(200)
  cookie(@Req() req: Request) {
    if (!this.known.has(req.headers.cookie ?? '')) throw new UnauthorizedException();
    return { revision: ++this.revisions };
  }

  @Get('message')
  @Header('X-Content-Type-Options', 'nosniff')
  json(@Query('label') label: string) { return { label }; }

  // A12: user text is concatenated into HTML with no encoding and no CSP header.
  @Get('page')
  @Header('Content-Type', 'text/html; charset=utf-8')
  html(@Query('label') label: string) { return naiveHtml(label); }
}

@Module({})
class NaiveModule {}

// reflectOrigin: A10 removes the allowlist and reflects any Origin with credentials.
export async function naiveApp(cookie: string, reflectOrigin: boolean) {
  const app = await NestFactory.create({
    module: NaiveModule,
    controllers: [NaiveBoundary],
    providers: [{ provide: sessions, useValue: new Set([cookie]) }],
  }, { logger: false, abortOnError: false });
  const allowlist = (origin: string | undefined, allow: (error: Error | null, ok: boolean) => void) =>
    allow(null, origin === site);
  app.enableCors({ origin: reflectOrigin ? true : allowlist, credentials: true });
  await app.listen(0, '127.0.0.1');
  const origin = await app.getUrl();
  return {
    close: () => app.close(),
    request: (route: string, init: RequestInit = {}) =>
      fetch(new URL(route, origin), { ...init, redirect: 'manual', signal: AbortSignal.timeout(10_000) }),
  };
}
