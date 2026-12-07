import { ApiError } from './api-error.js';

/** Bucket for trip covers and diary photos (supabase/migrations/20261210_trip_photos.sql). */
export const TRIP_PHOTOS_BUCKET = 'trip-photos';
const FILE = /^[A-Za-z0-9_-]{1,100}\.(jpg|jpeg|png|webp)$/;

/** A photo must be a file directly in the user's own folder of the trip: "<trip id>/<user id>/<file>". */
export function checkTripPhotoPath(path: string, tripId: string, userId: string) {
  const [trip, user, file, ...rest] = path.split('/');
  if (trip !== tripId || user !== userId || !file || rest.length > 0 || !FILE.test(file)) {
    throw new ApiError(400, 'The photo must be a file in your own folder of this trip.');
  }
}
