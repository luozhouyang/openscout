import { describe, expect, it } from 'vitest';

import { readEmbeddedSnapshot } from './snapshot.ts';

type PageScope = Window & typeof globalThis;

function scope(value: Record<string, unknown>): PageScope {
  return value as unknown as PageScope;
}

describe('readEmbeddedSnapshot', () => {
  it('reads the focal TikTok video detail object', () => {
    const detail = { itemInfo: { itemStruct: { id: 'video-1' } } };
    const snapshot = readEmbeddedSnapshot(
      scope({
        __UNIVERSAL_DATA_FOR_REHYDRATION__: {
          __DEFAULT_SCOPE__: { 'webapp.video-detail': detail },
        },
      }),
      new URL('https://www.tiktok.com/@creator/video/123'),
    );

    expect(snapshot).toEqual({ platform: 'tiktok', body: detail });
  });

  it('reads only the pin named by the Pinterest URL', () => {
    const pin = { id: '676314069072475870', title: 'focal' };
    const snapshot = readEmbeddedSnapshot(
      scope({
        __PWS_INITIAL_PROPS__: {
          initialReduxState: { pins: { '676314069072475870': pin, other: { id: 'other' } } },
        },
      }),
      new URL('https://www.pinterest.com/pin/676314069072475870/'),
    );

    expect(snapshot).toEqual({ platform: 'pinterest', body: { pins: [pin] } });
  });

  it('never falls back to an unrelated Pinterest pin', () => {
    const other = { id: 'pin-other' };
    expect(
      readEmbeddedSnapshot(
        scope({ __PWS_INITIAL_PROPS__: { initialReduxState: { pins: { other } } } }),
        new URL('https://www.pinterest.com/pin/missing/'),
      ),
    ).toBeUndefined();
    expect(
      readEmbeddedSnapshot(
        scope({ __PWS_INITIAL_PROPS__: { initialReduxState: { pins: { other } } } }),
        new URL('https://www.pinterest.com/search/pins/'),
      ),
    ).toBeUndefined();
  });

  it('reads the YouTube initial player response', () => {
    const player = { videoDetails: { videoId: 'abc' } };
    const snapshot = readEmbeddedSnapshot(
      scope({ ytInitialPlayerResponse: player }),
      new URL('https://www.youtube.com/watch?v=abc'),
    );

    expect(snapshot).toEqual({ platform: 'youtube', body: player });
  });

  it('reads YouTube ytInitialData on a results page', () => {
    const initial = { contents: { videoRenderer: { videoId: 'abc' } } };
    const snapshot = readEmbeddedSnapshot(
      scope({ ytInitialData: initial, ytInitialPlayerResponse: { ignored: true } }),
      new URL('https://www.youtube.com/results?search_query=ceramic+mug'),
    );

    expect(snapshot).toEqual({ platform: 'youtube', body: initial });
    expect(
      readEmbeddedSnapshot(
        scope({ ytInitialData: initial }),
        new URL('https://www.youtube.com/feed/trending'),
      ),
    ).toBeUndefined();
  });

  it('returns undefined on another host, a missing global or a hostile getter', () => {
    expect(
      readEmbeddedSnapshot(scope({ __PWS_INITIAL_PROPS__: {} }), new URL('https://example.test/')),
    ).toBeUndefined();
    expect(
      readEmbeddedSnapshot(scope({}), new URL('https://www.tiktok.com/@a/video/1')),
    ).toBeUndefined();

    const hostile = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(hostile, '__PWS_INITIAL_PROPS__', {
      get() {
        throw new Error('blocked');
      },
    });
    expect(
      readEmbeddedSnapshot(
        hostile as unknown as PageScope,
        new URL('https://www.pinterest.com/pin/1/'),
      ),
    ).toBeUndefined();
  });
});
