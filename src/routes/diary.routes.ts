import { Router } from 'express';
import * as controller from '../controllers/diary.controller.js';
import * as photo from '../controllers/photo.controller.js';

const router = Router();

router.get('/', controller.list);
router.get('/:id', controller.getOne);
router.post('/', controller.create);
router.patch('/:id', controller.update);
router.delete('/:id', controller.remove);

// Photos of an entry (the file is uploaded to Storage by the app first).
router.get('/:id/photos', photo.list);
router.post('/:id/photos', photo.add);
router.delete('/:id/photos/:photoId', photo.remove);

export default router;
