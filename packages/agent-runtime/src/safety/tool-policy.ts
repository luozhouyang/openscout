/**
 * Tool permission boundary (spec §17.3).
 *
 * Tool permissions are configured by the application, never by the model or by
 * text inside a tool result. A tool outside the allowed set is denied outright;
 * a high-risk tool additionally requires a confirmation injected by the UI.
 * A confirmation that is marked as coming from model input alone is ignored.
 */

import { AppError } from '@openscout/shared';

import { DEFAULT_KNOWN_TOOLS } from '../skills/loader.ts';

/** Operations that change durable state, spend money or leave the machine. */
export const HIGH_RISK_TOOLS: readonly string[] = [
  'create_research_task',
  'delete_research_task',
  'delete_data',
  'export_research_report',
  'export_file',
  'change_settings',
  'update_settings',
  'call_paid_api',
];

const HIGH_RISK_PATTERN = /(^|_)(delete|remove|destroy|export|purchase|charge|settings?)(_|$)/i;

export type ConfirmationSource = 'user' | 'system';
export type ToolCallOrigin = 'model' | 'user' | 'system' | 'app';

export interface ToolPolicyContext {
  /** Full tool allow-list configured by the application. */
  allowedTools?: readonly string[];
  /** Alias used by callers that already hold the registry list. */
  knownTools?: readonly string[];
  /** True only after the user or application confirmed the call. */
  confirmed?: boolean;
  /** Where the confirmation came from. */
  confirmationSource?: ConfirmationSource;
  /** Where the tool call originated. Model-origin calls cannot self-confirm. */
  origin?: ToolCallOrigin;
}

export interface ToolPolicyOptions {
  /** Tools the application registered. Defaults to the MCP registry list. */
  knownTools?: readonly string[];
}

/** True for tools that always need explicit confirmation. */
export function isHighRiskTool(tool: string): boolean {
  return HIGH_RISK_TOOLS.includes(tool) || HIGH_RISK_PATTERN.test(tool);
}

/**
 * Denies unknown tools and unconfirmed high-risk tools.
 *
 * @throws AppError `AGENT_ERROR` when the call is not allowed.
 */
export function assertToolAllowed(tool: string, context: ToolPolicyContext = {}): void {
  const allowed = new Set(context.allowedTools ?? context.knownTools ?? DEFAULT_KNOWN_TOOLS);
  if (!allowed.has(tool)) {
    throw new AppError('AGENT_ERROR', `unknown tool "${tool}" is not registered`, {
      context: { tool, reason: 'unknown_tool' },
    });
  }

  if (!isHighRiskTool(tool)) {
    return;
  }

  const modelOnlyConfirmation =
    context.origin === 'model' &&
    context.confirmationSource !== 'user' &&
    context.confirmationSource !== 'system';
  if (modelOnlyConfirmation || context.confirmed !== true) {
    throw new AppError(
      'AGENT_ERROR',
      `high-risk tool "${tool}" requires explicit user confirmation`,
      { context: { tool, reason: 'confirmation_required' } },
    );
  }
}

/** Object-oriented facade for callers that bind a tool list once. */
export class ToolPolicy {
  private readonly knownTools: readonly string[];

  constructor(options: ToolPolicyOptions = {}) {
    this.knownTools = options.knownTools ?? DEFAULT_KNOWN_TOOLS;
  }

  static assertAllowed(tool: string, context: ToolPolicyContext = {}): void {
    assertToolAllowed(tool, context);
  }

  assertAllowed(tool: string, context: ToolPolicyContext = {}): void {
    assertToolAllowed(tool, {
      ...context,
      allowedTools: context.allowedTools ?? context.knownTools ?? this.knownTools,
    });
  }
}
