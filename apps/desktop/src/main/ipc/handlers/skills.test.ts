import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BUILTIN_SKILLS } from '@openscout/agent-runtime';
import { loadSkills } from 'load-skills';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SkillCatalog, type SkillRoot } from '../../services/skill-catalog.ts';
import { SkillSettingsStore } from '../../services/skill-settings-store.ts';
import { createSkillsIpcHandlers } from './skills.ts';

let directory: string;
let settings: SkillSettingsStore;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pi-skills-ipc-'));
  settings = new SkillSettingsStore({ filePath: join(directory, 'skill-settings.json') });
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const ROOTS: SkillRoot[] = [{ id: 'agents', path: '/fake/.agents/skills' }];

function discoverWith(
  byRoot: Record<string, Array<{ meta: { name: string; description: string }; content: string }>>,
) {
  return vi.fn((async (config?: { paths?: string[] }) => {
    const path = config?.paths?.[0] ?? '';
    const skills: Record<string, unknown> = {};
    for (const skill of byRoot[path] ?? []) {
      skills[skill.meta.name] = skill;
    }
    return {
      skills,
      report: { paths: [], ignoredDuplicates: {}, invalidSkills: [] },
    };
  }) as unknown as typeof loadSkills);
}

function createHandlers(discover = discoverWith({})) {
  const catalog = new SkillCatalog({ settings, roots: ROOTS, discover });
  return { handlers: createSkillsIpcHandlers({ settings, catalog }), catalog, discover };
}

describe('skills IPC handlers', () => {
  it('lists built-ins and global skills in the contracts shape', async () => {
    const discover = discoverWith({
      [ROOTS[0]!.path]: [{ meta: { name: 'my-skill', description: 'Mine' }, content: '# mine' }],
    });
    const { handlers } = createHandlers(discover);

    const skills = await handlers.list();
    const builtin = skills.find((skill) => skill.source === 'builtin');
    const global = skills.find((skill) => skill.id === 'global:agents:my-skill');

    expect(skills).toHaveLength(BUILTIN_SKILLS.length + 1);
    expect(builtin).toMatchObject({ version: '1', tools: [], editable: false, enabled: true });
    expect(builtin?.id).toBe(`builtin:${builtin?.name}`);
    expect(global).toMatchObject({
      id: 'global:agents:my-skill',
      name: 'my-skill',
      description: 'Mine',
      content: '# mine',
      source: 'global',
      enabled: false,
      editable: false,
    });
    expect(global).not.toHaveProperty('path');
  });

  it('rescans on refresh', async () => {
    const discover = discoverWith({});
    const { handlers } = createHandlers(discover);
    await handlers.list();
    const first = discover.mock.calls.length;

    await handlers.refresh();

    expect(discover.mock.calls.length).toBe(first + 1);
  });

  it('gets a skill by id', async () => {
    const { handlers } = createHandlers();
    await handlers.refresh();
    const name = BUILTIN_SKILLS[0]!.name;

    await expect(handlers.get({ id: `builtin:${name}` })).resolves.toMatchObject({
      id: `builtin:${name}`,
      name,
    });
  });

  it('rejects an unknown id with a sanitized message', async () => {
    const { handlers } = createHandlers();
    await handlers.refresh();

    await expect(handlers.get({ id: 'nope' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'Skill "nope" does not exist',
    });
  });

  it('persists an enabled toggle', async () => {
    const discover = discoverWith({
      [ROOTS[0]!.path]: [{ meta: { name: 'my-skill', description: 'Mine' }, content: '# mine' }],
    });
    const { handlers } = createHandlers(discover);
    await handlers.refresh();

    await handlers.setEnabled({ id: 'global:agents:my-skill', enabled: true });

    await expect(settings.getSettings()).resolves.toMatchObject({
      skills: { 'global:agents:my-skill': { enabled: true } },
    });
    await expect(handlers.get({ id: 'global:agents:my-skill' })).resolves.toMatchObject({
      enabled: true,
    });
  });

  it('rejects a toggle for an unknown id', async () => {
    const { handlers } = createHandlers();
    await handlers.refresh();

    await expect(
      handlers.setEnabled({ id: 'global:agents:missing', enabled: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('reports shadowing on a built-in overridden by a global', async () => {
    const name = BUILTIN_SKILLS[0]!.name;
    const discover = discoverWith({
      [ROOTS[0]!.path]: [{ meta: { name, description: 'Override' }, content: '# override' }],
    });
    const { handlers } = createHandlers(discover);
    await handlers.refresh();

    await expect(handlers.get({ id: `builtin:${name}` })).resolves.toMatchObject({
      shadowedBy: `global:agents:${name}`,
    });
  });
  it('reports and updates the scan configuration', async () => {
    const discover = discoverWith({
      [ROOTS[0]!.path]: [{ meta: { name: 'my-skill', description: 'Mine' }, content: '# mine' }],
    });
    const { handlers } = createHandlers(discover);

    await expect(handlers.getSettings()).resolves.toEqual({ scanGlobal: true, roots: [] });

    await handlers.setScanGlobal({ enabled: false });
    expect((await handlers.getSettings()).scanGlobal).toBe(false);
    // Disk scanning off keeps built-ins and drops the global skill.
    expect((await handlers.list()).map((skill) => skill.source)).not.toContain('global');

    await handlers.setScanGlobal({ enabled: true });
    await handlers.setRoots({ roots: ['/another/root'] });
    expect((await handlers.getSettings()).roots).toEqual(['/another/root']);
  });
});
