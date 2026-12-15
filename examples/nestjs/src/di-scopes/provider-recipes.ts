import 'reflect-metadata';
import { Inject, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

const PREFIX = Symbol('prefix');
const LABEL = Symbol('label');
const PRINTER = Symbol('printer');
const ALIAS = Symbol('alias');

@Injectable()
class Printer {
  constructor(@Inject(LABEL) readonly label: string) {}
}

@Module({
  providers: [
    { provide: PREFIX, useValue: 'atlas' },
    { provide: LABEL, inject: [PREFIX], useFactory: (prefix: string) => prefix + ':orders' },
    { provide: PRINTER, useClass: Printer },
    { provide: ALIAS, useExisting: PRINTER },
  ],
})
class App {}

async function main() {
  const app = await NestFactory.createApplicationContext(App, { logger: false });
  try {
    const printer = app.get<Printer>(PRINTER);
    console.log(printer.label);
    console.log('same instance', printer === app.get(ALIAS));
  } finally {
    await app.close();
  }
}

void main();
