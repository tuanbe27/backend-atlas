import 'reflect-metadata';
import { Controller, Get, Module, UseGuards } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

const trace = (level: string) => ({
  canActivate() {
    console.log(level);
    return true;
  },
});

@Controller()
@UseGuards(trace('controller'))
class Orders {
  @Get()
  @UseGuards(trace('method'))
  list() { return []; }
}

@Module({ controllers: [Orders] })
class App {}

async function main() {
  const app = await NestFactory.create(App, { logger: false });
  app.useGlobalGuards(trace('global'));
  try {
    await app.listen(0, '127.0.0.1');
    const response = await fetch(await app.getUrl());
    console.log('status', response.status);
  } finally {
    await app.close();
  }
}

void main();
