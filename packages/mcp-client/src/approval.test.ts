import type { ExternalToolPolicy, McpServerConfig } from '@openscout/contracts';
import { describe, expect, it } from 'vitest';

import {
  approvalMapFor,
  buildToolPolicies,
  classifyToolName,
  resolveToolPolicy,
} from './approval.ts';

function server(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: 'ss',
    name: 'SellerSprite',
    enabled: true,
    transport: 'http',
    url: 'https://mcp.sellersprite.com/mcp',
    headers: {},
    secretHeaders: [],
    toolAllowlist: [],
    toolDenylist: [],
    toolPolicies: {},
    approvalMode: 'manual',
    maxExposedTools: 20,
    connectTimeoutMs: 5000,
    toolTimeoutMs: 30000,
    maxCallsPerRun: 20,
    requestsPerMinute: 40,
    ...overrides,
  };
}

const tools = [
  { name: 'mcp__ss__get_listing', serverId: 'ss', originalName: 'get_listing' },
  { name: 'mcp__ss__delete_account', serverId: 'ss', originalName: 'delete_account' },
  { name: 'mcp__gone__get_listing', serverId: 'gone', originalName: 'get_listing' },
];

describe('classifyToolName', () => {
  it('classifies vendor-neutral read verbs as read-only', () => {
    expect(classifyToolName('get_listing')).toBe('read-only');
    expect(classifyToolName('list_products')).toBe('read-only');
    expect(classifyToolName('keyword_search')).toBe('read-only');
  });

  it('classifies mutating verbs first', () => {
    expect(classifyToolName('delete_account')).toBe('mutating');
    expect(classifyToolName('order_create')).toBe('mutating');
    expect(classifyToolName('export_csv')).toBe('mutating');
  });

  it('treats the extended vendor-neutral write verbs as mutating', () => {
    const writeTools = [
      'asin_edit',
      'keyword_add',
      'category_push',
      'review_reply',
      'traffic_sync',
      'bsr_refresh',
      'mark_read',
      'add_search',
      'find_and_replace',
      'toggle_review',
      'reply_review',
      'settings_update',
      'reset_preferences',
    ];

    for (const toolName of writeTools) {
      expect(classifyToolName(toolName), toolName).toBe('mutating');
    }

    const verbs = [
      'edit',
      'modify',
      'replace',
      'insert',
      'move',
      'mark',
      'toggle',
      'sync',
      'push',
      'pull',
      'reply',
      'clear',
      'reset',
      'cancel',
      'refund',
      'revoke',
      'grant',
      'ban',
      'approve',
      'reject',
      'sign',
      'login',
      'post',
      'put',
      'patch',
      'upsert',
      'assign',
      'attach',
      'detach',
      'enable',
      'disable',
    ];

    for (const verb of verbs) {
      expect(classifyToolName(`${verb}_thing`), verb).toBe('mutating');
    }
  });

  it('never classifies opaque execution verbs as read-only', () => {
    expect(classifyToolName('run_query')).toBe('unknown');
    expect(classifyToolName('execute_sql')).toBe('unknown');
    expect(classifyToolName('trigger_search')).toBe('unknown');
    expect(classifyToolName('trigger_get')).toBe('unknown');
    expect(classifyToolName('trigger_query')).toBe('unknown');
  });

  it('puts vendor nouns without a generic verb in the unknown bucket', () => {
    expect(classifyToolName('asin_detail')).toBe('unknown');
    expect(classifyToolName('asin_prediction_sales')).toBe('unknown');
    expect(classifyToolName('keepa_trend')).toBe('unknown');
  });

  it('splits camelCase, hyphen and dot separated names', () => {
    expect(classifyToolName('getListing')).toBe('read-only');
    expect(classifyToolName('deleteAccount')).toBe('mutating');
    expect(classifyToolName('asinDetail')).toBe('unknown');
    expect(classifyToolName('asin-detail')).toBe('unknown');
    expect(classifyToolName('keyword.search')).toBe('read-only');
  });

  it('matches whole tokens only', () => {
    expect(classifyToolName('getter')).toBe('unknown');
    expect(classifyToolName('forget')).toBe('unknown');
    expect(classifyToolName('settings')).toBe('unknown');
    expect(classifyToolName('reset')).toBe('mutating');
  });

  it('lets an opaque verb win over a read-only verb', () => {
    expect(classifyToolName('get_run_status')).toBe('unknown');
    expect(classifyToolName('run_get_status')).toBe('unknown');
  });

  it('leaves unrecognised names unknown', () => {
    expect(classifyToolName('trademark_lookup')).toBe('unknown');
    expect(classifyToolName('frobnicate')).toBe('unknown');
  });
});

describe('resolveToolPolicy', () => {
  it('denies by default in manual mode', () => {
    expect(resolveToolPolicy(server(), 'get_listing')).toBe('approval');
  });

  it('auto-runs only read-only tools in read-only-auto mode', () => {
    const readOnlyAuto = server({ approvalMode: 'read-only-auto' });

    expect(resolveToolPolicy(readOnlyAuto, 'get_listing')).toBe('auto');
    expect(resolveToolPolicy(readOnlyAuto, 'keyword_search')).toBe('auto');
    expect(resolveToolPolicy(readOnlyAuto, 'asin_detail')).toBe('approval');
    expect(resolveToolPolicy(readOnlyAuto, 'keepa_trend')).toBe('approval');
    expect(resolveToolPolicy(readOnlyAuto, 'delete_account')).toBe('approval');
  });

  it('still asks for unknown tools in read-only-auto mode', () => {
    expect(resolveToolPolicy(server({ approvalMode: 'read-only-auto' }), 'trademark_lookup')).toBe(
      'approval',
    );
  });

  it('auto-runs everything in auto mode', () => {
    expect(resolveToolPolicy(server({ approvalMode: 'auto' }), 'delete_account')).toBe('auto');
  });

  it('lets an explicit per-tool policy win', () => {
    expect(
      resolveToolPolicy(server({ toolPolicies: { delete_account: 'auto' } }), 'delete_account'),
    ).toBe('auto');
    expect(
      resolveToolPolicy(
        server({ approvalMode: 'auto', toolPolicies: { get_listing: 'approval' } }),
        'get_listing',
      ),
    ).toBe('approval');
  });

  it('ignores inherited members of the toolPolicies object', () => {
    const readOnlyAuto = server({ approvalMode: 'read-only-auto' });

    expect(resolveToolPolicy(readOnlyAuto, 'constructor')).toBe('approval');
    expect(resolveToolPolicy(readOnlyAuto, 'toString')).toBe('approval');
    expect(resolveToolPolicy(readOnlyAuto, 'valueOf')).toBe('approval');

    const explicit = { valueOf: 'auto' as ExternalToolPolicy };
    expect(resolveToolPolicy(server({ toolPolicies: explicit }), 'valueOf')).toBe('auto');
  });
});

describe('buildToolPolicies', () => {
  it('returns one entry per tool with its resolved policy', () => {
    const result = buildToolPolicies(server({ approvalMode: 'read-only-auto' }), [
      'get_listing',
      'trademark_lookup',
    ]);

    expect(result).toEqual([
      { originalName: 'get_listing', policy: 'auto' },
      { originalName: 'trademark_lookup', policy: 'approval' },
    ]);
  });

  it('preserves input order and does not deduplicate', () => {
    const result = buildToolPolicies(server({ approvalMode: 'read-only-auto' }), [
      'list_products',
      'get_listing',
      'list_products',
    ]);

    expect(result.map((entry) => entry.originalName)).toEqual([
      'list_products',
      'get_listing',
      'list_products',
    ]);
  });

  it('fails closed for prototype member names', () => {
    const result = buildToolPolicies(server({ approvalMode: 'read-only-auto' }), [
      'constructor',
      'toString',
    ]);

    expect(result).toEqual([
      { originalName: 'constructor', policy: 'approval' },
      { originalName: 'toString', policy: 'approval' },
    ]);
  });
});

describe('approvalMapFor', () => {
  it('maps auto tools to undefined and approval tools to user-approval', () => {
    expect(approvalMapFor([server({ approvalMode: 'read-only-auto' })], tools)).toEqual({
      mcp__ss__get_listing: undefined,
      mcp__ss__delete_account: 'user-approval',
      mcp__gone__get_listing: 'user-approval',
    });
  });

  it('fails closed for an unknown server id', () => {
    const result = approvalMapFor([], [tools[0]!]);

    expect(result['mcp__ss__get_listing']).toBe('user-approval');
  });
});
