import 'reflect-metadata';
import { Global, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

@Injectable()
class Catalog {
  count() { return 3; }
}

@Global()
@Module({ providers: [Catalog], exports: [Catalog] })
class CatalogModule {}

@Injectable()
class Orders {
  constructor(readonly catalog: Catalog) {}
}

@Module({ providers: [Orders] })
class OrdersModule {}

@Module({ imports: [CatalogModule, OrdersModule] })
class App {}

async function main() {
  const app = await NestFactory.createApplicationContext(App, { logger: false });
  try {
    console.log('items', app.get(Orders).catalog.count());
  } finally {
    await app.close();
  }
}

void main();
