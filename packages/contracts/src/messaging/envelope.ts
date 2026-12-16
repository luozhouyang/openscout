import { z } from 'zod';

import { IdSchema, IsoDateSchema } from '../schemas/primitives.ts';

export const MessageEndpointSchema = z.enum(['desktop', 'extension']);

export type MessageEndpoint = z.infer<typeof MessageEndpointSchema>;

/**
 * Extension → desktop request to reveal and focus the desktop window. It is
 * fire-and-forget: the desktop acknowledges by focusing, not with an envelope.
 */
export const DESKTOP_FOCUS_ENVELOPE_TYPE = 'desktop.focus';

/** Custom URL scheme the desktop app registers with the OS. */
export const DESKTOP_PROTOCOL = 'openscout';

/** Deep link that launches (or focuses) the desktop app. */
export const DESKTOP_LAUNCH_URL = `${DESKTOP_PROTOCOL}://open`;

/** True for the deep links the desktop app accepts. */
export function isDesktopLaunchUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== `${DESKTOP_PROTOCOL}:`) {
      return false;
    }
    const target = parsed.host.length > 0 ? parsed.host : parsed.pathname.replace(/^\/+/u, '');
    return target === 'open';
  } catch {
    return false;
  }
}

export const MessageEnvelopeSchema = z.object({
  id: IdSchema,
  version: z.literal('1'),
  type: z.string().min(1),
  timestamp: IsoDateSchema,
  source: MessageEndpointSchema,
  target: MessageEndpointSchema,
  correlationId: z.string().optional(),
  // Envelope payloads are always message objects; typing them as a record keeps
  // `parse` results indexable while the generic `MessageEnvelope<T>` narrows it.
  payload: z.record(z.string(), z.unknown()),
});

export type MessageEnvelope<T = unknown> = Omit<
  z.infer<typeof MessageEnvelopeSchema>,
  'payload'
> & { payload: T };
