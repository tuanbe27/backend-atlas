import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Lab } from './ports';
import { withinShop } from './tenant';

export async function acceptDelivery(
  lab: Lab, raw?: Buffer, id?: string, time?: string, signature?: string,
) {
  if (!raw || !id || !/^[\w-]{1,64}$/.test(id) || !time || !/^\d{10}$/.test(time)
    || !signature || !/^[a-f0-9]{64}$/.test(signature)) throw new UnauthorizedException();
  const expected = createHmac('sha256', lab.signingKey)
    .update(time + '.' + id + '.').update(raw).digest();
  const supplied = Buffer.from(signature, 'hex');
  if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)
    || Math.abs(lab.clock() - Number(time)) > 300) throw new UnauthorizedException();

  // One signing key and one configured shop per endpoint. No shop field is read from the payload.
  const shop = lab.trust.shop;
  const result = await withinShop(lab.db, shop, client =>
    client.query('INSERT INTO receipts (shop_id, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [shop, id]));
  if (result.rowCount !== 1) throw new ConflictException();
}
