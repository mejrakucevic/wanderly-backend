import { Router } from 'express';
import * as member from '../controllers/member.controller.js';

// Invite links: /api/invites/<token>. Signing in is required to see or accept one.
const router = Router();
router.get('/:token', member.previewInvite);
router.post('/:token/accept', member.acceptInvite);
export default router;
