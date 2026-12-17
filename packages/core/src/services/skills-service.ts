import type { Skill } from '@openscout/contracts';
import { AppError } from '@openscout/shared';

export interface SkillEntryLike {
  id: string;
  name: string;
  description: string;
  content: string;
  source: 'builtin' | 'global';
  enabled: boolean;
  path?: string;
  warnings: string[];
  shadowedBy?: string;
}

export interface SkillCatalogPort {
  scan(): Promise<SkillEntryLike[]>;
  list(): SkillEntryLike[];
  setEnabled(id: string, enabled: boolean): Promise<void>;
}

export interface SkillSettingsPort {
  getSettings(): Promise<{ scanGlobal: boolean; roots: string[] }>;
  setScanGlobal(enabled: boolean): Promise<void>;
  setRoots(roots: string[]): Promise<void>;
}

export interface SkillScanSettings {
  scanGlobal: boolean;
  roots: string[];
}

export interface SkillsDependencies {
  settings: SkillSettingsPort;
  catalog: SkillCatalogPort;
}

function toSkill(entry: SkillEntryLike): Skill {
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    version: '1',
    tools: [],
    content: entry.content,
    source: entry.source,
    enabled: entry.enabled,
    warnings: [...entry.warnings],
    editable: false,
    ...(entry.path === undefined ? {} : { path: entry.path }),
    ...(entry.shadowedBy === undefined ? {} : { shadowedBy: entry.shadowedBy }),
  };
}

export class SkillsService {
  private readonly catalog: SkillCatalogPort;
  private readonly settings: SkillSettingsPort;

  constructor(dependencies: SkillsDependencies) {
    this.catalog = dependencies.catalog;
    this.settings = dependencies.settings;
  }

  private async refresh(): Promise<Skill[]> {
    const entries = await this.catalog.scan();
    return entries.map(toSkill);
  }

  async list(): Promise<Skill[]> {
    return this.refresh();
  }

  async get(input: { id: string }): Promise<Skill> {
    const entries = this.catalog.list();
    const entry = entries.find((candidate) => candidate.id === input.id);
    if (entry === undefined) {
      throw new AppError('INVALID_INPUT', `Skill "${input.id}" does not exist`);
    }
    return toSkill(entry);
  }

  async setEnabled(input: { id: string; enabled: boolean }): Promise<void> {
    const exists = this.catalog.list().some((entry) => entry.id === input.id);
    if (!exists) {
      throw new AppError('INVALID_INPUT', `Skill "${input.id}" does not exist`);
    }
    await this.catalog.setEnabled(input.id, input.enabled);
  }

  async getSettings(): Promise<SkillScanSettings> {
    const current = await this.settings.getSettings();
    return { scanGlobal: current.scanGlobal, roots: [...current.roots] };
  }

  async setScanGlobal(input: { enabled: boolean }): Promise<void> {
    await this.settings.setScanGlobal(input.enabled);
    await this.catalog.scan();
  }

  async setRoots(input: { roots: string[] }): Promise<void> {
    await this.settings.setRoots(input.roots);
    await this.catalog.scan();
  }
}
