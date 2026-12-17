import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

import { IdSchema } from '@openscout/contracts';
import { EvidenceRepository } from '@openscout/database';
import { AppError } from '@openscout/shared';

import { validationHook } from './validation.ts';
import { evidenceSchemas } from '@openscout/api-schema';

const { EvidenceParamsSchema } = evidenceSchemas;

export const evidenceRoutes = new Hono();

evidenceRoutes.get(
  '/evidence/:evidenceId',
  zValidator('param', EvidenceParamsSchema, validationHook),
  (c) => {
    const { evidenceId } = c.req.valid('param');
    const evidenceRepository = new EvidenceRepository(c.get('db'));
    const evidence = evidenceRepository.findById(evidenceId);
    if (evidence === undefined) {
      throw new AppError('INVALID_INPUT', `evidence not found: ${evidenceId}`, {
        context: { reason: 'not_found', evidenceId },
      });
    }
    return c.json(evidence);
  },
);
