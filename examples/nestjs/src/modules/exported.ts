import 'reflect-metadata';
import { Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

@Injectable()
class Catalog {
  count() { return 3; }
}

@Module({ providers: [Catalog], exports: [Catalog] })
class CatalogModule {}

@Injectable()
class Orders {
  constructor(readonly catalog: Catalog) {}
}

@Module({ imports: [CatalogModule], providers: [Orders] })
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
