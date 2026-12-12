import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
} from '@product-scout/ui/components/sidebar';
import {
  Boxes,
  Brain,
  Calculator,
  Compass,
  Database,
  FileBarChart,
  FlaskConical,
  Info,
  LayoutDashboard,
  LineChart,
  MessageSquare,
  PackageSearch,
  Plug,
  Settings2,
  Sparkles,
  Swords,
  TrendingUp,
  Users,
  Wrench,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { useT } from '../i18n';

export interface NavItem {
  /** Message key; callers resolve it with `t(title)` for the active locale. */
  title: string;
  to: string;
  icon: LucideIcon;
}

export interface NavSection {
  label: string;
  items: readonly NavItem[];
}

export const DASHBOARD_NAV_ITEM: NavItem = {
  title: 'common.nav.dashboard',
  to: '/dashboard',
  icon: LayoutDashboard,
};

/** Primary navigation, matching spec §15.1 exactly. */
export const NAV_SECTIONS: readonly NavSection[] = [
  {
    label: 'common.nav.sections.discovery',
    items: [
      { title: 'common.nav.trending', to: '/discovery/trending', icon: TrendingUp },
      { title: 'common.nav.niches', to: '/discovery/niches', icon: Compass },
      { title: 'common.nav.opportunities', to: '/discovery/opportunities', icon: PackageSearch },
    ],
  },
  {
    label: 'common.nav.sections.research',
    items: [{ title: 'research.nav.title', to: '/research', icon: FlaskConical }],
  },
  {
    label: 'common.nav.sections.market',
    items: [
      { title: 'common.nav.marketOverview', to: '/market/overview', icon: Compass },
      { title: 'common.nav.marketCustomer', to: '/market/customer', icon: Users },
      { title: 'common.nav.marketCompetition', to: '/market/competition', icon: Swords },
      { title: 'common.nav.marketTrend', to: '/market/trend', icon: LineChart },
    ],
  },
  {
    label: 'common.nav.sections.workspace',
    items: [
      { title: 'common.nav.listings', to: '/listings', icon: Boxes },
      { title: 'common.nav.profit', to: '/profit', icon: Calculator },
      { title: 'common.nav.sourcing', to: '/sourcing', icon: PackageSearch },
      { title: 'social.nav.title', to: '/social', icon: MessageSquare },
      { title: 'common.nav.reports', to: '/reports', icon: FileBarChart },
    ],
  },
  {
    label: 'common.nav.sections.settings',
    items: [
      { title: 'common.nav.platforms', to: '/settings/platforms', icon: Settings2 },
      { title: 'common.nav.dataSources', to: '/settings/data-sources', icon: Database },
      { title: 'common.nav.extension', to: '/settings/extension', icon: Plug },
      { title: 'common.nav.aiProviders', to: '/settings/ai-providers', icon: Brain },
      { title: 'common.nav.agent', to: '/settings/agent', icon: Wrench },
      { title: 'common.nav.mcpServers', to: '/settings/mcp-servers', icon: Plug },
      { title: 'common.nav.skills', to: '/settings/skills', icon: Sparkles },
      { title: 'common.nav.database', to: '/settings/database', icon: Database },
      { title: 'common.nav.about', to: '/settings/about', icon: Info },
    ],
  },
];

const ALL_NAV_ITEMS: readonly NavItem[] = [
  DASHBOARD_NAV_ITEM,
  ...NAV_SECTIONS.flatMap((section) => section.items),
];

export function findNavItem(path: string): NavItem | undefined {
  return ALL_NAV_ITEMS.find((item) => item.to === path);
}

/** Whether a nav target is the active leaf for the current hash path. */
export function isNavItemActive(item: NavItem, path: string): boolean {
  return path === item.to;
}

interface NavMenuProps {
  items: readonly NavItem[];
  path: string;
}

function NavMenu({ items, path }: NavMenuProps) {
  const t = useT();
  return (
    <SidebarMenu>
      {items.map((item) => {
        const Icon = item.icon;
        const isActive = isNavItemActive(item, path);
        const title = t(item.title);
        return (
          <SidebarMenuItem key={item.to}>
            <SidebarMenuButton
              isActive={isActive}
              tooltip={title}
              render={
                <a
                  href={`#${item.to}`}
                  aria-current={isActive ? 'page' : undefined}
                  data-active={isActive ? 'true' : undefined}
                />
              }
            >
              <Icon aria-hidden="true" />
              <span>{title}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}

interface AppSidebarProps {
  path: string;
}

export function AppSidebar({ path }: AppSidebarProps) {
  const t = useT();
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <div className="flex items-center gap-2 px-1 py-1">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground">
            PI
          </div>
          <div className="flex min-w-0 flex-col group-data-[collapsible=icon]:hidden">
            <span className="truncate text-sm font-semibold leading-tight">
              {t('common.app.title')}
            </span>
            <span className="truncate text-xs text-muted-foreground">
              {t('common.app.tagline')}
            </span>
          </div>
        </div>
      </SidebarHeader>
      <SidebarSeparator />
      <SidebarContent role="navigation" aria-label={t('common.sidebar.primary')}>
        <SidebarGroup>
          <SidebarGroupContent>
            <NavMenu items={[DASHBOARD_NAV_ITEM]} path={path} />
          </SidebarGroupContent>
        </SidebarGroup>
        {NAV_SECTIONS.map((section) => (
          <SidebarGroup key={section.label}>
            <SidebarGroupLabel>{t(section.label)}</SidebarGroupLabel>
            <SidebarGroupContent>
              <NavMenu items={section.items} path={path} />
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter>
        <p className="px-2 py-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
          {t('common.app.localFirst')}
        </p>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
