//validates admin policy creation and updates using shared AllowedCategories tuple

import * as z from 'zod';
import { AllowedCategories } from '../shared/constants.js';

export const createPolicySchema = z.object({
  category: z.enum(AllowedCategories),
  maxAmount: z
    .number()
    .positive({ error: 'maxAmount must be a positive number' }),
  requiresReceipt: z.boolean().optional().default(false),
  description: z.string().trim().min(1, 'Description is required').max(500),
  isActive: z.boolean().optional().default(true),
});

export const updatePolicySchema = z.object({
  maxAmount: z
    .number()
    .positive({ error: 'maxAmount must be a positive number' })
    .optional(),
  requiresReceipt: z.boolean().optional(),
  description: z
    .string()
    .trim()
    .min(1, 'Description is required')
    .max(500)
    .optional(),
  isActive: z.boolean().optional(),
});

export type CreatePolicyInput = z.infer<typeof createPolicySchema>;
export type UpdatePolicyInput = z.infer<typeof updatePolicySchema>;
