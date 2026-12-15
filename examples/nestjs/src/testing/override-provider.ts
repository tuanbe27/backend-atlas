import 'reflect-metadata';
import { Controller, Get, Injectable, UseGuards } from '@nestjs/common';
import { Test } from '@nestjs/testing';

@Injectable()
class Catalog {
  count() { return 3; }
}

@Injectable()
class HasStock {
  constructor(private readonly catalog: Catalog) {}
  canActivate() { return this.catalog.count() > 0; }
}

@Controller()
class Orders {
  constructor(private readonly catalog: Catalog) {}
  @Get()
  @UseGuards(HasStock)
  read() { return { count: this.catalog.count() }; }
}

async function main() {
  const fixture = { count: () => 7 };
  let checks = 0;
  const module = await Test.createTestingModule({
    controllers: [Orders], providers: [Catalog],
  })
    .overrideProvider(Catalog).useValue(fixture)
    .overrideGuard(HasStock).useValue({
      canActivate() { checks++; return fixture.count() > 0; },
    })
    .compile();
  const app = module.createNestApplication({ logger: false });
  try {
    await app.listen(0, '127.0.0.1');
    const response = await fetch(await app.getUrl());
    console.log(response.status, await response.text(), 'guard calls', checks);
  } finally {
    await app.close();
  }
}

void main();
