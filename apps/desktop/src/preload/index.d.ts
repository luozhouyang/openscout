import type { OpenScoutApi } from './api';

declare global {
  interface Window {
    openscout: OpenScoutApi;
  }
}

export {};
