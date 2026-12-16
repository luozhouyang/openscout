/**
 * Dev-only ring buffer for raw social hook responses.
 *
 * The buffer exists so a developer can record a login-required platform page
 * (where an automated probe cannot sign in), interact with it, and export the
 * responses as a fixture seed. It stores only fields already parsed from a
 * hook message: response URL, status, content type, JSON body, page URL and
 * capture time. Headers, request bodies and cookies are never accepted.
 *
 * All limits are per buffer instance and bounded on purpose: one large body
 * must not push the content script over its memory budget, and the total must
 * never grow without bound while a page keeps issuing requests.
 */

/** Browser storage key that turns debug recording on. */
export const SOCIAL_DEBUG_CAPTURE_STORAGE_KEY = 'socialDebugCapture';

/** Popup -> content: report whether recording is on plus the buffer counters. */
export const SOCIAL_DEBUG_STATUS_REQUEST = 'social.debug.status';
/** Popup -> content: return the bounded export payload. */
export const SOCIAL_DEBUG_EXPORT_REQUEST = 'social.debug.export';

export const SOCIAL_DEBUG_MAX_ENTRIES = 50;
export const SOCIAL_DEBUG_MAX_BODY_BYTES = 4 * 1024 * 1024;
export const SOCIAL_DEBUG_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
/** Metadata caps keep a hostile/huge URL or content type out of the budget. */
export const SOCIAL_DEBUG_MAX_URL_LENGTH = 2_048;
export const SOCIAL_DEBUG_MAX_CONTENT_TYPE_LENGTH = 200;
export const SOCIAL_DEBUG_MAX_PAGE_URL_LENGTH = 2_048;
export const SOCIAL_DEBUG_MAX_CAPTURED_AT_LENGTH = 64;

/** One hook observation; the only fields the buffer ever stores. */
export interface SocialDebugEntry {
  url: string;
  status: number;
  contentType: string;
  body: unknown;
  pageUrl: string;
  capturedAt: string;
}

/** What the content script receives from the MAIN-world hook. */
export interface SocialDebugObservation {
  url: URL | string;
  status: number;
  contentType: string;
  body: unknown;
  pageUrl: string;
  capturedAt: string;
}

/** Downloadable shape. It carries no extension or session metadata. */
export interface SocialDebugExport {
  platform: string;
  pageUrl: string;
  capturedAt: string;
  responses: SocialDebugEntry[];
  dropped: number;
}

export interface SocialDebugStatusResponse {
  ok: true;
  enabled: boolean;
  count: number;
  bytes: number;
  dropped: number;
}

export interface SocialDebugExportResponse extends SocialDebugExport {
  ok: true;
}

export interface SocialDebugFailureResponse {
  ok: false;
  /** Stable code the popup can localize without parsing the message. */
  code: string;
  error: string;
}

export type SocialDebugResponse = SocialDebugStatusResponse | SocialDebugFailureResponse;
export type SocialDebugExportResult = SocialDebugExportResponse | SocialDebugFailureResponse;

export interface SocialDebugBufferOptions {
  maxEntries?: number;
  maxBodyBytes?: number;
  maxTotalBytes?: number;
  /** Test seam; defaults to UTF-8 length of the JSON body. */
  measureBodyBytes?: (body: unknown) => number | undefined;
}

/** UTF-8 byte length of a string. */
export function measureTextBytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

/** UTF-8 length of a JSON-serialized body, or undefined when unusable. */
export function measureJsonBytes(body: unknown): number | undefined {
  try {
    const serialized = JSON.stringify(body);
    if (serialized === undefined) {
      return undefined;
    }
    if (typeof TextEncoder === 'undefined') {
      // Without a UTF-8 encoder a multi-byte body could pass the cap.
      return undefined;
    }
    return measureTextBytes(serialized);
  } catch {
    return undefined;
  }
}

interface BoundedEntry {
  entry: SocialDebugEntry;
  entryBytes: number;
}

function capText(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : value.slice(0, maxLength);
}

function normalizeUrl(value: URL | string): string | undefined {
  try {
    return typeof value === 'string' ? new URL(value).toString() : value.toString();
  } catch {
    return undefined;
  }
}

/** Metadata strings that count against the total budget, after their caps. */
function metadataBytes(entry: SocialDebugEntry): number {
  return (
    measureTextBytes(entry.url) +
    measureTextBytes(entry.contentType) +
    measureTextBytes(entry.pageUrl) +
    measureTextBytes(entry.capturedAt)
  );
}

/**
 * Applies the per-entry caps and measures the whole entry, not only the body.
 *
 * A response URL over the hard cap is rejected rather than truncated: a cut
 * URL is not a usable fixture, while an over-long content type or page URL is
 * safely truncated for display.
 */
function boundEntry(
  observation: SocialDebugObservation,
  limits: { maxBodyBytes: number; maxTotalBytes: number },
  measureBodyBytes: (body: unknown) => number | undefined,
): BoundedEntry | undefined {
  if (
    typeof observation.contentType !== 'string' ||
    typeof observation.pageUrl !== 'string' ||
    typeof observation.capturedAt !== 'string'
  ) {
    return undefined;
  }
  const url = normalizeUrl(observation.url);
  if (url === undefined || url.length > SOCIAL_DEBUG_MAX_URL_LENGTH) {
    return undefined;
  }
  const bodyBytes = measureBodyBytes(observation.body);
  if (bodyBytes === undefined || bodyBytes > limits.maxBodyBytes) {
    return undefined;
  }

  const entry: SocialDebugEntry = {
    url,
    status: observation.status,
    contentType: capText(observation.contentType, SOCIAL_DEBUG_MAX_CONTENT_TYPE_LENGTH),
    body: observation.body,
    pageUrl: capText(observation.pageUrl, SOCIAL_DEBUG_MAX_PAGE_URL_LENGTH),
    capturedAt: capText(observation.capturedAt, SOCIAL_DEBUG_MAX_CAPTURED_AT_LENGTH),
  };
  const entryBytes = bodyBytes + metadataBytes(entry);
  if (entryBytes > limits.maxTotalBytes) {
    return undefined;
  }
  return { entry, entryBytes };
}

/**
 * Bounded FIFO of hook entries.
 *
 * Oversized or unserializable bodies and over-long response URLs are rejected
 * immediately. Metadata strings are capped, and the body plus those UTF-8
 * metadata bytes count against the total budget. When the entry count or total
 * budget is exceeded, the oldest entries are evicted until the new one fits;
 * every rejected or evicted entry increments `dropped` so an export can explain
 * why it is not a complete recording.
 */
export class SocialDebugBuffer {
  private readonly maxEntries: number;
  private readonly maxBodyBytes: number;
  private readonly maxTotalBytes: number;
  private readonly measureBodyBytes: (body: unknown) => number | undefined;
  private entries: BoundedEntry[] = [];
  /** Sum of serialized body plus metadata bytes currently stored. */
  private totalBytes = 0;
  private droppedCount = 0;

  constructor(options: SocialDebugBufferOptions = {}) {
    this.maxEntries = Math.max(0, Math.trunc(options.maxEntries ?? SOCIAL_DEBUG_MAX_ENTRIES));
    this.maxBodyBytes = Math.max(
      0,
      Math.trunc(options.maxBodyBytes ?? SOCIAL_DEBUG_MAX_BODY_BYTES),
    );
    this.maxTotalBytes = Math.max(
      0,
      Math.trunc(options.maxTotalBytes ?? SOCIAL_DEBUG_MAX_TOTAL_BYTES),
    );
    this.measureBodyBytes = options.measureBodyBytes ?? measureJsonBytes;
  }

  /** Stored entry count. */
  get count(): number {
    return this.entries.length;
  }

  /** Stored entry bytes (body JSON + capped metadata, UTF-8). */
  get bytes(): number {
    return this.totalBytes;
  }

  /** Entries dropped or evicted since the last `clear()`. */
  get dropped(): number {
    return this.droppedCount;
  }

  /**
   * Records one observation. Returns false when the observation was rejected
   * (unserializable/oversized body, over-long URL, empty budget) and true when
   * stored.
   */
  record(observation: SocialDebugObservation): boolean {
    const bounded = boundEntry(
      observation,
      { maxBodyBytes: this.maxBodyBytes, maxTotalBytes: this.maxTotalBytes },
      this.measureBodyBytes,
    );
    if (bounded === undefined || this.maxEntries === 0) {
      this.droppedCount += 1;
      return false;
    }

    while (this.entries.length >= this.maxEntries) {
      this.evictOldest();
    }
    while (this.totalBytes + bounded.entryBytes > this.maxTotalBytes && this.entries.length > 0) {
      this.evictOldest();
    }

    this.entries.push(bounded);
    this.totalBytes += bounded.entryBytes;
    return true;
  }

  /**
   * Copy of the stored entries in capture order, re-bound on read.
   *
   * Bodies are stored by reference, so a page/caller could mutate one after it
   * was accepted. Snapshot re-applies metadata caps, re-measures every body,
   * and prunes invalid or over-budget entries before returning. The buffer
   * state and counters are updated so count/bytes describe what a caller
   * actually received.
   */
  snapshot(): SocialDebugEntry[] {
    const bounded: BoundedEntry[] = [];
    let totalBytes = 0;
    let newlyDropped = 0;

    for (const stored of this.entries) {
      const rebound = boundEntry(
        stored.entry,
        { maxBodyBytes: this.maxBodyBytes, maxTotalBytes: this.maxTotalBytes },
        this.measureBodyBytes,
      );
      if (rebound === undefined) {
        newlyDropped += 1;
        continue;
      }
      while (totalBytes + rebound.entryBytes > this.maxTotalBytes && bounded.length > 0) {
        const removed = bounded.shift();
        if (removed !== undefined) {
          totalBytes = Math.max(0, totalBytes - removed.entryBytes);
          newlyDropped += 1;
        }
      }
      bounded.push(rebound);
      totalBytes += rebound.entryBytes;
    }

    while (bounded.length > this.maxEntries) {
      const removed = bounded.shift();
      if (removed !== undefined) {
        totalBytes = Math.max(0, totalBytes - removed.entryBytes);
        newlyDropped += 1;
      }
    }

    this.entries = bounded;
    this.totalBytes = totalBytes;
    this.droppedCount += newlyDropped;
    return this.entries.map(({ entry }) => ({ ...entry }));
  }

  /** Empties the buffer and its counters. */
  clear(): void {
    this.entries = [];
    this.totalBytes = 0;
    this.droppedCount = 0;
  }

  private evictOldest(): void {
    const removed = this.entries.shift();
    if (removed === undefined) {
      return;
    }
    this.totalBytes = Math.max(0, this.totalBytes - removed.entryBytes);
    this.droppedCount += 1;
  }
}

export interface BuildSocialDebugExportInput {
  platform: string;
  pageUrl: string;
  capturedAt: string;
  responses: readonly SocialDebugEntry[];
  dropped: number;
}

/**
 * Builds the download payload and re-bounds it through a fresh buffer.
 *
 * The content script normally passes a snapshot, but the export builder is a
 * public pure function: it must not emit oversized metadata or bodies if a
 * caller hands it an edited array. Entries rejected during this pass are added
 * to the reported dropped count.
 */
export function buildSocialDebugExport(input: BuildSocialDebugExportInput): SocialDebugExport {
  const buffer = new SocialDebugBuffer();
  for (const response of input.responses) {
    buffer.record(response);
  }
  return {
    platform: input.platform,
    pageUrl: input.pageUrl,
    capturedAt: input.capturedAt,
    responses: buffer.snapshot(),
    dropped: input.dropped + buffer.dropped,
  };
}

/** The stored flag is only on when it is exactly boolean true. */
export function isSocialDebugCaptureEnabled(value: unknown): boolean {
  return value === true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSocialDebugStatusRequest(
  value: unknown,
): value is { type: typeof SOCIAL_DEBUG_STATUS_REQUEST } {
  return isRecord(value) && value['type'] === SOCIAL_DEBUG_STATUS_REQUEST;
}

export function isSocialDebugExportRequest(
  value: unknown,
): value is { type: typeof SOCIAL_DEBUG_EXPORT_REQUEST } {
  return isRecord(value) && value['type'] === SOCIAL_DEBUG_EXPORT_REQUEST;
}

/** Validates a content-script status response before the popup renders it. */
export function isSocialDebugStatusResponse(value: unknown): value is SocialDebugStatusResponse {
  if (!isRecord(value) || value['ok'] !== true) {
    return false;
  }
  return (
    typeof value['enabled'] === 'boolean' &&
    typeof value['count'] === 'number' &&
    Number.isSafeInteger(value['count']) &&
    value['count'] >= 0 &&
    typeof value['bytes'] === 'number' &&
    Number.isSafeInteger(value['bytes']) &&
    value['bytes'] >= 0 &&
    typeof value['dropped'] === 'number' &&
    Number.isSafeInteger(value['dropped']) &&
    value['dropped'] >= 0
  );
}

function isDebugEntry(value: unknown): value is SocialDebugEntry {
  return (
    isRecord(value) &&
    typeof value['url'] === 'string' &&
    typeof value['status'] === 'number' &&
    typeof value['contentType'] === 'string' &&
    'body' in value &&
    typeof value['pageUrl'] === 'string' &&
    typeof value['capturedAt'] === 'string'
  );
}

/** Validates a content-script export response before the popup downloads it. */
export function isSocialDebugExportResponse(value: unknown): value is SocialDebugExportResponse {
  if (!isRecord(value) || value['ok'] !== true) {
    return false;
  }
  return (
    typeof value['platform'] === 'string' &&
    typeof value['pageUrl'] === 'string' &&
    typeof value['capturedAt'] === 'string' &&
    Array.isArray(value['responses']) &&
    value['responses'].every((entry) => isDebugEntry(entry)) &&
    typeof value['dropped'] === 'number' &&
    Number.isSafeInteger(value['dropped']) &&
    value['dropped'] >= 0
  );
}

/** Validates the stable failure envelope both debug responses share. */
export function isSocialDebugFailureResponse(value: unknown): value is SocialDebugFailureResponse {
  return (
    isRecord(value) &&
    value['ok'] === false &&
    typeof value['code'] === 'string' &&
    typeof value['error'] === 'string'
  );
}
