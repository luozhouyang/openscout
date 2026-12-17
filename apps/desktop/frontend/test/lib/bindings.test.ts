import { describe, expect, it, vi } from 'vitest';

import { serializeIpcError } from '@openscout/contracts';

import { wrapService } from '../../src/lib/bindings';
import { BindingError, normalizeBindingOutput } from '../../src/lib/errors';

describe('wrapService', () => {
  it('forwards generated binding calls and normalizes model instances', async () => {
    class Model {
      value = 'ok';
      optional?: string;
    }
    const service = {
      Get: vi.fn(async (input: { id: string }) => ({
        ...new Model(),
        id: input.id,
        missing: null,
      })),
    };
    const wrapped = wrapService(service);

    const result = await wrapped.Get({ id: 'a' });
    expect(service.Get).toHaveBeenCalledWith({ id: 'a' });
    expect(result).toEqual({ value: 'ok', id: 'a' });
    expect(Object.getPrototypeOf(result)).toBe(Object.prototype);
  });

  it('normalizes structured binding rejections into BindingError', async () => {
    const service = {
      Fail: vi.fn(async () => {
        throw new Error(
          serializeIpcError({ code: 'NOT_IMPLEMENTED', message: 'nope', retryable: false }),
        );
      }),
    };
    const wrapped = wrapService(service);

    await expect(wrapped.Fail()).rejects.toBeInstanceOf(BindingError);
    await expect(wrapped.Fail()).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
      message: 'nope',
    });
  });
});

describe('normalizeBindingOutput', () => {
  it('strips class prototypes, nulls and undefined fields recursively', () => {
    class Child {
      name = 'child';
      empty = null;
    }
    const result = normalizeBindingOutput({
      child: new Child(),
      list: [null, { ok: true }],
      absent: undefined,
    });
    expect(result).toEqual({ child: { name: 'child' }, list: [{ ok: true }] });
  });
});
