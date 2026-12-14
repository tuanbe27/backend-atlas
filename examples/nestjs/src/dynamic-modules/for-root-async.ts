import 'reflect-metadata';
import { DynamicModule, FactoryProvider, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

const PREFIX = Symbol('prefix');
const LABEL = Symbol('label');
let calls = 0;

@Module({ providers: [{ provide: PREFIX, useValue: 'atlas' }], exports: [PREFIX] })
class Config {}

@Module({})
class Labels {
  static forRootAsync(options: Pick<FactoryProvider<string>, 'inject' | 'useFactory'>): DynamicModule {
    return {
      module: Labels,
      imports: [Config],
      providers: [{ provide: LABEL, ...options }],
      exports: [LABEL],
    };
  }
}

@Module({
  imports: [
    Labels.forRootAsync({
      inject: [PREFIX],
      useFactory: async (prefix: string) => {
        calls++;
        return prefix + ':orders';
      },
    }),
  ],
})
class App {}

async function main() {
  const app = await NestFactory.createApplicationContext(App, { logger: false });
  try {
    console.log(app.get(LABEL), app.get(LABEL));
    console.log('factory calls', calls);
  } finally {
    await app.close();
  }
}

void main();
