import 'reflect-metadata';
import {
  ArgumentsHost, BadRequestException, CallHandler, Catch, Controller,
  ExecutionContext, Get, Module, Param, UseFilters, UseGuards,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { tap } from 'rxjs';

@Catch(BadRequestException)
class InvalidInput {
  catch(error: BadRequestException, host: ArgumentsHost) {
    console.log('filter', error.constructor.name);
    host.switchToHttp().getResponse().status(error.getStatus()).end();
  }
}

@Controller()
@UseFilters(InvalidInput)
class Orders {
  @Get('private')
  @UseGuards({ canActivate: () => false })
  privateOrder() { return 'unreachable'; }

  @Get(':id')
  read(@Param('id', {
    transform() { console.log('pipe'); throw new BadRequestException(); },
  }) id: string) { return id; }
}

@Module({ controllers: [Orders] })
class App {}

async function main() {
  const app = await NestFactory.create(App, { logger: false });
  app.useGlobalInterceptors({
    intercept(_ctx: ExecutionContext, next: CallHandler) {
      console.log('interceptor before');
      return next.handle().pipe(tap(() => console.log('interceptor after')));
    },
  });
  try {
    await app.listen(0, '127.0.0.1');
    for (const path of ['/invalid', '/private']) {
      const response = await fetch(await app.getUrl() + path);
      console.log(path, response.status);
    }
  } finally {
    await app.close();
  }
}

void main();
