import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { BUILTIN_SKILLS } from '@openscout/agent-runtime';
import { loadSkills } from 'load-skills';

import type { SkillSettings, SkillSettingsStore } from './skill-settings-store.ts';

/**
 * Read-only discovery of Agent Skills.
 *
 * Two kinds of skill exist:
 * - `builtin` skills ship inside `@openscout/agent-runtime` and are
 *   enabled by default.
 * - `global` skills are read from the user's skill roots (`~/.agents/skills`,
 *   `~/.claude/skills`, `~/.config/opencode/skills` and any extra root in
 *   settings). They are disabled by default: installing a skill on the machine
 *   must not silently change what the research agent may do.
 *
 * Precedence follows the loader's documented override flow: a global skill
 * shadows a built-in of the same name, and among roots the first root wins.
 * Shadowed entries stay in `list()` (so the UI can explain them) but are never
 * returned by `candidates()`.
 *
 * `discover` is injectable; tests pass a fake so they never read the real
 * user's home directory.
 */

export interface SkillRoot {
  id: string;
  path: string;
}

/** Body size (characters) above which the catalog gets expensive (§6.5). */
export const SKILL_BODY_WARN_CHARS = 20_000;

export interface SkillEntry {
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

/**
 * The prompt-facing shape (mirrors `SkillCandidate` in
 * `packages/agent-runtime/src/skills/prompt.ts`). Declared locally so this
 * service does not depend on a file that may not exist yet.
 */
export interface SkillCandidate {
  name: string;
  description: string;
  content: string;
  source: 'builtin' | 'global';
  enabled: boolean;
}

export interface SkillCatalogOptions {
  settings: SkillSettingsStore;
  /** Defaults to `defaultSkillRoots(home)`. */
  roots?: SkillRoot[];
  home?: string;
  /** Defaults to `loadSkills` from `load-skills`; injected in tests. */
  discover?: typeof loadSkills;
}

export interface CandidateOverrides {
  include: readonly string[];
  exclude: readonly string[];
}

/** The standard global skill locations, in precedence order. */
export function defaultSkillRoots(home: string = homedir()): SkillRoot[] {
  return [
    { id: 'agents', path: join(home, '.agents', 'skills') },
    { id: 'claude', path: join(home, '.claude', 'skills') },
    { id: 'opencode', path: join(home, '.config', 'opencode', 'skills') },
  ];
}

/**
 * A custom root's stable id.
 *
 * Derived from the path, not its index: reordering or removing one root must
 * not silently re-point another root's id and orphan its toggles. A Windows
 * path contains a colon, so a plain `custom:<path>` would break id parsing;
 * the hash avoids that as well.
 */
export function customRootId(path: string): string {
  const digest = createHash('sha1').update(path).digest('hex').slice(0, 8);
  return `custom-${digest}`;
}

/** Builds the stable id persisted in `skill-settings.json`. */
export function skillIdFor(source: 'builtin' | 'global', rootId: string, name: string): string {
  return source === 'builtin' ? `builtin:${name}` : `global:${rootId}:${name}`;
}

/**
 * The §6.5 warning: the skill still loads, but the user is told the catalog is
 * getting expensive. Empty for a normal-sized body.
 */
function oversizedBodyWarning(content: unknown): string[] {
  const size = typeof content === 'string' ? content.length : 0;
  return size > SKILL_BODY_WARN_CHARS
    ? [`skill body is ${Math.round(size / 1000)}k characters; loading it uses a lot of context`]
    : [];
}

function cloneEntry(entry: SkillEntry): SkillEntry {
  return { ...entry, warnings: [...entry.warnings] };
}

function isName(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export class SkillCatalog {
  readonly #settings: SkillSettingsStore;
  readonly #roots: SkillRoot[];
  readonly #discover: typeof loadSkills;
  /** Set by `scan()`; `list()` returns a copy. */
  #entries: SkillEntry[] = [];

  constructor(options: SkillCatalogOptions) {
    this.#settings = options.settings;
    this.#roots = options.roots ?? defaultSkillRoots(options.home);
    this.#discover = options.discover ?? loadSkills;
  }

  /**
   * Rebuilds the entry list from built-ins and (when enabled) the global roots.
   * A missing or unreadable root is skipped, never fatal.
   */
  async scan(): Promise<SkillEntry[]> {
    const settings = await this.#settings.getSettings();
    const entries: SkillEntry[] = [];
    const byName = new Map<string, SkillEntry>();

    if (settings.scanGlobal) {
      const roots = this.#rootsWithCustom(settings);
      for (const root of roots) {
        const loaded = await this.#loadRoot(root, settings);
        for (const entry of loaded) {
          const winner = byName.get(entry.name);
          if (winner !== undefined) {
            entry.shadowedBy = winner.id;
            entries.push(entry);
            continue;
          }
          byName.set(entry.name, entry);
          entries.push(entry);
        }
      }
    }

    for (const skill of BUILTIN_SKILLS) {
      const id = skillIdFor('builtin', 'builtin', skill.name);
      const winner = byName.get(skill.name);
      const entry: SkillEntry = {
        id,
        name: skill.name,
        description: skill.description,
        content: skill.content,
        source: 'builtin',
        enabled: settings.skills[id]?.enabled ?? true,
        warnings: [...skill.warnings],
        ...(winner === undefined ? {} : { shadowedBy: winner.id }),
      };
      if (winner === undefined) {
        byName.set(skill.name, entry);
      }
      entries.push(entry);
    }

    this.#entries = entries;
    return this.list();
  }

  /** Snapshot of the last scan. Empty until `scan()` runs. */
  list(): SkillEntry[] {
    return this.#entries.map(cloneEntry);
  }

  /**
   * The skills to inject into a prompt.
   *
   * Exclude wins over include, and include wins over the stored toggle. Only
   * enabled, non-shadowed entries are returned.
   */
  candidates(overrides: CandidateOverrides): SkillCandidate[] {
    const include = new Set(overrides.include);
    const exclude = new Set(overrides.exclude);

    return this.#entries
      .filter((entry) => entry.shadowedBy === undefined)
      .filter((entry) => {
        const matches = (set: ReadonlySet<string>): boolean =>
          set.has(entry.id) || set.has(entry.name);
        if (matches(exclude)) {
          return false;
        }
        return matches(include) ? true : entry.enabled;
      })
      .map((entry) => ({
        name: entry.name,
        description: entry.description,
        content: entry.content,
        source: entry.source,
        enabled: true,
      }));
  }

  /** Persists a toggle and reflects it in the current snapshot. */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    await this.#settings.setEnabled(id, enabled);
    this.#entries = this.#entries.map((entry) => (entry.id === id ? { ...entry, enabled } : entry));
  }

  #rootsWithCustom(settings: SkillSettings): SkillRoot[] {
    const known = new Set(this.#roots.map((root) => root.path));
    const custom = settings.roots
      .filter((path) => !known.has(path))
      .map((path) => ({ id: customRootId(path), path }));
    return [...this.#roots, ...custom];
  }

  async #loadRoot(root: SkillRoot, settings: SkillSettings): Promise<SkillEntry[]> {
    let result: Awaited<ReturnType<typeof loadSkills>>;
    try {
      result = await this.#discover({ paths: [root.path], recursive: false });
    } catch {
      // A missing or unreadable root must never block discovery.
      return [];
    }

    const entries: SkillEntry[] = [];
    for (const [name, skill] of Object.entries(result.skills ?? {})) {
      const meta = skill.meta ?? {};
      const skillName = isName(meta.name) ? meta.name : name;
      if (!isName(skillName)) {
        continue;
      }
      const id = skillIdFor('global', root.id, skillName);
      entries.push({
        id,
        name: skillName,
        description: isName(meta.description) ? meta.description : '',
        content: typeof skill.content === 'string' ? skill.content : '',
        source: 'global',
        // Global skills are opt-in: only an explicit `enabled: true` turns them on.
        enabled: settings.skills[id]?.enabled === true,
        ...(typeof skill.skillPath === 'string' ? { path: skill.skillPath } : {}),
        warnings: oversizedBodyWarning(skill.content),
      });
    }

    entries.sort((left, right) => left.name.localeCompare(right.name));
    return entries;
  }
}
