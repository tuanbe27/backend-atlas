import type { RequestHandler } from 'express';
import pino from 'pino';
import type { Lab } from './ports';

export function audit(write: Lab['writeLog']): RequestHandler {
  const log = pino({ base: null, timestamp: false }, { write });
  return (_req, res, next) => {
    // Never serialize a request, URL, identity, header or exception.
    res.once('finish', () => {
      log.info({ event: 'request.completed', status: res.statusCode });
    });
    next();
  };
}
