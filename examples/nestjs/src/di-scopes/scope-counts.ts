import 'reflect-metadata';
import { Controller, Get, Injectable, Module, Scope } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

const counts = { DEFAULT: 0, REQUEST: 0, TRANSIENT: 0 };

@Injectable({ scope: Scope.TRANSIENT })
class Stamp {
  constructor() { counts.TRANSIENT++; }
}

@Injectable()
class Catalog {
  constructor(readonly stamp: Stamp) { counts.DEFAULT++; }
}

@Injectable()
class Pricing {
  constructor(readonly stamp: Stamp) {}
}

@Injectable({ scope: Scope.REQUEST })
class Context {
  constructor() { counts.REQUEST++; }
}

@Controller()
class Orders {
  constructor(readonly catalog: Catalog, readonly pricing: Pricing, readonly ctx: Context) {}
  @Get()
  list() { return this.catalog.stamp !== this.pricing.stamp; }
}

@Module({ controllers: [Orders], providers: [Stamp, Catalog, Pricing, Context] })
class App {}

async function main() {
  const app = await NestFactory.create(App, { logger: false });
  try {
    await app.listen(0, '127.0.0.1');
    for (let i = 0; i < 3; i++) {
      const response = await fetch(await app.getUrl());
      if (await response.text() !== 'true') throw new Error('Expected distinct stamps');
    }
    console.log(JSON.stringify(counts));
  } finally {
    await app.close();
  }
}

void main();
