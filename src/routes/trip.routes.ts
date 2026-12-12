import { Router } from 'express';
import * as balance from '../controllers/balance.controller.js';
import * as capsule from '../controllers/capsule.controller.js';
import * as checklist from '../controllers/checklist.controller.js';
import * as member from '../controllers/member.controller.js';
import * as shareLink from '../controllers/share-link.controller.js';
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

// Group spending: who owes whom, and recording paybacks.
router.get('/:id/balances', balance.balances);
router.post('/:id/settlements', balance.settle);

// Public read-only links (owner only).
router.get('/:id/share-links', shareLink.list);
router.post('/:id/share-links', shareLink.create);
router.patch('/:id/share-links/:linkId', shareLink.update);
router.delete('/:id/share-links/:linkId', shareLink.remove);

// Packing and to-do lists.
router.get('/:id/checklists', checklist.listForTrip);
router.post('/:id/checklists', checklist.create);

// Time capsules: messages sealed until a date.
router.get('/:id/capsules', capsule.list);
router.post('/:id/capsules', capsule.create);
router.delete('/:id/capsules/:capsuleId', capsule.remove);
router.post('/:id/capsules/:capsuleId/notes', capsule.addNote);
router.delete('/:id/capsules/:capsuleId/notes', capsule.removeNote);

export default router;
