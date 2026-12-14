import 'reflect-metadata';
import { Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

@Injectable()
class Catalog {
  count() { return 3; }
}

@Module({ providers: [Catalog] })
class CatalogModule {}

@Injectable()
class Orders {
  constructor(readonly catalog: Catalog) {}
}

@Module({ imports: [CatalogModule], providers: [Orders] })
class App {}

async function main() {
  try {
    const app = await NestFactory.createApplicationContext(App, {
      logger: false,
      abortOnError: false,
    });
    await app.close();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    console.log(error.constructor.name);
    console.log(error.message.split(/\r?\n/)[0]);
    return;
  }
  throw new Error('Expected initialization to fail');
}

void main();
