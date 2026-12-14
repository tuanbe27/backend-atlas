import 'reflect-metadata';
import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode,
  Inject, Module, Post, Query, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import {
  downloadPath, htmlText, localDestination, maxBytes, mergeSettings, products, text,
  uploadName, validSlug,
} from './policies';
import type { Login } from './session';

export const site = 'https://reader.example.test';
const config = Symbol('lab');
export interface Settings {
  db: Pool;
  login: Login;
  downloads: string;
  uploads: string;
  revisions: number;
  bearer: string;
}

@Controller()
class Boundary {
  private readonly sessions = new Map<string, string>();

  constructor(@Inject(config) private readonly lab: Settings) {}

  @Get('products')
  list(@Query() query: Record<string, unknown>) { return products(this.lab.db, query); }

  @Post('settings')
  @HttpCode(200)
  preview(@Body() body: unknown) { return mergeSettings({ display: { theme: 'light' } }, body); }

  @Get('slug')
  slug(@Query('value') value: unknown) {
    if (!validSlug(value)) throw new BadRequestException();
    return { valid: true };
  }

  @Get('download')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  async download(@Query('name') name: unknown) {
    return readFile(await downloadPath(this.lab.downloads, name), 'utf8');
  }

  @Post('upload')
  async upload(@Body() bytes: unknown) {
    const name = uploadName(bytes);
    await writeFile(join(this.lab.uploads, name), bytes as Buffer, { flag: 'wx' });
    return { name };
  }

  @Get('continue')
  redirect(@Query('next') next: unknown, @Res() res: Response) {
    res.redirect(303, localDestination(next));
  }

  @Post('session')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async login(@Req() req: Request, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    await this.lab.login.verify(body, text(req.socket.remoteAddress));
    const session = randomBytes(32).toString('hex');
    const csrf = randomBytes(32).toString('hex');
    this.sessions.set('sid=' + session, csrf);
    res.cookie('sid', session, { secure: true, httpOnly: true, sameSite: 'lax', path: '/' });
    return { csrf };
  }

  @Post('revision/cookie')
  @HttpCode(200)
  cookie(@Req() req: Request) {
    const csrf = this.sessions.get(req.headers.cookie ?? '');
    if (!csrf) throw new UnauthorizedException();
    if (req.headers.origin !== site || req.headers['x-csrf-token'] !== csrf)
      throw new ForbiddenException();
    return { revision: ++this.lab.revisions };
  }

  @Post('revision/bearer')
  @HttpCode(200)
  bearer(@Req() req: Request) {
    if (req.headers.authorization !== 'Bearer ' + this.lab.bearer) throw new UnauthorizedException();
    return { revision: ++this.lab.revisions };
  }

  @Get('message')
  @Header('X-Content-Type-Options', 'nosniff')
  json(@Query('label') label: unknown) { return { label: text(label) }; }

  @Get('page')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'")
  html(@Query('label') label: unknown) { return '<p>' + htmlText(label) + '</p>'; }
}

@Module({})
class App {}

export async function createApp(lab: Settings) {
  const app = await NestFactory.create<NestExpressApplication>({
    module: App,
    controllers: [Boundary],
    providers: [{ provide: config, useValue: lab }],
  }, { logger: false, abortOnError: false });
  app.enableCors({ origin: (origin, allow) => allow(null, origin === site), credentials: true });
  app.useBodyParser('raw', { type: 'application/octet-stream', limit: maxBytes });
  await app.listen(0, '127.0.0.1');
  return app;
}
