import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { Providers } from './app/providers';
import { Router } from './app/router';
import { applyLocaleToDocument, readStoredLocale } from './i18n';
import { apiClient } from './lib/api-client';
import './styles/globals.css';

applyLocaleToDocument(readStoredLocale());
if (typeof window !== 'undefined' && window.openscout === undefined) {
  window.openscout = apiClient;
}

const container = document.getElementById('root');
if (!container) {
  throw new Error('Renderer root element is missing');
}

createRoot(container).render(
  <StrictMode>
    <Providers>
      <Router />
    </Providers>
  </StrictMode>,
);
