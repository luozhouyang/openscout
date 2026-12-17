import { describe, expect, it, vi } from 'vitest';
import { IPC_ERROR_PREFIX, serializeIpcError } from '@openscout/contracts';

import {
  bindingApi,
  createBindingApi,
  normalizeBindingError,
  wrapBindingCall,
  type BindingApiDeps,
  type SystemBindingService,
} from '../../src/lib/binding-api';
import { IpcClientError, isIpcClientError } from '../../src/lib/ipc';
import { createBindingMocks, toBindingApiDeps } from '../../src/test-support/mock-bindings';

function createFakeSystem(overrides: Partial<SystemBindingService> = {}): SystemBindingService {
  return {
    GetAppInfo: vi.fn().mockResolvedValue({
      name: 'OpenScout',
      version: '0.2.0',
      isPackaged: true,
      platform: 'darwin',
      userDataPath: '/Users/test/Library/Application Support/OpenScout',
    }),
    GetAutostart: vi.fn().mockResolvedValue({ enabled: false, supported: true }),
    SetAutostart: vi.fn().mockResolvedValue({ enabled: true, supported: true }),
    CheckUpdate: vi.fn().mockResolvedValue({
      state: 'idle',
      version: '0.2.0',
      currentVersion: '0.2.0',
      installable: false,
      channel: 'stable',
    }),
    GetUpdateStatus: vi.fn().mockResolvedValue({
      state: 'disabled',
      version: '0.2.0',
      currentVersion: '0.2.0',
      installable: false,
      disabledReason: 'development',
      channel: 'stable',
    }),
    InstallUpdate: vi.fn().mockResolvedValue({ ok: false }),
    OpenReleasePage: vi.fn().mockResolvedValue({ ok: true }),
    ...overrides,
  };
}

describe('createBindingApi', () => {
  it('maps app.getInfo to SystemService.GetAppInfo and returns a plain DTO', async () => {
    class AppInfoBinding {
      name = 'OpenScout';
      version = '0.2.0';
      isPackaged = true;
      platform = 'darwin';
      userDataPath = '/tmp/data';
    }
    const GetAppInfo = vi.fn().mockResolvedValue(new AppInfoBinding());
    const api = createBindingApi({ system: { GetAppInfo } });

    const result = await api.app.getInfo();

    expect(GetAppInfo).toHaveBeenCalledWith();
    expect(result).toEqual({
      name: 'OpenScout',
      version: '0.2.0',
      isPackaged: true,
      platform: 'darwin',
      userDataPath: '/tmp/data',
    });
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  });

  it('maps autostart get/set bindings with DTO translation', async () => {
    const GetAutostart = vi
      .fn()
      .mockResolvedValue({ enabled: true, supported: true, path: '/launch' });
    const SetAutostart = vi.fn().mockResolvedValue({ enabled: false, supported: true });
    const api = createBindingApi({ system: { GetAutostart, SetAutostart } });

    await expect(api.autostart.get()).resolves.toEqual({
      enabled: true,
      supported: true,
      path: '/launch',
    });
    await expect(api.autostart.set({ enabled: false })).resolves.toEqual({
      enabled: false,
      supported: true,
    });
    expect(SetAutostart).toHaveBeenCalledWith({ enabled: false });
  });

  it('maps update bindings and narrows legacy UpdateStatus fields', async () => {
    const CheckUpdate = vi.fn().mockResolvedValue({
      state: 'available',
      version: '1.0.0',
      currentVersion: '1.0.0',
      availableVersion: '1.1.0',
      releaseUrl: 'https://example.com/releases/1.1.0',
      releaseNotes: 'Notes',
      checkedAt: '2026-01-01T00:00:00.000Z',
      installable: true,
      channel: 'stable',
    });
    const GetUpdateStatus = vi.fn().mockResolvedValue({
      state: 'disabled',
      version: '1.0.0',
      installable: false,
      disabledReason: 'development',
    });
    const OpenReleasePage = vi.fn().mockResolvedValue({ ok: true });
    const api = createBindingApi({ system: { CheckUpdate, GetUpdateStatus, OpenReleasePage } });

    await expect(api.update.check()).resolves.toEqual({
      state: 'available',
      currentVersion: '1.0.0',
      availableVersion: '1.1.0',
      releaseUrl: 'https://example.com/releases/1.1.0',
      releaseNotes: 'Notes',
      checkedAt: '2026-01-01T00:00:00.000Z',
      installable: true,
      channel: 'stable',
    });
    await expect(api.update.getStatus()).resolves.toEqual({
      state: 'disabled',
      currentVersion: '1.0.0',
      installable: false,
      disabledReason: 'development',
      channel: 'stable',
    });
    await expect(api.update.openReleasePage()).resolves.toEqual({ ok: true });
    expect(CheckUpdate).toHaveBeenCalledWith();
    expect(GetUpdateStatus).toHaveBeenCalledWith();
    expect(OpenReleasePage).toHaveBeenCalledWith();
  });

  it('works with mock binding factory defaults', async () => {
    const mocks = createBindingMocks();
    const deps: BindingApiDeps = toBindingApiDeps(mocks);
    const api = createBindingApi(deps);

    const info = await api.app.getInfo();
    expect(info.name).toBe('OpenScout');
    expect(mocks.system.GetAppInfo).toHaveBeenCalledTimes(1);
    expect(mocks.system.GetUpdateStatus).not.toHaveBeenCalled();
  });

  it('exports a default lazy bindingApi instance safe to import', () => {
    expect(typeof bindingApi.app.getInfo).toBe('function');
    expect(typeof bindingApi.autostart.get).toBe('function');
    expect(typeof bindingApi.autostart.set).toBe('function');
    expect(typeof bindingApi.update.check).toBe('function');
    expect(typeof bindingApi.update.getStatus).toBe('function');
    expect(typeof bindingApi.update.openReleasePage).toBe('function');
  });

  it('wraps binding rejections as IpcClientError with structured Go error fields', async () => {
    const payload = {
      code: 'NOT_FOUND',
      message: 'product not found',
      retryable: false,
      context: { id: 'p1' },
    };
    const GetAppInfo = vi.fn().mockRejectedValue(new Error(serializeIpcError(payload)));
    const api = createBindingApi({ system: { GetAppInfo } });

    const error = await api.app.getInfo().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IpcClientError);
    expect(isIpcClientError(error)).toBe(true);
    expect(error).toMatchObject(payload);
  });

  it('parses errors whose message includes surrounding runtime text', async () => {
    const encoded = `Error invoking binding: ${IPC_ERROR_PREFIX}${JSON.stringify({
      code: 'RATE_LIMITED',
      message: 'slow down',
      retryable: true,
      context: { retryAfterMs: 1000 },
    })}`;
    const GetAutostart = vi.fn().mockRejectedValue(new Error(encoded));
    const api = createBindingApi({ system: { GetAutostart } });

    await expect(api.autostart.get()).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      message: 'slow down',
      retryable: true,
      context: { retryAfterMs: 1000 },
    });
  });

  it('falls back to INTERNAL_ERROR for unknown binding errors', async () => {
    const GetAppInfo = vi.fn().mockRejectedValue(new Error('boom'));
    const api = createBindingApi({ system: { GetAppInfo } });

    const error = await api.app.getInfo().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(IpcClientError);
    expect(error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'boom',
      retryable: false,
    });
  });

  it('preserves existing IpcClientError instances from bindings', async () => {
    const existing = new IpcClientError({
      code: 'INVALID_INPUT',
      message: 'bad input',
      retryable: false,
    });
    const CheckUpdate = vi.fn().mockRejectedValue(existing);
    const api = createBindingApi({ system: { CheckUpdate } });

    await expect(api.update.check()).rejects.toBe(existing);
  });

  it('wrapBindingCall handles success and sync throws', async () => {
    await expect(wrapBindingCall(async () => 42)).resolves.toBe(42);
    await expect(
      wrapBindingCall(() => {
        throw new Error(
          serializeIpcError({
            code: 'NOT_IMPLEMENTED',
            message: 'not yet',
            retryable: false,
          }),
        );
      }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED', message: 'not yet' });
  });

  it('normalizes rejected plain objects and strings with the IPC prefix', () => {
    const encoded = serializeIpcError({
      code: 'CONFLICT',
      message: 'already exists',
      retryable: true,
    });
    expect(normalizeBindingError({ message: encoded })).toMatchObject({
      code: 'CONFLICT',
      message: 'already exists',
      retryable: true,
    });
    expect(normalizeBindingError(encoded)).toMatchObject({
      code: 'CONFLICT',
      message: 'already exists',
      retryable: true,
    });
  });
});
