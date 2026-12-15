import 'reflect-metadata';
import { forwardRef, Inject, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

@Injectable()
class Orders {
  constructor(@Inject(forwardRef(() => Invoices)) readonly invoices: Invoices & object) {}
}

@Injectable()
class Invoices {
  constructor(@Inject(forwardRef(() => Orders)) readonly orders: Orders) {}
}

@Module({ providers: [Orders, Invoices] })
class App {}

async function main() {
  const app = await NestFactory.createApplicationContext(App, { logger: false });
  try {
    const orders = app.get(Orders);
    console.log('round trip', orders.invoices.orders === orders);
  } finally {
    await app.close();
  }
}

void main();
