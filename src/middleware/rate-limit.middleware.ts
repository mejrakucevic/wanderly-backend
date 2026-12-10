import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../utils/api-error.js';

/**
 * At most `max` requests per `windowMs` from one key (the client's IP by default). Kept in memory,
 * which is enough for one server process.
 */
export function rateLimit({ max, windowMs, key = (req: Request) => req.ip ?? 'unknown', message = 'Too many requests. Please wait a minute.' }: {
  max: number;
  windowMs: number;
  key?: (req: Request, res: Response) => string;
  message?: string;
}) {
  const hits = new Map<string, { count: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (hits.size > 10000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
    const id = key(req, res);
    const entry = hits.get(id);
    if (!entry || entry.reset <= now) {
      hits.set(id, { count: 1, reset: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((entry.reset - now) / 1000)));
      return next(new ApiError(429, message));
    }
    next();
  };
}
