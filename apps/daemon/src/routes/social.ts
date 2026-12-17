import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  IdSchema,
  SocialCaptureRunStatusSchema,
  SocialPlatformSchema,
  SocialStartCaptureInputSchema,
  SocialStartCaptureSessionInputSchema,
} from '@openscout/contracts';
import { SocialService } from '@openscout/core';
import {
  ListingRepository,
  SocialCommentRepository,
  SocialIngestRunRepository,
  SocialPostListingRepository,
  SocialPostRepository,
} from '@openscout/database';
import type { DatabaseClient } from '@openscout/database';
import { getDaemonContext } from './context.ts';
import { validationHook } from './validation.ts';
import { socialSchemas } from '@openscout/api-schema';

const {
  PostsQuerySchema,
  CapturesQuerySchema,
  RunIdParamsSchema,
  CaptureQuerySchema,
  PostIdParamsSchema,
  CommentsQuerySchema,
} = socialSchemas;

function socialService(db: DatabaseClient): SocialService {
  const { socialCapture } = getDaemonContext().container;
  return new SocialService({
    posts: new SocialPostRepository(db),
    comments: new SocialCommentRepository(db),
    runs: new SocialIngestRunRepository(db),
    capture: socialCapture,
    listings: new ListingRepository(db),
    postListings: new SocialPostListingRepository(db),
  });
}

export const socialRoutes = new Hono();

socialRoutes.get(
  '/social/posts',
  zValidator('query', PostsQuerySchema, validationHook),
  async (c) => {
    const service = socialService(c.get('db'));
    return c.json(await service.listPosts(c.req.valid('query')));
  },
);
socialRoutes.get(
  '/social/captures',
  zValidator('query', CapturesQuerySchema, validationHook),
  async (c) => {
    const service = socialService(c.get('db'));
    return c.json(await service.listCaptures(c.req.valid('query')));
  },
);
socialRoutes.post(
  '/social/captures',
  zValidator('json', SocialStartCaptureInputSchema, validationHook),
  async (c) => {
    const service = socialService(c.get('db'));
    return c.json(await service.startCapture(c.req.valid('json')), 201);
  },
);
socialRoutes.post(
  '/social/capture-sessions',
  zValidator('json', SocialStartCaptureSessionInputSchema, validationHook),
  async (c) => {
    const service = socialService(c.get('db'));
    return c.json(await service.startSession(c.req.valid('json')), 201);
  },
);
socialRoutes.post(
  '/social/captures/:runId/cancel',
  zValidator('param', RunIdParamsSchema, validationHook),
  async (c) => {
    const service = socialService(c.get('db'));
    const { runId } = c.req.valid('param');
    return c.json(await service.cancelCapture({ runId }));
  },
);
socialRoutes.get(
  '/social/captures/:runId',
  zValidator('param', RunIdParamsSchema, validationHook),
  zValidator('query', CaptureQuerySchema, validationHook),
  async (c) => {
    const service = socialService(c.get('db'));
    const { runId } = c.req.valid('param');
    return c.json(await service.getCapture({ runId, ...c.req.valid('query') }));
  },
);
socialRoutes.get(
  '/social/posts/:postId/comments',
  zValidator('param', PostIdParamsSchema, validationHook),
  zValidator('query', CommentsQuerySchema, validationHook),
  async (c) => {
    const service = socialService(c.get('db'));
    const { postId } = c.req.valid('param');
    const { limit } = c.req.valid('query');
    return c.json(
      await service.listComments({
        postId,
        ...(limit === undefined ? {} : { limit }),
      }),
    );
  },
);
