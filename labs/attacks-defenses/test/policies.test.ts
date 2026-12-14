import { BadRequestException } from '@nestjs/common';
import { localDestination, mergeSettings, validSlug } from '../src/policies';
import { Limits, windowMs } from '../src/session';

test('dictionary merge copies leaves into fresh null-prototype dictionaries', () => {
  const base = { nested: { first: 'one' } };
  const copy = mergeSettings(base, { nested: { second: 'two' } });
  expect(Object.getPrototypeOf(copy)).toBeNull();
  expect(Object.getPrototypeOf(copy.nested!)).toBeNull();
  expect(copy.nested).toEqual({ first: 'one', second: 'two' });
  expect(base).toEqual({ nested: { first: 'one' } });
  expect(() => mergeSettings({}, { nested: ['not a dictionary'] })).toThrow(BadRequestException);
});

test('reject non-string labels and non-catalog destinations', () => {
  expect(validSlug(['entry'])).toBe(false);
  expect(validSlug('a'.repeat(48))).toBe(true);
  expect(validSlug('a'.repeat(49))).toBe(false);
  expect(localDestination('/orders')).toBe('/orders');
  expect(() => localDestination('/unknown')).toThrow(BadRequestException);
});

test('account and IP each have an independent fixed window', () => {
  const limits = new Limits();
  const spend = (i: number) => limits.take('reader', 'host-' + i, 0);
  expect([1, 2, 3, 4].map(spend)).toEqual([true, true, true, false]);
  const hosts = new Limits();
  expect(Array.from({ length: 7 }, (_, i) => hosts.take('user-' + i, 'one', 1)))
    .toEqual([true, true, true, true, true, true, false]);
  expect(limits.take('reader', 'one', windowMs - 1)).toBe(false);
  expect(limits.take('reader', 'one', windowMs)).toBe(true);
  expect(hosts.take('user-6', 'one', windowMs)).toBe(true);
});
