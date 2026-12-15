import 'reflect-metadata';
import { Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

@Injectable()
class Resource {
  onModuleInit() { console.log('onModuleInit'); }
  onApplicationBootstrap() { console.log('onApplicationBootstrap'); }
  onModuleDestroy() { console.log('onModuleDestroy'); }
  beforeApplicationShutdown() { console.log('beforeApplicationShutdown'); }
  onApplicationShutdown() { console.log('onApplicationShutdown'); }
}

@Module({ providers: [Resource] })
class App {}

async function main() {
  const app = await NestFactory.createApplicationContext(App, { logger: false });
  await app.close();
}

void main();
