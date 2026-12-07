import { Router } from 'express';
import * as checklist from '../controllers/checklist.controller.js';
import * as member from '../controllers/member.controller.js';
import * as controller from '../controllers/trip.controller.js';

const router = Router();

router.get('/', controller.list);
router.get('/:id', controller.getOne);
router.post('/', controller.create);
router.patch('/:id', controller.update);
router.delete('/:id', controller.remove);

// Sharing: members and invite links.
router.get('/:id/members', member.list);
router.patch('/:id/members/:userId', member.updateRole);
router.delete('/:id/members/:userId', member.remove);
router.get('/:id/invites', member.listInvites);
router.post('/:id/invites', member.createInviteLink);
router.delete('/:id/invites/:inviteId', member.revokeInvite);

// Packing and to-do lists.
router.get('/:id/checklists', checklist.listForTrip);
router.post('/:id/checklists', checklist.create);

export default router;
