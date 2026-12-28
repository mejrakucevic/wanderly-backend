import { Router, type RequestHandler } from 'express';
import { createAuthController } from '../controllers/auth.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import type { AuthResponse, CreateDb } from '../types/api.js';
import activityRoutes from './activity.routes.js';
import { authRoutes } from './auth.routes.js';
import { publicRoutes } from './public.routes.js';
import { rateLimit } from '../middleware/rate-limit.middleware.js';
import checklistRoutes from './checklist.routes.js';
import cityRoutes from './city.routes.js';
import exploreRoutes from './explore.routes.js';
import * as city from '../controllers/city.controller.js';
import * as balance from '../controllers/balance.controller.js';
import * as social from '../controllers/social.controller.js';
import * as ai from '../controllers/ai.controller.js';
import * as checklist from '../controllers/checklist.controller.js';
import countryRoutes from './country.routes.js';
import diaryRoutes from './diary.routes.js';
import expenseRoutes from './expense.routes.js';
import * as storageCleanup from '../controllers/storage-cleanup.controller.js';
import * as updates from '../controllers/updates.controller.js';
import inviteRoutes from './invite.routes.js';
import profileRoutes from './profile.routes.js';
import tripRoutes from './trip.routes.js';

/** Connects all /api routes. Everything after requireAuth needs a valid token. */
export function apiRoutes(createDb: CreateDb) {
  const authenticate = requireAuth(createDb) as unknown as RequestHandler;
  const router = Router();

  router.use('/auth', authRoutes(createDb, authenticate));
  router.use('/public', publicRoutes(createDb));

  router.use(authenticate);
  router.get('/me', createAuthController(createDb).me);
  // AI planner and chat (Google Gemini free tier): few requests per user, so the free quota lasts.
  const aiLimit = rateLimit({
    max: 10, windowMs: 60_000, key: (_req, res) => (res as AuthResponse).locals.user.id,
    message: 'Too many AI requests. Wait a minute and try again.',
  });
  router.post('/trips/:id/ai/plan', aiLimit, ai.plan);
  router.post('/trips/:id/ai/chat', aiLimit, ai.chat);
  router.use('/trips', tripRoutes);
  router.use('/diary-entries', diaryRoutes);
  router.use('/activities', activityRoutes);
  router.use('/expenses', expenseRoutes);
  router.use('/invites', inviteRoutes);
  router.use('/countries', countryRoutes);
  router.use('/profile', profileRoutes);
  router.use('/checklists', checklistRoutes);
  router.get('/checklist-templates', checklist.templates);
  router.use('/cities', cityRoutes);
  // The free geocoders ask for fair use, so each user gets a modest number of searches.
  const placeLimit = rateLimit({
    max: 30, windowMs: 60_000, key: (_req, res) => (res as AuthResponse).locals.user.id,
    message: 'Too many place searches. Wait a moment and try again.',
  });
  router.get('/places/search', placeLimit, city.searchPlaces);
  router.get('/places/lookup', placeLimit, city.lookup);
  router.get('/places/cities', placeLimit, city.biggestCities);
  router.use('/explore', exploreRoutes);
  router.get('/currencies/rate', balance.rate);

  // The Wanderly feed and people search.
  const searchLimit = rateLimit({
    max: 60, windowMs: 60_000, key: (_req, res) => (res as AuthResponse).locals.user.id,
    message: 'Too many searches. Wait a moment and try again.',
  });
  router.get('/feed', social.feed);
  router.get('/updates', updates.recent);
  router.post('/storage/cleanup', storageCleanup.cleanup);
  router.get('/people', searchLimit, social.search);
  router.get('/people/:id', social.person);
  return router;
}
