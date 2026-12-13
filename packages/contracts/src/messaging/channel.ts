import { z } from 'zod';

export const CHANNEL_PORT = 47831;
export const CHANNEL_PATH = '/ws';
export const CHANNEL_HEALTH_PATH = '/health';
export const CHANNEL_SERVICE_NAME = 'product-intelligence';
export const CHANNEL_PROTOCOL_VERSION = 1;
export const CHANNEL_PROTOCOL_MIN_VERSION = 1;

export const ChannelTokenSchema = z.string().regex(/^[0-9a-f]{64}$/u, 'Invalid channel token');

const FeaturesSchema = z.array(z.string().min(1).max(64)).max(32).optional();

export const ChannelHelloSchema = z.object({
  type: z.literal('channel.hello'),
  protocolVersion: z.number().int().positive(),
  extensionVersion: z.string().min(1),
  token: ChannelTokenSchema.optional(),
  /**
   * Set only when the user explicitly asks the extension to re-authorize. The
   * desktop may then replace a stale pairing for the same extension id instead
   * of rejecting the handshake with AUTH_FAILED.
   */
  repair: z.boolean().optional(),
});

export const ChannelPairingSchema = z.object({
  type: z.literal('channel.pairing'),
  protocolVersion: z.number().int().positive(),
  requestId: z.string().min(1),
});

export const ChannelPairedSchema = z.object({
  type: z.literal('channel.paired'),
  protocolVersion: z.number().int().positive(),
  minProtocolVersion: z.number().int().positive().optional(),
  token: ChannelTokenSchema,
  features: FeaturesSchema,
});

export const ChannelReadySchema = z.object({
  type: z.literal('channel.ready'),
  protocolVersion: z.number().int().positive(),
  minProtocolVersion: z.number().int().positive().optional(),
  features: FeaturesSchema,
});

export const ChannelErrorCodeSchema = z.enum([
  'AUTH_FAILED',
  'PROTOCOL_MISMATCH',
  'PAIRING_DENIED',
  'RATE_LIMITED',
  'INVALID_MESSAGE',
  'REVOKED',
]);

export const ChannelErrorSchema = z.object({
  type: z.literal('channel.error'),
  code: ChannelErrorCodeSchema,
  message: z.string().min(1),
});

export const ChannelControlSchema = z.discriminatedUnion('type', [
  ChannelHelloSchema,
  ChannelPairingSchema,
  ChannelPairedSchema,
  ChannelReadySchema,
  ChannelErrorSchema,
]);

export const ChannelHealthSchema = z.object({
  service: z.literal(CHANNEL_SERVICE_NAME),
  protocolVersion: z.number().int().positive(),
  minProtocolVersion: z.number().int().positive().optional(),
  appVersion: z.string().min(1),
  auth: z.enum(['paired', 'unpaired']),
});

export type ChannelHello = z.infer<typeof ChannelHelloSchema>;
export type ChannelPairing = z.infer<typeof ChannelPairingSchema>;
export type ChannelPaired = z.infer<typeof ChannelPairedSchema>;
export type ChannelReady = z.infer<typeof ChannelReadySchema>;
export type ChannelError = z.infer<typeof ChannelErrorSchema>;
export type ChannelErrorCode = z.infer<typeof ChannelErrorCodeSchema>;
export type ChannelControl = z.infer<typeof ChannelControlSchema>;
export type ChannelHealth = z.infer<typeof ChannelHealthSchema>;
