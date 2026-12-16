import type { ReactNode } from 'react';

import { useT } from '../i18n';

interface SettingsSection {
  label: string;
  items: readonly { to: string; label: string }[];
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  {
    label: 'settings.nav.group.general',
    items: [
      { to: '/settings/general', label: 'settings.nav.general' },
      { to: '/settings/platforms', label: 'common.nav.platforms' },
      { to: '/settings/data-sources', label: 'common.nav.dataSources' },
      { to: '/settings/extension', label: 'common.nav.extension' },
      { to: '/settings/database', label: 'common.nav.database' },
    ],
  },
  {
    label: 'settings.nav.group.ai',
    items: [
      { to: '/settings/ai-providers', label: 'common.nav.aiProviders' },
      { to: '/settings/agent', label: 'common.nav.agent' },
      { to: '/settings/mcp-servers', label: 'common.nav.mcpServers' },
      { to: '/settings/skills', label: 'common.nav.skills' },
    ],
  },
  {
    label: 'settings.nav.group.about',
    items: [{ to: '/settings/about', label: 'common.nav.about' }],
  },
];

interface SettingsLayoutProps {
  path: string;
  children: ReactNode;
}

/** Secondary navigation for the settings area. */
export function SettingsLayout({ path, children }: SettingsLayoutProps) {
  const t = useT();
  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label={t('settings.nav.aria')}
        className="w-56 shrink-0 overflow-y-auto border-r border-border p-4"
      >
        {SETTINGS_SECTIONS.map((section) => (
          <div key={section.label} className="mb-4">
            <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">
              {t(section.label)}
            </p>
            <ul className="flex flex-col gap-1">
              {section.items.map((item) => (
                <li key={item.to}>
                  <a
                    href={`#${item.to}`}
                    aria-current={path === item.to ? 'page' : undefined}
                    className="block rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none aria-[current=page]:bg-muted aria-[current=page]:font-medium"
                  >
                    {t(item.label)}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
