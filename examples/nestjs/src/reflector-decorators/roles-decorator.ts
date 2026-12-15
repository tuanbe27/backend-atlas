import 'reflect-metadata';
import { Controller, ExecutionContext, Get, Injectable, Module, UseGuards } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';

const Roles = Reflector.createDecorator<string[]>();
type Principal = { role: string };

@Injectable()
class RoleGuard {
  constructor(private readonly reflector: Reflector) {}
  canActivate(ctx: ExecutionContext) {
    const roles = this.reflector.get(Roles, ctx.getHandler());
    const { principal } = ctx.switchToHttp().getRequest<{ principal: Principal }>();
    return roles?.includes(principal.role) ?? false;
  }
}

@Controller()
class Orders {
  @Get()
  @UseGuards(RoleGuard)
  @Roles(['owner'])
  read() { return 'orders'; }
}

@Module({ controllers: [Orders] })
class App {}

async function main() {
  const app = await NestFactory.create(App, { logger: false });
  // Sequential test fixtures, not an authentication mechanism.
  const principals = [{ role: 'staff' }, { role: 'owner' }];
  app.use((req: { principal: Principal }, _res: unknown, next: () => void) => {
    req.principal = principals.shift()!;
    next();
  });
  try {
    await app.listen(0, '127.0.0.1');
    for (const role of ['staff', 'owner']) {
      const response = await fetch(await app.getUrl());
      console.log(role, response.status);
    }
  } finally {
    await app.close();
  }
}

void main();
