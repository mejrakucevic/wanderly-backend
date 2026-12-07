import { CHECKLIST_TEMPLATES, templateById, type TemplateItem } from '../data/checklist-templates.js';
import type { Database } from '../types/database.js';
import type { Db } from '../types/api.js';
import { ApiError } from '../utils/api-error.js';
import { throwIfDbError } from '../utils/database-error.js';
import type { AddItems, CreateChecklist, UpdateItem } from '../validators/checklist.validator.js';
import { getTripAccess, requireTripRole, type TripRole } from './access.service.js';

/**
 * Packing and to-do lists of a trip (ported from the web backend).
 * - Shared list: everyone in the trip reads it; the owner and editors change it. A viewer may tick
 *   off items assigned to them.
 * - Personal list: only the person who made it sees and changes it (viewers can have one).
 * People outside the trip, and other members looking for someone's personal list, get 404.
 * The database enforces the same rules (supabase/migrations/20261208_checklists.sql).
 */
export const MAX_ITEMS = 300;
export const MAX_LISTS_PER_TRIP = 50;
const NOT_FOUND = 'List not found.';
const ITEM_NOT_FOUND = 'Item not found.';
const FORBIDDEN = 'Your role in this trip does not allow this action.';

type ListRow = Database['public']['Tables']['checklists']['Row'];
type ItemRow = Database['public']['Tables']['checklist_items']['Row'];

/** May this user change the list (add, rename, delete items, untick all)? */
const canEdit = (list: ListRow, userId: string, role: TripRole) => (list.personal ? list.user_id === userId : role !== 'viewer');

async function itemsOf(db: Db, listIds: string[]) {
  if (!listIds.length) return [];
  const { data, error } = await db.from('checklist_items').select('*').in('checklist_id', listIds)
    .order('sort_order').order('created_at');
  throwIfDbError(error);
  return data ?? [];
}

/** API shape: the list with its items and whether the caller can change it. */
async function present(db: Db, list: ListRow, userId: string, role: TripRole) {
  return { ...list, items: await itemsOf(db, [list.id]), can_edit: canEdit(list, userId, role) };
}

async function findList(db: Db, userId: string, id: string) {
  const { data: list, error } = await db.from('checklists').select('*').eq('id', id).maybeSingle();
  throwIfDbError(error);
  if (!list) throw new ApiError(404, NOT_FOUND);
  const access = await getTripAccess(db, userId, list.trip_id);
  if (!access) throw new ApiError(404, NOT_FOUND);
  if (list.personal && list.user_id !== userId) throw new ApiError(404, NOT_FOUND);
  return { list, role: access.role, trip: access.trip };
}

async function findEditableList(db: Db, userId: string, id: string) {
  const found = await findList(db, userId, id);
  if (!canEdit(found.list, userId, found.role)) throw new ApiError(403, FORBIDDEN);
  return found;
}

/** Everyone in the trip: the owner and its members. */
async function tripParticipantIds(db: Db, trip: { id: string; user_id: string }) {
  const { data, error } = await db.from('trip_members').select('user_id').eq('trip_id', trip.id);
  throwIfDbError(error);
  return [trip.user_id, ...(data ?? []).map((row) => row.user_id)];
}

/** An item can only be given to someone in the trip, and only on shared lists. */
async function checkAssignee(db: Db, list: ListRow, trip: { id: string; user_id: string }, assignee: string | null | undefined) {
  if (!assignee) return;
  if (list.personal) throw new ApiError(400, 'Items on a personal list cannot be assigned to someone else.');
  if (!(await tripParticipantIds(db, trip)).includes(assignee)) throw new ApiError(400, 'Items can only be assigned to people in the trip.');
}

/** Template items without the ones already present (same text, ignoring case). */
function fromTemplates(ids: string[], existing: string[] = []) {
  const seen = new Set(existing.map((text) => text.toLowerCase()));
  const items: TemplateItem[] = [];
  for (const template of ids.map(templateById)) {
    for (const item of template?.items ?? []) {
      if (seen.has(item.text.toLowerCase())) continue;
      seen.add(item.text.toLowerCase());
      items.push(item);
    }
  }
  return items;
}

async function insertItems(db: Db, listId: string, items: { text: string; quantity?: number; category?: string | null; assigned_to?: string | null }[], firstSort: number) {
  if (!items.length) return;
  const { error } = await db.from('checklist_items').insert(items.map((item, index) => ({
    checklist_id: listId,
    text: item.text,
    quantity: item.quantity ?? 1,
    category: item.category ?? null,
    assigned_to: item.assigned_to ?? null,
    sort_order: firstSort + index,
  })));
  throwIfDbError(error);
}

export const listTemplates = () => CHECKLIST_TEMPLATES;

/** The trip's shared lists and my personal ones, oldest first, with their items. */
export async function listChecklists(db: Db, userId: string, tripId: string) {
  const { role } = await requireTripRole(db, userId, tripId, 'viewer');
  const { data, error } = await db.from('checklists').select('*').eq('trip_id', tripId)
    .or(`personal.eq.false,user_id.eq.${userId}`).order('created_at').order('id');
  throwIfDbError(error);
  const lists = data ?? [];
  const items = await itemsOf(db, lists.map((list) => list.id));
  return lists.map((list) => ({ ...list, items: items.filter((item) => item.checklist_id === list.id), can_edit: canEdit(list, userId, role) }));
}

export async function getChecklist(db: Db, userId: string, id: string) {
  const { list, role } = await findList(db, userId, id);
  return present(db, list, userId, role);
}

export async function createChecklist(db: Db, userId: string, tripId: string, input: CreateChecklist) {
  // Anyone in the trip can make a personal list; shared lists need the owner or an editor.
  const { role } = await requireTripRole(db, userId, tripId, input.personal ? 'viewer' : 'editor');
  const existing = await db.from('checklists').select('id').eq('trip_id', tripId);
  throwIfDbError(existing.error);
  if ((existing.data ?? []).length >= MAX_LISTS_PER_TRIP) throw new ApiError(400, `A trip can have at most ${MAX_LISTS_PER_TRIP} lists.`);
  const first = input.templates.length ? templateById(input.templates[0]) : undefined;
  const kind = input.kind ?? first?.kind ?? 'packing';
  const { data: list, error } = await db.from('checklists').insert({
    trip_id: tripId,
    user_id: userId,
    title: input.title ?? first?.title ?? (kind === 'todo' ? 'To-do list' : 'Packing list'),
    kind,
    personal: input.personal,
  }).select().single();
  throwIfDbError(error);
  if (!list) throw new ApiError(502, 'The database request failed.');
  await insertItems(db, list.id, fromTemplates(input.templates), 0);
  return present(db, list, userId, role);
}

export async function renameChecklist(db: Db, userId: string, id: string, title: string) {
  const { role } = await findEditableList(db, userId, id);
  const { data, error } = await db.from('checklists').update({ title, updated_at: new Date().toISOString() }).eq('id', id).select().maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
  return present(db, data, userId, role);
}

export async function deleteChecklist(db: Db, userId: string, id: string) {
  await findEditableList(db, userId, id);
  const { data, error } = await db.from('checklists').delete().eq('id', id).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, NOT_FOUND);
}

/** Adds items, or a template's items that aren't on the list yet. */
export async function addItems(db: Db, userId: string, id: string, input: AddItems) {
  const { list, role, trip } = await findEditableList(db, userId, id);
  const current = await itemsOf(db, [id]);
  let items: { text: string; quantity?: number; category?: string | null; assigned_to?: string | null }[];
  if ('template' in input) {
    items = fromTemplates([input.template], current.map((item) => item.text));
  } else {
    items = input.items;
    for (const assignee of new Set(items.map((item) => item.assigned_to).filter(Boolean))) await checkAssignee(db, list, trip, assignee);
  }
  if (current.length + items.length > MAX_ITEMS) throw new ApiError(400, `A list can have at most ${MAX_ITEMS} items.`);
  const nextSort = current.reduce((max, item) => Math.max(max, item.sort_order + 1), 0);
  await insertItems(db, id, items, nextSort);
  return present(db, list, userId, role);
}

async function findItem(db: Db, listId: string, itemId: string): Promise<ItemRow> {
  const { data, error } = await db.from('checklist_items').select('*').eq('id', itemId).eq('checklist_id', listId).maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, ITEM_NOT_FOUND);
  return data;
}

export async function updateItem(db: Db, userId: string, id: string, itemId: string, input: UpdateItem) {
  const { list, role, trip } = await findList(db, userId, id);
  const item = await findItem(db, id, itemId);
  const onlyTicking = Object.keys(input).every((key) => key === 'checked');
  const mayTick = onlyTicking && item.assigned_to === userId;
  if (!canEdit(list, userId, role) && !mayTick) throw new ApiError(403, FORBIDDEN);
  await checkAssignee(db, list, trip, input.assigned_to);

  const changes: Partial<ItemRow> = {};
  for (const key of ['text', 'quantity', 'category', 'assigned_to'] as const) {
    if (input[key] !== undefined) Object.assign(changes, { [key]: input[key] });
  }
  if (input.checked !== undefined) {
    changes.checked = input.checked;
    changes.checked_by = input.checked ? userId : null;
    changes.checked_at = input.checked ? new Date().toISOString() : null;
  }
  const { data, error } = await db.from('checklist_items').update(changes).eq('id', itemId).eq('checklist_id', id).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, ITEM_NOT_FOUND);
  return present(db, list, userId, role);
}

export async function deleteItem(db: Db, userId: string, id: string, itemId: string) {
  const { list, role } = await findEditableList(db, userId, id);
  const { data, error } = await db.from('checklist_items').delete().eq('id', itemId).eq('checklist_id', id).select('id').maybeSingle();
  throwIfDbError(error);
  if (!data) throw new ApiError(404, ITEM_NOT_FOUND);
  return present(db, list, userId, role);
}

/** Unticks everything, e.g. to pack again for the way home. */
export async function resetChecklist(db: Db, userId: string, id: string) {
  const { list, role } = await findEditableList(db, userId, id);
  const { error } = await db.from('checklist_items').update({ checked: false, checked_by: null, checked_at: null }).eq('checklist_id', id);
  throwIfDbError(error);
  return present(db, list, userId, role);
}
