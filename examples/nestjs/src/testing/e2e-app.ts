import 'reflect-metadata';
import { Controller, Get, Inject } from '@nestjs/common';
import { Test } from '@nestjs/testing';

const CATALOG = Symbol('catalog');
type Catalog = { count(): number };

@Controller('orders')
class Orders {
  constructor(@Inject(CATALOG) private readonly catalog: Catalog) {}
  @Get()
  read() { return { count: this.catalog.count() }; }
}

async function createApp(catalog: Catalog) {
  const module = await Test.createTestingModule({
    controllers: [Orders],
    providers: [{ provide: CATALOG, useValue: catalog }],
  }).compile();
  return module.createNestApplication({ logger: false });
}

async function main() {
  const app = await createApp({ count: () => 7 });
  try {
    await app.listen(0, '127.0.0.1');
    const response = await fetch(await app.getUrl() + '/orders');
    console.log(response.status, await response.text());
  } finally {
    await app.close();
  }
}

void main();
