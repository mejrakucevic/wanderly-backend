import { Router, type RequestHandler } from 'express';
import { createAuthController } from '../controllers/auth.controller.js';
import { rateLimit } from '../middleware/rate-limit.middleware.js';
import type { CreateDb } from '../types/api.js';

const MINUTE = 60_000;
const emailOf = (body: unknown) => (typeof body === 'object' && body && 'email' in body ? String(body.email).trim().toLowerCase().slice(0, 254) : '');

/** Register and login are public; logout needs the signed-in user's token. */
export function authRoutes(createDb: CreateDb, authenticate: RequestHandler) {
  const controller = createAuthController(createDb);
  const router = Router();
  // Password guessing: 10 sign-in tries per email (and 30 per network) every 15 minutes.
  const loginPerEmail = rateLimit({ max: 10, windowMs: 15 * MINUTE, key: (req) => `${req.ip}|${emailOf(req.body)}`, message: 'Too many sign-in attempts. Wait 15 minutes, or reset your password.' });
  const loginPerIp = rateLimit({ max: 30, windowMs: 15 * MINUTE, message: 'Too many sign-in attempts. Please wait 15 minutes.' });
  const registerPerIp = rateLimit({ max: 10, windowMs: 60 * MINUTE, message: 'Too many new accounts from this network. Please try again later.' });
  router.post('/register', registerPerIp, controller.register);
  router.post('/login', loginPerIp, loginPerEmail, controller.login);
  router.post('/logout', authenticate, controller.logout);
  return router;
}
