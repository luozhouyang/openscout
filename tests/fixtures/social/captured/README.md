# Captured social fixtures

Committed, sanitized, real platform responses that adapter tests replay. The
suite never touches the network: every social adapter test loads one of these
files (and its manifest) from disk.

Raw captures never live here. They are written to `.social-captures/`, which is
gitignored. Only sanitized output under `tests/fixtures/social/captured/` is
committed.

## Layout

```
tests/fixtures/social/captured/
├── README.md
└── <platform>/
    ├── manifest.json
    ├── search.json          # kind: search
    ├── detail.json          # kind: detail
    └── comments.json        # kind: comments
```

`<platform>` is one of `tiktok`, `pinterest`, `reddit`, `instagram`, `youtube`
or `x`. Each platform directory owns one `manifest.json`; a manifest entry
describes exactly one body file. JSON fixture bodies are the sanitized response
payloads, not wrappers, so an adapter consumes `body` directly.

Reddit search is the exception: the response is an HTML partial
(`text/vnd.reddit.partial+html`), not JSON. Its fixture is a small wrapper
`{ status?, contentType, capturedAt, body }` whose `body` is the sanitized HTML
fragment. The manifest records the same content type, and the adapter accepts
the wrapper or a raw HTML string.

## Workflow: record → sanitize → commit

1. **Record** the page you are inspecting. The browser is headed by default and
   uses a persistent profile, so log in once and reuse the profile. The profile
   directory contains login cookies: keep it local and never commit it. Install
   the browser once with `pnpm exec playwright install chromium`.

   ```bash
   pnpm social-capture:record \
     --platform reddit \
     --url 'https://www.reddit.com/r/webdev/comments/abc123/slug/' \
     --wait-ms 10000
   ```

   Useful flags:

   - `--out <dir>`: raw root, default `.social-captures`.
   - `--profile <dir>`: persistent Chromium profile, default
     `.social-captures/profile`.
   - `--headed` (default) / `--headless`.
   - `--allowlist <regex>`: only record response URLs matching the regex;
     repeat the flag for several patterns. Without it all JSON responses are
     recorded, up to 500.
   - `--wait-ms <ms>`: capture window after navigation, default 8000.

   The recorder writes:

   ```
   .social-captures/<platform>/<timestamp>/index.json
   .social-captures/<platform>/<timestamp>/responses/0001.json
   ```

   Each response file contains `{ url, status, contentType, capturedAt, body }`.
   The index records `url`, `status`, `bytes`, `sha256` and `file` per response.
   Request headers, request bodies and cookies are never recorded or logged.
   URLs keep their query string locally; the sanitizer strips it before writing
   a manifest. Never commit or share `.social-captures/`.

2. **Sanitize** one response into a fixture. Select the response when the raw
   capture has more than one:

   ```bash
   pnpm social-capture:sanitize \
     --capture .social-captures/reddit/2026-12-12T10-00-00-000Z \
     --kind detail \
     --response 0001
   ```

   The kind is `search`, `detail`, `comments` or `unknown`; it also becomes the
   default fixture name. Use `--name` for a second fixture of the same kind,
   `--out` to target another fixture root, and `--platform` only when the raw
   index has no platform. The command writes
   `tests/fixtures/social/captured/<platform>/<name>.json` and updates that
   platform's `manifest.json` deterministically (entries are sorted by kind,
   then file name).

3. **Review and commit** the fixture and manifest. Check that the diff contains
   no real handles, post text, media URLs, tokens or profile identifiers. Raw
   captures stay untracked.

4. **Verify** all manifests and hashes:

   ```bash
   pnpm exec vpx tools/social-capture/manifest.ts
   pnpm exec vpx tools/social-capture/manifest.ts tests/fixtures/social/captured
   ```

   The same validation runs inside `loadCapturedFixture` /
   `loadCapturedFixtures`, so a stale hash fails an adapter test rather than
   silently replaying changed bytes.

## Minimum fixtures per platform

A platform is only testable after it has at least:

| Kind               | Purpose                                       |
| ------------------ | --------------------------------------------- |
| `search`           | list/search response with pagination metadata |
| `detail`           | single post/video/pin detail response         |
| `comments`         | comment list or continuation response         |
| `comments-replies` | child/reply comment page (optional)           |

Add more fixtures for edge cases (empty results, missing optional fields,
duplicate ids, second page). Keep each fixture limited to one response so the
manifest entry maps to one source URL. Platforms without fixtures are stated as
unsupported until the three minimum kinds are committed.

### Current coverage

Search, detail and first-page comments fixtures exist for YouTube, TikTok,
Pinterest, X, Reddit and Instagram. Reddit search is a
`text/vnd.reddit.partial+html` partial and its detail/comments fixture is a
real DOM extract. Instagram serves its GraphQL bodies as `text/javascript`
even though the body is JSON; the sanitizer accepts that content type only for
the exact `instagram.com/api/graphql` endpoint, and it has a second comments
fixture for reply pages (`comments-replies*`). Pinterest detail and comments
were captured separately from the same pin (`detail-comment-pin` +
`comments`); details are accepted from network `PinResource/get` responses
and embedded `__PWS_INITIAL_PROPS__`, while comments come from
`UnifiedCommentsResource/get`.

Detail capture has two extra sources besides network JSON:

- **Embedded JSON** for TikTok (`__UNIVERSAL_DATA_FOR_REHYDRATION__`) and
  Pinterest (`__PWS_INITIAL_PROPS__`), read by the MAIN-world hook and tagged
  `source: 'embedded'`.
- **DOM snapshot** for Reddit, extracted from `shreddit-post` /
  `shreddit-comment` attributes and tagged `source: 'dom'`.

Both still pass the same contract and adapter validation. Fixtures are stored in
Git LFS (see `.gitattributes`); raw captures are never committed.

## Sanitization rules

The sanitizer preserves object keys, nesting, array lengths, scalar types and
pagination shape. Every non-empty string is rewritten; there is no pass-through
for text under unknown keys. Numeric values under id keys are replaced with
deterministic integers. Empty strings stay empty so missing-field behavior
remains testable.

Reddit HTML partials are parsed with jsdom instead of walking JSON. Reddit
fullnames keep their `tN_` prefix with a hashed suffix; author handles,
subreddit names, titles, snippets and permalink segments become pseudonyms;
tracking-context JSON is sanitized recursively; counters, timestamps, boolean
flags, structural enums and pagination parameter names survive; media and
thumbnail URLs become `https://example.invalid/<hash12>`.

| Raw value / field hint                                         | Replacement                        |
| -------------------------------------------------------------- | ---------------------------------- |
| absolute `http(s)` value, or a `url`/`media`/`image`/... key   | `https://example.invalid/<hash12>` |
| relative URL-like value                                        | `url:<hash12>`                     |
| `token`, `secret`, `auth`, `session`, `cookie`, `signature`, … | `token:<hash12>`                   |
| cursor / pagination keys (`cursor`, `after`, `next`, …)        | `cursor:<hash12>`                  |
| `t3_*` value                                                   | `<platform>:post:<hash12>`         |
| `t1_*` value                                                   | `<platform>:comment:<hash12>`      |
| any other id-ish key                                           | `id:<hash12>`                      |
| names, usernames, handles, authors, owners, emails             | `name:<hash12>`                    |
| titles, descriptions, body text, captions                      | `text:<hash12>`                    |
| numeric id keys                                                | deterministic 12-digit integer     |
| public counters (`viewCount`, `like_count`, `score`, …)        | number                             |
| timestamps (`created_at`, `createTime`, `publishDate`, …)      | ISO-8601 string or epoch number    |
| every other non-empty string                                   | `str:<hash12>`                     |

`<hash12>` is the first 12 hex characters of SHA-256 over the sanitizer
version, platform, hint class and raw value. Values are key-independent within
a hint class: the same raw id under `id`, `rest_id` or `id_str` becomes the same
`id:<hash12>`, and Reddit `t3_*`/`t1_*` fullnames keep matching their
post/comment references. Entity prefixes appear only for `t3_*` (post) and
`t1_*` (comment) values, never because of a key name.

### Browser `[redacted]` markers

The local browser capture tool injects the exact string `[redacted]` for
secret-named fields. This marker comes from the capture tool, not from the
platform. The sanitizer treats it as absent: an object key whose value is
exactly `[redacted]` is dropped, and an array element is replaced with the
literal `redacted`. The string `redacted` is a reserved sentinel. No
`[redacted]` marker is ever written to a fixture, and `sanitizeCapture` fails
rather than writing one.

Documented limitations:

- Hash-based pseudonyms deliberately do not preserve URL path shape; adapters
  must derive canonical URLs from fields, not from fixture URLs.
- A numeric id and its string form are independent values.
- A rule change requires bumping `SANITIZER_VERSION` in
  `tools/social-capture/manifest.ts` and regenerating affected fixtures.

## Manifest schema

```json
{
  "version": 1,
  "platform": "reddit",
  "fixtures": [
    {
      "name": "search",
      "path": "search.json",
      "kind": "search",
      "platform": "reddit",
      "sourceUrl": "https://www.reddit.com/search",
      "capturedAt": "2026-12-12T10:00:00.000Z",
      "contentType": "application/json",
      "byteLength": 1234,
      "sha256": "…64 lowercase hex characters…",
      "sanitizerVersion": "4"
    }
  ]
}
```

`sourceUrl` never contains a query string or fragment. `path` is a bare file
name inside the platform directory; absolute paths and `.social-captures`
references are rejected by the validator.

## Loading fixtures in tests

```ts
import {
  loadCapturedFixture,
  loadCapturedFixtures,
} from '../../../tools/social-capture/manifest.ts';

const { entry, body } = await loadCapturedFixture('reddit', 'search');
const comments = await loadCapturedFixtures('reddit', 'comments');
```

Both loaders validate the manifest, file existence, byte length and SHA-256
before returning the parsed body.

## CI rule

CI must not record, navigate to a platform or fetch a fixture over the network.
Tests replay committed files only. Regeneration is a local, manual step run by a
human who is signed in to the platform.
