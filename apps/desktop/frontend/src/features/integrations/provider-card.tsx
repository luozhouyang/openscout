import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import type { IntegrationProvider } from '@openscout/contracts';

import { useT } from '../../i18n';

interface ProviderCardProps {
  provider: IntegrationProvider;
  connectedCount: number;
  onManage: () => void;
}

export function ProviderCard({ provider, connectedCount, onManage }: ProviderCardProps) {
  const t = useT();
  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{provider.name}</CardTitle>
          <Badge variant="outline">{provider.vendor}</Badge>
          <Badge variant="secondary">{t(`integrations.pricing.${provider.pricing.model}`)}</Badge>
        </div>
        <CardDescription>{provider.description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">{provider.pricing.label}</p>
        <div className="flex flex-wrap gap-1.5">
          {provider.categories.map((category) => (
            <Badge key={category} variant="outline">
              {t(`integrations.category.${category}`)}
            </Badge>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {provider.capabilities.map((capability) => (
            <Badge key={capability.id} variant="secondary">
              {capability.name}
            </Badge>
          ))}
        </div>
      </CardContent>
      <CardFooter className="justify-between gap-3">
        <span className="text-xs text-muted-foreground">
          {connectedCount > 0
            ? t('integrations.provider.connectedCount', { count: connectedCount })
            : ''}
        </span>
        <Button
          type="button"
          size="sm"
          variant={connectedCount > 0 ? 'outline' : 'default'}
          onClick={onManage}
        >
          {connectedCount > 0
            ? t('integrations.provider.manage')
            : t('integrations.provider.connect')}
        </Button>
      </CardFooter>
    </Card>
  );
}
