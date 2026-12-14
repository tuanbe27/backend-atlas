import 'reflect-metadata';
import { Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

@Injectable()
class Totals {
  sum(prices: number[]) { return prices.reduce((total, price) => total + price, 0); }
}

@Injectable()
class Orders {
  constructor(readonly totals: Totals) {}
}

@Injectable()
class Invoices {
  constructor(readonly totals: Totals) {}
}

@Module({ providers: [Orders, Invoices, Totals] })
class App {}

async function main() {
  const app = await NestFactory.createApplicationContext(App, { logger: false });
  try {
    const orders = app.get(Orders);
    const invoices = app.get(Invoices);
    console.log('shared totals', orders.totals === invoices.totals);
    console.log('sum', invoices.totals.sum([2, 3]));
  } finally {
    await app.close();
  }
}

void main();
