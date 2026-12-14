import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Lab } from './ports';

@Module({})
class AppModule {}

export function createApp(_lab: Lab) {
  return NestFactory.create(AppModule, { rawBody: true, logger: false });
}
