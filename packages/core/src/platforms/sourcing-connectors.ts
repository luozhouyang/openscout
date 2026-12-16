import type {
  ConnectorResult,
  SourcingConnector,
  Supplier,
  SupplierQuote,
  SupplierSearchInput,
  SupplierQuoteInput,
  SourcingConnectorCapabilities,
} from './connector-types.ts';
import { emptySource } from './connector-types.ts';

class UnavailableSourcingConnector implements SourcingConnector {
  readonly id: string;
  readonly source: string;
  readonly capabilities: SourcingConnectorCapabilities = {
    searchSuppliers: true,
    getSupplierQuote: true,
  };
  private readonly now: () => Date;
  constructor(id: string, now: () => Date = () => new Date()) {
    this.id = id;
    this.source = id;
    this.now = now;
  }
  async searchSuppliers(_input: SupplierSearchInput): Promise<ConnectorResult<Supplier[]>> {
    return this.unavailable();
  }
  async getSupplierQuote(_input: SupplierQuoteInput): Promise<ConnectorResult<SupplierQuote[]>> {
    return this.unavailable();
  }
  private unavailable<T>(): ConnectorResult<T> {
    return {
      status: 'unavailable',
      source: emptySource(this.id, 'sourcing', this.now().toISOString()),
      error: {
        code: 'CONNECTOR_UNAVAILABLE',
        message: 'No authorised sourcing endpoint is configured.',
        retryable: false,
      },
    };
  }
}

export function createSourcingConnectors(now: () => Date = () => new Date()): SourcingConnector[] {
  return [
    new UnavailableSourcingConnector('alibaba', now),
    new UnavailableSourcingConnector('1688', now),
  ];
}
