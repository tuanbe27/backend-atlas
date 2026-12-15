import 'reflect-metadata';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';

const Roles = Reflector.createDecorator<string[]>();

@Controller()
@Roles(['staff'])
class Orders {
  @Get()
  @Roles(['owner'])
  read() { return 'orders'; }
}

@Module({ controllers: [Orders] })
class App {}

async function main() {
  const app = await NestFactory.createApplicationContext(App, { logger: false });
  try {
    const reflector = app.get(Reflector);
    const targets = [Orders.prototype.read, Orders];
    console.log('override', reflector.getAllAndOverride(Roles, targets).join(','));
    console.log('merge', reflector.getAllAndMerge(Roles, targets).join(','));
  } finally {
    await app.close();
  }
}

void main();
