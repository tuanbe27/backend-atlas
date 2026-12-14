import 'reflect-metadata';
import { ConfigurableModuleBuilder, Inject, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

type Options = { prefix: string };
const { ConfigurableModuleClass, MODULE_OPTIONS_TOKEN } = new ConfigurableModuleBuilder<Options>()
  .setClassMethodName('forRoot')
  .setExtras({ isGlobal: false }, (definition, extras) => ({
    ...definition,
    global: extras.isGlobal,
  }))
  .build();

@Module({ exports: [MODULE_OPTIONS_TOKEN] })
class Labels extends ConfigurableModuleClass {}

@Injectable()
class Orders {
  constructor(@Inject(MODULE_OPTIONS_TOKEN) readonly options: Options) {}
}

@Module({ providers: [Orders] })
class OrdersModule {}

@Module({ imports: [Labels.forRoot({ prefix: 'atlas', isGlobal: true }), OrdersModule] })
class App {}

async function main() {
  const app = await NestFactory.createApplicationContext(App, { logger: false });
  try {
    console.log('injected options', JSON.stringify(app.get(Orders).options));
  } finally {
    await app.close();
  }
}

void main();
