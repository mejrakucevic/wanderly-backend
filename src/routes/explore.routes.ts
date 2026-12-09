import { Router } from 'express';
import * as explore from '../controllers/explore.controller.js';

// Real information about destinations for the Explore tab (signed-in users only, like all /api routes).
const router = Router();
router.get('/featured', explore.featured);
router.get('/holidays', explore.holidays);
router.get('/countries/:code', explore.country);
router.get('/places/:title', explore.place);
router.get('/cover', explore.cover);
export default router;
