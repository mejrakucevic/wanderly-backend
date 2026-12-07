import { z } from 'zod';
import { CHECKLIST_TEMPLATES } from '../data/checklist-templates.js';
import { NOT_EMPTY_MESSAGE, notEmpty, uuid } from './common.validator.js';

const templateId = z.enum(CHECKLIST_TEMPLATES.map((template) => template.id) as [string, ...string[]]);
const itemText = z.string().trim().min(1).max(200);
const category = z.string().trim().min(1).max(40).nullable().optional();
const quantity = z.number().int().min(1).max(99).optional();

export const createChecklist = z.strictObject({
  title: z.string().trim().min(1).max(100).optional(), // default: the first template's title, or "Packing list"
  kind: z.enum(['packing', 'todo']).optional(),
  // true: only you see it (anyone in the trip can make one). false: the whole trip (owner and editors).
  personal: z.boolean().default(false),
  templates: z.array(templateId).max(5).default([]),
});
export const updateChecklist = z.strictObject({ title: z.string().trim().min(1).max(100) });

const newItem = z.strictObject({ text: itemText, quantity, category, assigned_to: uuid.nullable().optional() });
export const addItems = z.union([
  z.strictObject({ items: z.array(newItem).min(1).max(50) }),
  z.strictObject({ template: templateId }),
]);
export const updateItem = z.strictObject({
  text: itemText.optional(),
  quantity,
  category,
  assigned_to: uuid.nullable().optional(),
  checked: z.boolean().optional(),
}).refine(notEmpty, NOT_EMPTY_MESSAGE);

export type CreateChecklist = z.infer<typeof createChecklist>;
export type AddItems = z.infer<typeof addItems>;
export type UpdateItem = z.infer<typeof updateItem>;
