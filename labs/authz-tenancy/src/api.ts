import 'reflect-metadata';
import {
  BadRequestException, Body, CanActivate, Controller, ExecutionContext, Get, Headers,
  HttpCode, Inject, Injectable, Module, NotFoundException, Param, Patch, Post, Req,
  UseGuards, type RawBodyRequest,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Request } from 'express';
import type { Lab } from './ports';
import { audit } from './audit';
import { imageSize } from './image';
import { authenticate, type Principal } from './jwt';
import { withinShop } from './tenant';
import { acceptDelivery } from './webhook';

const SERVICES = Symbol('shop services');
type Authenticated = Request & { principal: Principal };

@Injectable()
class IdentityGuard implements CanActivate {
  constructor(@Inject(SERVICES) private readonly lab: Lab) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Authenticated>();
    req.principal = await authenticate(req.headers.authorization, this.lab.trust, this.lab.clock);
    return true;
  }
}

@Injectable()
class OwnerGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    return context.switchToHttp().getRequest<Authenticated>().principal?.role === 'owner';
  }
}

function displayName(body: unknown) {
  if (!body || typeof body !== 'object' || !('displayName' in body)
    || typeof body.displayName !== 'string') throw new BadRequestException();
  const name = body.displayName.trim();
  if (!name || name.length > 64) throw new BadRequestException();
  return name;
}

function found<T>(rows: T[]): T {
  if (!rows.length) throw new NotFoundException();
  return rows[0];
}

@Controller()
@UseGuards(IdentityGuard)
class ShopController {
  constructor(@Inject(SERVICES) private readonly lab: Lab) {}

  @Get('orders/:id')
  read(@Req() { principal }: Authenticated, @Param('id') id: string) {
    const { shop } = principal;
    return withinShop(this.lab.db, shop, async client => {
      const { rows } = await client.query(
        'SELECT id, description, refunded FROM orders WHERE shop_id = $1 AND id = $2', [shop, id]);
      return found(rows);
    });
  }

  @Post('orders/:id/refund')
  @HttpCode(200)
  @UseGuards(OwnerGuard)
  refund(@Req() { principal }: Authenticated, @Param('id') id: string) {
    const { shop } = principal;
    return withinShop(this.lab.db, shop, async client => {
      const { rows } = await client.query(
        'UPDATE orders SET refunded = true WHERE shop_id = $1 AND id = $2 RETURNING id, refunded', [shop, id]);
      return found(rows);
    });
  }

  @Get('me')
  profile(@Req() { principal }: Authenticated) {
    const { shop, sub, role } = principal;
    return withinShop(this.lab.db, shop, async client => {
      const { rows } = await client.query(
        'SELECT display_name FROM profiles WHERE shop_id = $1 AND subject = $2', [shop, sub]);
      return { displayName: found(rows).display_name, role };
    });
  }

  @Patch('me')
  rename(@Req() { principal }: Authenticated, @Body() body: unknown) {
    const { shop, sub, role } = principal;
    const name = displayName(body); // The only writable profile field.
    return withinShop(this.lab.db, shop, async client => {
      const { rows } = await client.query(
        'UPDATE profiles SET display_name = $3 WHERE shop_id = $1 AND subject = $2 RETURNING display_name',
        [shop, sub, name]);
      return { displayName: found(rows).display_name, role };
    });
  }

  @Post('image')
  @HttpCode(200)
  image(@Body('url') url: unknown) {
    return imageSize(this.lab.images, url);
  }
}

@Controller()
class WebhookController {
  constructor(@Inject(SERVICES) private readonly lab: Lab) {}

  @Post('webhook')
  @HttpCode(202)
  async webhook(
    @Req() req: RawBodyRequest<Request>, @Headers('x-event') id?: string,
    @Headers('x-time') time?: string, @Headers('x-signature') signature?: string,
  ) {
    await acceptDelivery(this.lab, req.rawBody, id, time, signature);
    return { accepted: true };
  }
}

@Module({})
class AppModule {}

export async function createApp(lab: Lab) {
  const app = await NestFactory.create({
    module: AppModule,
    providers: [{ provide: SERVICES, useValue: lab }],
    controllers: [ShopController, WebhookController],
  }, { rawBody: true, logger: false, abortOnError: false });
  app.use(audit(lab.writeLog));
  return app;
}
