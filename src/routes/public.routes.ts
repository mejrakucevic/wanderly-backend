import { Router } from 'express';
import * as shareLink from '../controllers/share-link.controller.js';
import { rateLimit } from '../middleware/rate-limit.middleware.js';
import type { CreateDb } from '../types/api.js';

/** Pages for people without an account. No sign-in; nothing is cached, indexed or referred. */
export function publicRoutes(createDb: CreateDb) {
  const router = Router();
  router.use(rateLimit({ max: 60, windowMs: 60_000 }));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  router.get('/trips/:token', shareLink.publicTrip(createDb));
  router.get('/trips/:token/cover', shareLink.publicCover(createDb));
  return router;
}
