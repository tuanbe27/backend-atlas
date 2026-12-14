import 'reflect-metadata';
import { Controller, Get, Injectable, Module, Scope } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

@Injectable({ scope: Scope.REQUEST })
class RequestContext {}

let controllers = 0;
@Controller()
class Orders {
  constructor(readonly ctx: RequestContext) { controllers++; }
  @Get()
  list() { return []; }
}

@Module({ controllers: [Orders], providers: [RequestContext] })
class App {}

async function main() {
  const app = await NestFactory.create(App, { logger: false });
  try {
    await app.listen(0, '127.0.0.1');
    for (let i = 0; i < 3; i++) {
      const response = await fetch(await app.getUrl());
      console.log(response.status, 'controller constructors', controllers);
    }
  } finally {
    await app.close();
  }
}

void main();
