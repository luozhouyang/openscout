import {
  assertMcpUrlIsSafe,
  namespaceToolName,
  parseImportDocument,
  resolveToolPolicy,
  secretKeyFor,
  secretKeysFor,
  toExportDocument,
} from '@openscout/mcp-client';
import type { McpClientPort } from '@openscout/core';

export const mcpClientPort: McpClientPort = {
  secretKeyFor,
  secretKeysFor,
  namespaceToolName,
  parseImportDocument,
  resolveToolPolicy,
  toExportDocument,
  assertMcpUrlIsSafe,
};
