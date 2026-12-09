import { Router, type RequestHandler } from 'express';
import { createAuthController } from '../controllers/auth.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import type { CreateDb } from '../types/api.js';
import activityRoutes from './activity.routes.js';
import { authRoutes } from './auth.routes.js';
import { publicRoutes } from './public.routes.js';
import checklistRoutes from './checklist.routes.js';
import cityRoutes from './city.routes.js';
import exploreRoutes from './explore.routes.js';
import * as city from '../controllers/city.controller.js';
import * as balance from '../controllers/balance.controller.js';
import * as checklist from '../controllers/checklist.controller.js';
import countryRoutes from './country.routes.js';
import diaryRoutes from './diary.routes.js';
import expenseRoutes from './expense.routes.js';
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
  router.get('/places/search', city.searchPlaces);
  router.use('/explore', exploreRoutes);
  router.get('/currencies/rate', balance.rate);
  return router;
}
