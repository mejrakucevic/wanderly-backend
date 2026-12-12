import { z } from 'zod';
import { date } from './common.validator.js';

const noteFields = {
  message: z.string().trim().max(2000).default(''),
  // A file already uploaded to your own folder of the trip: "<trip id>/<user id>/<file>".
  photo_path: z.string().min(1).max(300).nullable().optional(),
};
const NOT_EMPTY = 'Write a message or add a photo.';
const hasContent = (note: { message: string; photo_path?: string | null }) => Boolean(note.message || note.photo_path);

/** A message (and/or photo) to seal in a capsule. */
export const capsuleNote = z.strictObject(noteFields).refine(hasContent, NOT_EMPTY);
/** A new capsule with your message as its first one. */
export const createCapsule = z.strictObject({
  title: z.string().trim().min(1).max(100),
  opens_on: date,
  ...noteFields,
}).refine(hasContent, NOT_EMPTY);

export type CapsuleNote = z.infer<typeof capsuleNote>;
export type CreateCapsule = z.infer<typeof createCapsule>;
