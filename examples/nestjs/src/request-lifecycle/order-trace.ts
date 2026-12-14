import 'reflect-metadata';
import { CallHandler, Controller, ExecutionContext, Get, Module, Param } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { tap } from 'rxjs';

@Controller()
class Orders {
  @Get(':id')
  read(@Param('id') id: string) {
    console.log('handler', id);
    return id;
  }
}

@Module({ controllers: [Orders] })
class App {}

async function main() {
  const app = await NestFactory.create(App, { logger: false });
  app.use((_req: unknown, _res: unknown, next: () => void) => {
    console.log('middleware');
    next();
  });
  app.useGlobalGuards({ canActivate() { console.log('guard'); return true; } });
  app.useGlobalInterceptors({
    intercept(_ctx: ExecutionContext, next: CallHandler) {
      console.log('interceptor before');
      return next.handle().pipe(tap(() => console.log('interceptor after')));
    },
  });
  app.useGlobalPipes({ transform(value: string) { console.log('pipe'); return value; } });
  try {
    await app.listen(0, '127.0.0.1');
    const response = await fetch(await app.getUrl() + '/42');
    if (await response.text() !== '42') throw new Error('Unexpected response');
  } finally {
    await app.close();
  }
}

void main();
