import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { Providers } from './app/providers';
import { Router } from './app/router';
import { applyLocaleToDocument, readStoredLocale } from './i18n';
import './styles/globals.css';

applyLocaleToDocument(readStoredLocale());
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
