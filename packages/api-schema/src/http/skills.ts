import { z } from 'zod';

export const SkillIdParamsSchema = z.object({ id: z.string().min(1) });
export const EnabledBodySchema = z.object({ enabled: z.boolean() });
export const RootsBodySchema = z.object({ roots: z.array(z.string().min(1)) });
