import { Router } from 'express';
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

export default router;
