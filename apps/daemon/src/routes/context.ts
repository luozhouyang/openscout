import type { Logger } from 'pino';

import type { ResearchRunServicePort } from '@openscout/core';
import type { McpConnectionManager } from '@openscout/mcp-client';

import type { AgentService } from '../agent/agent-service.ts';
import type { AppPaths } from '../app-paths.ts';
import type { ChannelService } from '../channel/service.ts';
import type { EventHub } from '../events.ts';
import type { AutoStartStatus } from '@openscout/contracts';
import type { UpdateController } from '../services/update-service.ts';
import type { AiProviderService } from '../services/ai-provider-service.ts';
import type { AiProviderSettingsStore } from '../services/ai-provider-settings.ts';
import type { DesktopContainer } from '../services/container.ts';
import type { McpSettingsStore } from '../services/mcp-settings-store.ts';
import type { SecretStore } from '../services/secret-store.ts';
import type { SkillCatalog } from '../services/skill-catalog.ts';
import type { SkillSettingsStore } from '../services/skill-settings-store.ts';
import type { ToolsetSettingsStore } from '../services/toolset-settings-store.ts';
import type { WindowSettingsStore } from '../services/window-settings-store.ts';

export interface AutoStartService {
  get(): AutoStartStatus | Promise<AutoStartStatus>;
  set(enabled: boolean): AutoStartStatus | Promise<AutoStartStatus>;
}

export interface ReportFilePayload {
  data: Uint8Array;
  format: string;
  filename: string;
}

/** Raw runtime dependencies shared by route modules. */
export interface DaemonContext {
  appVersion: string;
  appPaths: AppPaths;
  logger: Logger;
  hub: EventHub;
  container: DesktopContainer;
  channel: ChannelService;
  toolsetSettings: ToolsetSettingsStore;
  windowSettingsStore: WindowSettingsStore;
  updateController: UpdateController;
  autostart: AutoStartService;
  researchRuns: ResearchRunServicePort;
  aiProviderSettings: AiProviderSettingsStore;
  secretStore: SecretStore;
  aiProviderService: AiProviderService;
  mcpSettings: McpSettingsStore;
  mcpManager: McpConnectionManager;
  skillSettings: SkillSettingsStore;
  skillCatalog: SkillCatalog;
  agentService: AgentService;
  reportFiles: {
    read(reportId: string): Promise<ReportFilePayload | undefined>;
  };
}

let activeContext: DaemonContext | undefined;

export function setDaemonContext(context: DaemonContext | undefined): void {
  activeContext = context;
}

export function getDaemonContext(): DaemonContext {
  if (activeContext === undefined) {
    throw new Error('OpenScout daemon context is not initialized');
  }
  return activeContext;
}
