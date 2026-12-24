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
} from '@openscout/ui/components/sidebar';
import {
  Activity,
  Boxes,
  Compass,
  Database,
  Eye,
  Gauge,
  GitCompareArrows,
  LayoutDashboard,
  Megaphone,
  Package,
  PackageSearch,
  Plug,
  Settings2,
  ShoppingCart,
  Store,
  Tags,
  Truck,
  Users,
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

export type NavGroupId = 'ops' | 'selection';

export interface NavGroup {
  id: NavGroupId;
  /** Message key for the visible group heading. */
  title: string;
  items: readonly NavItem[];
}

/** Ops workspace entries; rendered above the selection workspace. */
export const OPS_NAV_ITEMS: readonly NavItem[] = [
  { title: 'ops.nav.overview', to: '/ops', icon: Gauge },
  { title: 'ops.nav.stores', to: '/ops/stores', icon: Store },
  { title: 'ops.nav.products', to: '/ops/products', icon: Package },
  { title: 'ops.nav.orders', to: '/ops/orders', icon: ShoppingCart },
  { title: 'ops.nav.suppliers', to: '/ops/suppliers', icon: Users },
  { title: 'ops.nav.logistics', to: '/ops/logistics', icon: Truck },
  { title: 'ops.nav.ads', to: '/ops/ads', icon: Megaphone },
];

/** Selection workspace entries; settings lives in the footer. */
export const SELECTION_NAV_ITEMS: readonly NavItem[] = [
  { title: 'common.nav.dashboard', to: '/dashboard', icon: LayoutDashboard },
  {
    title: 'common.nav.discovery',
    to: '/discovery/opportunities',
    icon: Compass,
    activePrefix: '/discovery',
  },
  { title: 'common.nav.products', to: '/products', icon: Boxes, activePrefix: '/products' },
  { title: 'comparison.nav.title', to: '/compare', icon: GitCompareArrows },
  { title: 'keywords.nav.title', to: '/keywords', icon: Tags, activePrefix: '/keywords' },
  { title: 'common.nav.tracking', to: '/tracking', icon: Activity },
  { title: 'watch.nav.title', to: '/watch', icon: Eye },
  { title: 'common.nav.suppliers', to: '/suppliers', icon: PackageSearch },
  { title: 'common.nav.collection', to: '/collection', icon: Database },
];

/** Backwards-compatible alias for the selection workspace entries. */
export const NAV_ITEMS: readonly NavItem[] = SELECTION_NAV_ITEMS;

export const NAV_GROUPS: readonly NavGroup[] = [
  { id: 'ops', title: 'ops.nav.group', items: OPS_NAV_ITEMS },
  { id: 'selection', title: 'ops.nav.selectionGroup', items: SELECTION_NAV_ITEMS },
];

export const INTEGRATIONS_NAV_ITEM: NavItem = {
  title: 'integrations.nav.title',
  to: '/integrations',
  icon: Plug,
};

export const SETTINGS_NAV_ITEM: NavItem = {
  title: 'common.nav.settings',
  to: '/settings/platforms',
  icon: Settings2,
  activePrefix: '/settings',
};

const ROOT_ONLY_PATHS = new Set(['/dashboard', '/ops']);

export function findNavItem(path: string): NavItem | undefined {
  const items = [
    ...NAV_GROUPS.flatMap((group) => group.items),
    INTEGRATIONS_NAV_ITEM,
    SETTINGS_NAV_ITEM,
  ];
  return items.find((item) => {
    if (ROOT_ONLY_PATHS.has(item.to)) {
      return path === item.to;
    }
    const prefix = item.activePrefix ?? item.to;
    return path === prefix || path.startsWith(`${prefix}/`);
  });
}

export function isNavItemActive(item: NavItem, path: string): boolean {
  const prefix = item.activePrefix ?? item.to;
  if (ROOT_ONLY_PATHS.has(item.to)) {
    return path === item.to;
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
        <div className="flex items-center gap-2 px-1 py-2">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-xs font-bold tracking-wide text-primary-foreground shadow-sm">
            OS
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
        {NAV_GROUPS.map((group, index) => (
          <SidebarGroup key={group.id} data-nav-group={group.id}>
            {index > 0 ? <SidebarSeparator className="mb-1" /> : null}
            <SidebarGroupLabel>{t(group.title)}</SidebarGroupLabel>
            <SidebarGroupContent>
              <NavMenu items={group.items} path={path} />
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarSeparator />
      <SidebarFooter>
        <SidebarGroup>
          <SidebarGroupLabel>{t('common.sidebar.system')}</SidebarGroupLabel>
          <SidebarGroupContent>
            <NavMenu items={[INTEGRATIONS_NAV_ITEM, SETTINGS_NAV_ITEM]} path={path} />
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
