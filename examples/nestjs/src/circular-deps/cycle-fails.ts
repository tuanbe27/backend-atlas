import 'reflect-metadata';
import { Inject, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

const ORDER = Symbol('order');
const INVOICE = Symbol('invoice');

@Injectable()
class Orders {
  constructor(@Inject(INVOICE) readonly invoices: Invoices & object) {}
}

@Injectable()
class Invoices {
  constructor(@Inject(ORDER) readonly orders: Orders) {}
}

@Module({
  providers: [
    { provide: ORDER, useClass: Orders },
    { provide: INVOICE, useClass: Invoices },
  ],
})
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
