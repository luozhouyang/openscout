import { z } from 'zod';
import { IdSchema } from '@openscout/contracts';

export const EvidenceParamsSchema = z.object({ evidenceId: IdSchema });
