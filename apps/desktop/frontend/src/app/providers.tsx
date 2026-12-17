import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { ReactNode } from 'react';

import { I18nProvider } from '../i18n';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

interface ProvidersProps {
  children: ReactNode;
}

export function Providers({ children }: ProvidersProps) {
  useEffect(() => {
    const onReconnected = (): void => {
      void queryClient.invalidateQueries();
    };
    window.addEventListener('openscout:reconnected', onReconnected);
    return () => {
      window.removeEventListener('openscout:reconnected', onReconnected);
    };
  }, []);

  return (
    <I18nProvider>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </I18nProvider>
  );
}
