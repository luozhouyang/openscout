import type { Skill } from '@openscout/contracts';
import { AppError } from '@openscout/shared';

import type { SkillCatalog, SkillEntry } from '../../services/skill-catalog.ts';
import type { SkillSettingsStore } from '../../services/skill-settings-store.ts';

/**
 * `skills.list` / `skills.refresh` / `skills.get` / `skills.setEnabled` IPC
 * handlers.
 *
 * Skills are read from disk by `SkillCatalog` and are never editable through
 * IPC: `editable` is always `false`, and the only mutation is the stored
 * enabled toggle. Registration is performed by the router.
 */

export interface SkillsIpcHandlers {
  list(): Promise<Skill[]>;
  /** Forces a fresh disk scan (the "Rescan" button). */
  refresh(): Promise<Skill[]>;
  get(input: { id: string }): Promise<Skill>;
  setEnabled(input: { id: string; enabled: boolean }): Promise<void>;
  /** Reads the scan configuration (`scanGlobal`, custom roots). */
  getSettings(): Promise<SkillScanSettings>;
  setScanGlobal(input: { enabled: boolean }): Promise<void>;
  setRoots(input: { roots: string[] }): Promise<void>;
}

/** The subset of `skill-settings.json` the settings page may edit. */
export interface SkillScanSettings {
  scanGlobal: boolean;
  roots: string[];
}

export interface SkillsIpcDependencies {
  settings: SkillSettingsStore;
  catalog: SkillCatalog;
}

function toSkill(entry: SkillEntry): Skill {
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

export function createSkillsIpcHandlers(dependencies: SkillsIpcDependencies): SkillsIpcHandlers {
  const { catalog, settings } = dependencies;

  const refresh = async (): Promise<Skill[]> => {
    const entries = await catalog.scan();
    return entries.map(toSkill);
  };

  return {
    async list(): Promise<Skill[]> {
      return refresh();
    },

    async refresh(): Promise<Skill[]> {
      return refresh();
    },

    async get(input: { id: string }): Promise<Skill> {
      const entries = catalog.list();
      const entry = entries.find((candidate) => candidate.id === input.id);
      if (entry === undefined) {
        throw new AppError('INVALID_INPUT', `Skill "${input.id}" does not exist`);
      }
      return toSkill(entry);
    },

    async setEnabled(input: { id: string; enabled: boolean }): Promise<void> {
      const exists = catalog.list().some((entry) => entry.id === input.id);
      if (!exists) {
        throw new AppError('INVALID_INPUT', `Skill "${input.id}" does not exist`);
      }
      await catalog.setEnabled(input.id, input.enabled);
    },

    async getSettings(): Promise<SkillScanSettings> {
      const current = await settings.getSettings();
      return { scanGlobal: current.scanGlobal, roots: [...current.roots] };
    },

    async setScanGlobal(input: { enabled: boolean }): Promise<void> {
      await settings.setScanGlobal(input.enabled);
      // Reflect the change immediately instead of serving the stale snapshot.
      await catalog.scan();
    },

    async setRoots(input: { roots: string[] }): Promise<void> {
      await settings.setRoots(input.roots);
      await catalog.scan();
    },
  };
}
