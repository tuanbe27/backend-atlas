import 'reflect-metadata';
import { Controller, Get, Module, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { fork } from 'node:child_process';
import type { ServerResponse } from 'node:http';

@Controller()
class Orders {
  @Get()
  async read(@Res({ passthrough: true }) res: ServerResponse) {
    res.once('finish', () => console.log('response finished'));
    await new Promise<void>(release => {
      process.once('message', release);
      process.send!('in flight');
    });
    return 'done';
  }

  onModuleDestroy() { process.send!('onModuleDestroy'); }
  // Runs after the HTTP server has closed: the place for resources in-flight requests still use.
  onApplicationShutdown() { console.log('onApplicationShutdown'); }
}

@Module({ controllers: [Orders] })
class App {}

async function main() {
  if (process.send) {
    const app = await NestFactory.create(App, { logger: false });
    // No enableShutdownHooks(): default SIGTERM behavior.
    await app.listen(0, '127.0.0.1');
    return process.send(await app.getUrl());
  }

  const child = fork(__filename);
  let response: Promise<string> | undefined;
  child.on('message', (message: string) => {
    if (message.startsWith('http://')) {
      response = fetch(message, { headers: { connection: 'close' } })
        .then(async res => res.status + ' ' + await res.text(), () => 'interrupted');
    } else {
      console.log(message);
      if (message === 'in flight') child.kill('SIGTERM');
      if (message === 'onModuleDestroy') child.send('release');
    }
  });
  const exit = await new Promise(resolve => child.once('close', (code, signal) => resolve(signal ?? code)));
  console.log('request', await response);
  console.log('exit', exit);
}

void main();
