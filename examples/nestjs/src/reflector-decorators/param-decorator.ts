import 'reflect-metadata';
import {
  applyDecorators, Controller, createParamDecorator, ExecutionContext, Get, Header, Module,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

type User = { id: string };
const Principal = createParamDecorator((_data: unknown, ctx: ExecutionContext) =>
  ctx.switchToHttp().getRequest<{ principal: User }>().principal,
);
const Profile = () => applyDecorators(Get('me'), Header('Cache-Control', 'no-store'));

@Controller()
class Users {
  @Profile()
  read(@Principal() user: User) { return user.id; }
}

@Module({ controllers: [Users] })
class App {}

async function main() {
  const app = await NestFactory.create(App, { logger: false });
  app.use((req: { principal: User }, _res: unknown, next: () => void) => {
    req.principal = { id: 'fixture-user' };
    next();
  });
  try {
    await app.listen(0, '127.0.0.1');
    const response = await fetch(await app.getUrl() + '/me');
    console.log(response.status, response.headers.get('cache-control'), await response.text());
  } finally {
    await app.close();
  }
}

void main();
