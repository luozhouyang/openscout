import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BUILTIN_SKILLS } from '@openscout/agent-runtime';
import { loadSkills } from 'load-skills';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  SKILL_BODY_WARN_CHARS,
  SkillCatalog,
  customRootId,
  defaultSkillRoots,
  skillIdFor,
  type SkillRoot,
} from '../../src/services/skill-catalog.ts';
import { SkillSettingsStore } from '../../src/services/skill-settings-store.ts';

let directory: string;
let settings: SkillSettingsStore;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pi-skill-catalog-'));
  settings = new SkillSettingsStore({ filePath: join(directory, 'skill-settings.json') });
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

interface FakeSkill {
  meta: { name: string; description: string };
  content: string;
}

/**
 * Fake discovery: a map of root path -> skills. Unknown paths (and paths
 * listed in `missing`) reject, exercising the missing-root path without ever
 * touching the real home directory.
 */
function fakeDiscover(byRoot: Record<string, FakeSkill[]>, missing: string[] = []) {
  return (async (config?: { paths?: string[] }) => {
    const path = config?.paths?.[0] ?? '';
    if (missing.includes(path)) {
      throw new Error(`ENOENT: ${path}`);
    }
    const skills: Record<string, FakeSkill> = {};
    for (const skill of byRoot[path] ?? []) {
      skills[skill.meta.name] = skill;
    }
    return {
      skills: skills as unknown as Record<string, never>,
      report: { paths: [], ignoredDuplicates: {}, invalidSkills: [] },
    };
  }) as unknown as typeof loadSkills;
}

const ROOTS: SkillRoot[] = [
  { id: 'agents', path: '/home/test/.agents/skills' },
  { id: 'claude', path: '/home/test/.claude/skills' },
];

function globalSkill(name: string, description = `${name} description`): FakeSkill {
  return { meta: { name, description }, content: `# ${name}` };
}

function createCatalog(
  roots: Record<string, FakeSkill[]>,
  overrides: { missing?: string[]; rootList?: SkillRoot[] } = {},
): SkillCatalog {
  return new SkillCatalog({
    settings,
    roots: overrides.rootList ?? ROOTS,
    discover: fakeDiscover(roots, overrides.missing),
  });
}

const BUILTIN_NAME = BUILTIN_SKILLS[0]?.name ?? 'product-discovery';
const BUILTIN_COUNT = BUILTIN_SKILLS.length;

describe('defaultSkillRoots', () => {
  it('lists the three standard roots in order', () => {
    const roots = defaultSkillRoots('/home/test');
    expect(roots).toEqual([
      { id: 'agents', path: '/home/test/.agents/skills' },
      { id: 'claude', path: '/home/test/.claude/skills' },
      { id: 'opencode', path: '/home/test/.config/opencode/skills' },
    ]);
  });
});

describe('skillIdFor', () => {
  it('builds stable ids per source', () => {
    expect(skillIdFor('builtin', 'builtin', 'foo')).toBe('builtin:foo');
    expect(skillIdFor('global', 'agents', 'foo')).toBe('global:agents:foo');
  });
});

describe('SkillCatalog', () => {
  it('keeps global skills disabled by default', async () => {
    const catalog = createCatalog({ [ROOTS[0]!.path]: [globalSkill('my-skill')] });

    const entries = await catalog.scan();
    const global = entries.find((entry) => entry.id === 'global:agents:my-skill');

    expect(global).toMatchObject({ source: 'global', enabled: false });
  });

  it('honours a stored enable toggle', async () => {
    await settings.setEnabled('global:agents:my-skill', true);
    const catalog = createCatalog({ [ROOTS[0]!.path]: [globalSkill('my-skill')] });

    const entries = await catalog.scan();

    expect(entries.find((entry) => entry.id === 'global:agents:my-skill')?.enabled).toBe(true);
  });

  it('keeps built-ins enabled by default and honours an override', async () => {
    await settings.setEnabled(`builtin:${BUILTIN_NAME}`, false);
    const catalog = createCatalog({});

    const entries = await catalog.scan();
    const builtins = entries.filter((entry) => entry.source === 'builtin');

    expect(builtins).toHaveLength(BUILTIN_COUNT);
    expect(builtins.filter((entry) => entry.enabled)).toHaveLength(BUILTIN_COUNT - 1);
    expect(entries.find((entry) => entry.id === `builtin:${BUILTIN_NAME}`)?.enabled).toBe(false);
  });

  it('skips disk scanning when scanGlobal is false but keeps built-ins', async () => {
    await settings.setScanGlobal(false);
    const discover = fakeDiscover({ [ROOTS[0]!.path]: [globalSkill('my-skill')] });
    let calls = 0;
    const catalog = new SkillCatalog({
      settings,
      roots: ROOTS,
      discover: ((config?: { paths?: string[] }) => {
        calls += 1;
        return discover(config);
      }) as unknown as typeof loadSkills,
    });

    const entries = await catalog.scan();

    expect(calls).toBe(0);
    expect(entries.some((entry) => entry.source === 'global')).toBe(false);
    expect(entries.filter((entry) => entry.source === 'builtin')).toHaveLength(BUILTIN_COUNT);
  });

  it('marks the later duplicate as shadowed by the first root', async () => {
    const catalog = createCatalog({
      [ROOTS[0]!.path]: [globalSkill('shared')],
      [ROOTS[1]!.path]: [globalSkill('shared')],
    });

    const entries = await catalog.scan();
    const shared = entries.filter((entry) => entry.name === 'shared');

    expect(shared).toHaveLength(2);
    expect(shared[0]).toMatchObject({ id: 'global:agents:shared' });
    expect(shared[0]?.shadowedBy).toBeUndefined();
    expect(shared[1]).toMatchObject({ id: 'global:claude:shared' });
    expect(shared[1]?.shadowedBy).toBe('global:agents:shared');
  });

  it('shadows a built-in with a global of the same name', async () => {
    const catalog = createCatalog({ [ROOTS[0]!.path]: [globalSkill(BUILTIN_NAME)] });

    const entries = await catalog.scan();
    const builtin = entries.find((entry) => entry.id === `builtin:${BUILTIN_NAME}`);
    const global = entries.find((entry) => entry.id === `global:agents:${BUILTIN_NAME}`);

    expect(global?.shadowedBy).toBeUndefined();
    expect(builtin?.shadowedBy).toBe(`global:agents:${BUILTIN_NAME}`);
  });

  it('tolerates a missing root', async () => {
    const catalog = createCatalog(
      { [ROOTS[1]!.path]: [globalSkill('only-claude')] },
      { missing: [ROOTS[0]!.path] },
    );

    const entries = await catalog.scan();

    expect(entries.find((entry) => entry.name === 'only-claude')).toMatchObject({
      id: 'global:claude:only-claude',
    });
    expect(entries.filter((entry) => entry.source === 'builtin')).toHaveLength(BUILTIN_COUNT);
  });

  it('returns only enabled, non-shadowed skills as candidates', async () => {
    await settings.setEnabled('global:agents:enabled-skill', true);
    await settings.setEnabled('global:agents:shared', true);
    const catalog = createCatalog({
      [ROOTS[0]!.path]: [globalSkill('enabled-skill'), globalSkill('shared')],
      [ROOTS[1]!.path]: [globalSkill('shared')],
    });
    await catalog.scan();

    const candidates = catalog.candidates({ include: [], exclude: [] });

    const names = candidates.map((candidate) => candidate.name);
    expect(names).toContain('enabled-skill');
    expect(names.filter((name) => name === 'shared')).toHaveLength(1);
    expect(candidates.every((candidate) => candidate.enabled)).toBe(true);
    expect(candidates.every((candidate) => candidate.source !== undefined)).toBe(true);
  });

  it('applies include and exclude overrides, exclude winning', async () => {
    await settings.setEnabled('global:agents:off-skill', true);
    const catalog = createCatalog({
      [ROOTS[0]!.path]: [globalSkill('on-skill'), globalSkill('off-skill')],
    });
    await catalog.scan();

    const included = catalog.candidates({ include: ['on-skill'], exclude: [] });
    expect(included.map((candidate) => candidate.name)).toContain('on-skill');

    const excluded = catalog.candidates({ include: ['on-skill'], exclude: ['on-skill'] });
    expect(excluded.map((candidate) => candidate.name)).not.toContain('on-skill');
  });

  it('lets include force-enable a disabled skill', async () => {
    const catalog = createCatalog({ [ROOTS[0]!.path]: [globalSkill('dormant')] });
    await catalog.scan();

    const candidates = catalog.candidates({
      include: ['global:agents:dormant'],
      exclude: [],
    });

    expect(candidates.map((candidate) => candidate.name)).toContain('dormant');
  });

  it('reflects a toggle set through the catalog without rescanning', async () => {
    const catalog = createCatalog({ [ROOTS[0]!.path]: [globalSkill('live')] });
    await catalog.scan();

    await catalog.setEnabled('global:agents:live', true);

    expect(catalog.list().find((entry) => entry.id === 'global:agents:live')?.enabled).toBe(true);
    expect((await settings.getSettings()).skills['global:agents:live']).toEqual({ enabled: true });
  });
  it('derives a custom root id from the path, not its position', async () => {
    // Reordering the configured roots must not re-point an existing toggle.
    const paths = ['/opt/first/skills', '/opt/second/skills'];
    const ids = paths.map(customRootId);

    expect(ids).toEqual([customRootId(paths[0]!), customRootId(paths[1]!)]);
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).toMatch(/^custom-[0-9a-f]{8}$/);
    // A Windows path with a colon cannot break id parsing.
    expect(customRootId('C:\\Users\\a\\skills')).toMatch(/^custom-[0-9a-f]{8}$/);
  });

  it('warns about an oversized skill body without refusing to load it', async () => {
    const huge = 'x'.repeat(SKILL_BODY_WARN_CHARS + 1);
    const catalog = createCatalog({
      [ROOTS[0]!.path]: [
        { meta: { name: 'huge', description: 'big' }, content: huge },
        globalSkill('small'),
      ],
    });

    const entries = await catalog.scan();

    expect(entries.find((entry) => entry.name === 'huge')?.warnings).toEqual([
      expect.stringContaining('context'),
    ]);
    expect(entries.find((entry) => entry.name === 'small')?.warnings).toEqual([]);
  });
});
