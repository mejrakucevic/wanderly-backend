import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import { createSecretToken, hashSecretToken } from '../utils/secret-token.js';
import type { CreateInvite } from '../validators/member.validator.js';
import { getTripAccess, requireTripRole, withRole, type TripRole } from './access.service.js';

const INVALID_INVITE = 'This invite link is invalid or has expired.';
const INVITE_FIELDS = 'id,trip_id,role,max_uses,uses,expires_at,created_at';

/** Everyone in the trip with their email and role, owner first (any member). */
export async function listMembers(db: Db, userId: string, tripId: string) {
  await requireTripRole(db, userId, tripId, 'viewer');
  const { data, error } = await db.rpc('list_trip_members', { p_trip_id: tripId });
  throwIfDbError(error);
  const rank = (role: string) => (role === 'owner' ? 0 : 1);
  return [...(data ?? [])].sort((a, b) => rank(a.role) - rank(b.role) || a.joined_at.localeCompare(b.joined_at));
}

/** The owner changes a member's role. */
export async function updateMemberRole(db: Db, userId: string, tripId: string, memberId: string, role: 'editor' | 'viewer') {
  const { trip } = await requireTripRole(db, userId, tripId, 'owner');
  if (memberId === trip.user_id) throw new ApiError(400, 'The owner’s role cannot change.');
  const { data, error } = await db.from('trip_members').update({ role }).eq('trip_id', tripId).eq('user_id', memberId).select('user_id,role').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, 'Member not found.');
  return data;
}

/** The owner removes someone, or a member leaves (memberId = their own ID). */
export async function removeMember(db: Db, userId: string, tripId: string, memberId: string) {
  const { trip, role } = await requireTripRole(db, userId, tripId, 'viewer');
  if (memberId === trip.user_id) throw new ApiError(400, 'The owner cannot leave the trip. Delete it instead.');
  if (memberId !== userId && role !== 'owner') throw new ApiError(403, 'Only the owner can remove people.');
  const { data, error } = await db.from('trip_members').delete().eq('trip_id', tripId).eq('user_id', memberId).select('user_id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, 'Member not found.');
}

/**
 * Creates an invite link. The secret token is returned only here, once; the database keeps
 * only its SHA-256 hash, so a database leak does not reveal working links.
 */
export async function createInvite(db: Db, userId: string, tripId: string, input: CreateInvite) {
  await requireTripRole(db, userId, tripId, 'owner');
  const token = createSecretToken();
  const expiresAt = new Date(Date.now() + input.expires_in_days * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await db.from('trip_invites').insert({
    trip_id: tripId, token_hash: hashSecretToken(token), role: input.role, max_uses: input.max_uses ?? null, expires_at: expiresAt, created_by: userId,
  }).select(INVITE_FIELDS).single();
  throwIfDbError(error);
  return { ...data, token };
}

/** Links that have not expired yet, without tokens (owner only). */
export async function listInvites(db: Db, userId: string, tripId: string) {
  await requireTripRole(db, userId, tripId, 'owner');
  const { data, error } = await db.from('trip_invites').select(INVITE_FIELDS).eq('trip_id', tripId)
    .gt('expires_at', new Date().toISOString()).order('created_at', { ascending: false });
  throwIfDbError(error);
  return data;
}

export async function revokeInvite(db: Db, userId: string, tripId: string, inviteId: string) {
  await requireTripRole(db, userId, tripId, 'owner');
  const { data, error } = await db.from('trip_invites').delete().eq('id', inviteId).eq('trip_id', tripId).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, 'Invite not found.');
}

/** What the invite page shows before joining: which trip, which role. */
export async function previewInvite(db: Db, token: string) {
  const { data, error } = await db.rpc('preview_trip_invite', { p_token_hash: hashSecretToken(token) });
  throwIfDbError(error);
  const invite = data?.[0];
  if (!invite) throw new ApiError(404, INVALID_INVITE);
  return {
    trip: { id: invite.trip_id, title: invite.title, destination: invite.destination, start_date: invite.start_date, end_date: invite.end_date },
    role: invite.role,
    expires_at: invite.expires_at,
    already_member: invite.already_member,
  };
}

/** Joins the trip. Someone who is already in the trip keeps their current role. */
export async function acceptInvite(db: Db, userId: string, token: string) {
  const { data, error } = await db.rpc('accept_trip_invite', { p_token_hash: hashSecretToken(token) });
  if (error?.code === 'P0002') throw new ApiError(404, INVALID_INVITE);
  throwIfDbError(error);
  const joined = data?.[0];
  if (!joined) throw new ApiError(404, INVALID_INVITE);
  const access = await getTripAccess(db, userId, joined.trip_id);
  if (!access) throw new ApiError(404, INVALID_INVITE);
  return withRole(access.trip, joined.role as TripRole);
}
