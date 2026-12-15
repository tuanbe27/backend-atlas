import 'reflect-metadata';
import { Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';

@Injectable()
class Catalog {
  count() { return 3; }
}

@Injectable()
class Orders {
  constructor(private readonly catalog: Catalog) {}
  available() { return this.catalog.count(); }
}

async function main() {
  const module = await Test.createTestingModule({ providers: [Orders] })
    .useMocker(token => {
      if (token === Catalog) return { count: () => 7 };
      throw new Error('Unexpected dependency');
    })
    .compile();
  try {
    console.log('available', module.get(Orders).available());
  } finally {
    await module.close();
  }
}

void main();
