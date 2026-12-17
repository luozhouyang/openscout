import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { McpServerSettings } from '../../features/settings/mcp-server-settings';
import { useT } from '../../i18n';

export function McpServersSettingsPage() {
  const t = useT();
  return (
    <PageShell>
      <PageHeader title={t('settings.mcp.title')} description={t('settings.mcp.description')} />
      <McpServerSettings />
    </PageShell>
  );
}
