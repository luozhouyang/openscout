import { describe, expect, it } from 'vitest';

import {
  CHANNEL_PORT,
  CHANNEL_PROTOCOL_MIN_VERSION,
  CHANNEL_PROTOCOL_VERSION,
  ChannelControlSchema,
  ChannelHealthSchema,
  ChannelHelloSchema,
  ChannelReadySchema,
} from './channel.ts';

describe('channel protocol', () => {
  it('exposes the fixed loopback port and protocol version', () => {
    expect(CHANNEL_PORT).toBe(47831);
    expect(CHANNEL_PROTOCOL_VERSION).toBe(1);
  });

  it('parses a hello with an optional token', () => {
    expect(
      ChannelHelloSchema.parse({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
      }),
    ).toMatchObject({ type: 'channel.hello', protocolVersion: 1 });

    expect(
      ChannelHelloSchema.parse({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        token: 'a'.repeat(64),
      }),
    ).toMatchObject({ token: 'a'.repeat(64) });
  });

  it('accepts an explicit repair request only as a boolean', () => {
    expect(
      ChannelHelloSchema.parse({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        repair: true,
      }),
    ).toMatchObject({ repair: true });

    expect(() =>
      ChannelHelloSchema.parse({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        repair: 'yes',
      }),
    ).toThrow();
  });

  it('rejects tokens that are not 64 lowercase hex characters', () => {
    expect(() =>
      ChannelHelloSchema.parse({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        token: 'not-a-token',
      }),
    ).toThrow();

    expect(() =>
      ChannelControlSchema.parse({
        type: 'channel.paired',
        protocolVersion: 1,
        token: 'A'.repeat(64),
      }),
    ).toThrow();
  });

  it('accepts the REVOKED error code', () => {
    expect(
      ChannelControlSchema.parse({
        type: 'channel.error',
        code: 'REVOKED',
        message: 'Authorization was revoked',
      }),
    ).toMatchObject({ type: 'channel.error', code: 'REVOKED' });
  });

  it('carries optional feature lists on ready and paired frames', () => {
    const ready = ChannelControlSchema.parse({
      type: 'channel.ready',
      protocolVersion: CHANNEL_PROTOCOL_VERSION,
      features: ['collect.quick'],
    });
    expect(ready).toMatchObject({ features: ['collect.quick'] });

    const paired = ChannelControlSchema.parse({
      type: 'channel.paired',
      protocolVersion: CHANNEL_PROTOCOL_VERSION,
      token: 'a'.repeat(64),
      features: ['collect.quick'],
    });
    expect(paired).toMatchObject({ features: ['collect.quick'] });

    // Frames from older desktops omit the field entirely and must still parse.
    expect(
      ChannelControlSchema.parse({
        type: 'channel.ready',
        protocolVersion: CHANNEL_PROTOCOL_VERSION,
      }),
    ).not.toHaveProperty('features');
  });

  it('validates the health payload', () => {
    expect(
      ChannelHealthSchema.parse({
        service: 'product-intelligence',
        protocolVersion: 1,
        appVersion: '0.1.0',
        auth: 'unpaired',
      }),
    ).toMatchObject({ auth: 'unpaired' });
  });
});

describe('protocol range', () => {
  it('keeps a single current version and a minimum', () => {
    expect(CHANNEL_PROTOCOL_VERSION).toBe(1);
    expect(CHANNEL_PROTOCOL_MIN_VERSION).toBe(1);
  });

  it('accepts health and ready frames without the optional minimum (old peers)', () => {
    expect(
      ChannelHealthSchema.parse({
        service: 'product-intelligence',
        protocolVersion: 1,
        appVersion: '0.1.0',
        auth: 'unpaired',
      }),
    ).not.toHaveProperty('minProtocolVersion');
    expect(ChannelReadySchema.parse({ type: 'channel.ready', protocolVersion: 1 })).toEqual({
      type: 'channel.ready',
      protocolVersion: 1,
    });
  });

  it('carries the supported minimum when present', () => {
    expect(
      ChannelHealthSchema.parse({
        service: 'product-intelligence',
        protocolVersion: 2,
        minProtocolVersion: 1,
        appVersion: '0.1.0',
        auth: 'paired',
      }),
    ).toMatchObject({ protocolVersion: 2, minProtocolVersion: 1 });
  });
});
