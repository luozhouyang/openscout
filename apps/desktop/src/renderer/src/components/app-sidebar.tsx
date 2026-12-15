import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
} from '@product-scout/ui/components/sidebar';
import {
  Activity,
  Boxes,
  Compass,
  Database,
  FileBarChart,
  FlaskConical,
  LayoutDashboard,
  PackageSearch,
  Settings2,
  Tags,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import { useT } from '../i18n';

export interface NavItem {
  /** Message key; callers resolve it with `t(title)` for the active locale. */
  title: string;
  to: string;
  icon: LucideIcon;
  /** Optional prefix for active/find matching; defaults to `to`. */
  activePrefix?: string;
}

/** Seven primary entries; settings lives in the footer. */
export const NAV_ITEMS: readonly NavItem[] = [
  { title: 'common.nav.dashboard', to: '/dashboard', icon: LayoutDashboard },
  {
    title: 'common.nav.discovery',
    to: '/discovery/opportunities',
    icon: Compass,
    activePrefix: '/discovery',
  },
  { title: 'common.nav.products', to: '/products', icon: Boxes, activePrefix: '/products' },
  { title: 'keywords.nav.title', to: '/keywords', icon: Tags, activePrefix: '/keywords' },
  { title: 'common.nav.tracking', to: '/tracking', icon: Activity },
  { title: 'common.nav.suppliers', to: '/suppliers', icon: PackageSearch },
  { title: 'common.nav.reports', to: '/reports', icon: FileBarChart },
  { title: 'common.nav.research', to: '/research', icon: FlaskConical },
  { title: 'common.nav.collection', to: '/collection', icon: Database },
];

export const SETTINGS_NAV_ITEM: NavItem = {
  title: 'common.nav.settings',
  to: '/settings/platforms',
  icon: Settings2,
  activePrefix: '/settings',
};

export function findNavItem(path: string): NavItem | undefined {
  return [...NAV_ITEMS, SETTINGS_NAV_ITEM].find((item) => {
    const prefix = item.activePrefix ?? item.to;
    return path === prefix || path.startsWith(`${prefix}/`);
  });
}

export function isNavItemActive(item: NavItem, path: string): boolean {
  const prefix = item.activePrefix ?? item.to;
  if (item.to === '/dashboard') {
    return path === '/dashboard';
  }
  return path === prefix || path.startsWith(`${prefix}/`);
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
            <NavMenu items={NAV_ITEMS} path={path} />
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <p className="px-2 py-1 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
          {t('common.app.localFirst')}
        </p>
        <NavMenu items={[SETTINGS_NAV_ITEM]} path={path} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
