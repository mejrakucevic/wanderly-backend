import { Router } from 'express';
import * as city from '../controllers/city.controller.js';

// My cities: /api/cities. Searching for one to add: /api/places/search.
const router = Router();
router.get('/', city.list);
router.post('/', city.create);
router.patch('/:id', city.update);
router.delete('/:id', city.remove);
export default router;
