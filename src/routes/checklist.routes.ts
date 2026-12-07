import { Router } from 'express';
import * as checklist from '../controllers/checklist.controller.js';

// Lists by ID: /api/checklists/:id. A trip's lists are under /api/trips/:id/checklists.
const router = Router();
router.get('/:id', checklist.getOne);
router.patch('/:id', checklist.rename);
router.delete('/:id', checklist.remove);
router.post('/:id/items', checklist.addListItems);
router.patch('/:id/items/:itemId', checklist.updateListItem);
router.delete('/:id/items/:itemId', checklist.removeListItem);
router.post('/:id/reset', checklist.reset);
export default router;
