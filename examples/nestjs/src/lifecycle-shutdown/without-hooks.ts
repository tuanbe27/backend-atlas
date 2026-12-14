import 'reflect-metadata';
import { Controller, Get, Module, Res } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

declare const __filename: string;
declare const process: {
  send?: (message: string) => void;
  once(event: 'message', handler: () => void): void;
};
declare function require(name: 'node:child_process'): {
  fork(file: string): {
    on(event: 'message', cb: (message: string) => void): void;
    once(event: 'close', cb: (code: number | null, signal: string | null) => void): void;
    send(message: string): void;
    kill(signal: 'SIGTERM'): void;
  };
};

@Controller()
class Orders {
  @Get()
  async read(@Res({ passthrough: true }) res: { once(event: 'finish', cb: () => void): void }) {
    res.once('finish', () => console.log('response finished'));
    await new Promise<void>(release => {
      process.once('message', release);
      process.send!('in flight');
    });
    return 'done';
  }

  onModuleDestroy() { process.send!('onModuleDestroy'); }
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

  const child = require('node:child_process').fork(__filename);
  let response: Promise<string> | undefined;
  child.on('message', message => {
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
