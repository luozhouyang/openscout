import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { I18nProvider, type Locale } from '../../src/i18n';
import {
  TaskDiagnostics,
  formatConfidence,
  formatDuration,
  redactFailureReason,
} from '../../src/components/task-diagnostics';

function renderWithLocale(locale: Locale, ui: ReactNode): ReturnType<typeof render> {
  return render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);
}

describe('TaskDiagnostics', () => {
  it('renders every §18.3 task field and per-step observability field', () => {
    renderWithLocale(
      'en',
      <TaskDiagnostics
        task={{
          taskId: 'task-1',
          status: 'running',
          currentStep: 'verify results',
          durationMs: 65_000,
          inputCount: 120,
          outputCount: 80,
          sources: ['etsy search', 'etsy listing'],
          failureReason: 'CONNECTOR_UNAVAILABLE',
          retryCount: 7,
          confidence: 0.82,
          steps: [
            {
              id: 'step-1',
              name: 'open search page',
              status: 'completed',
              durationMs: 1_500,
              inputCount: 1,
              outputCount: 1,
              source: 'etsy search',
              retryCount: 0,
              confidence: 1,
            },
            {
              id: 'step-2',
              name: 'extract listings',
              status: 'failed',
              durationMs: 900,
              inputCount: 12,
              outputCount: 0,
              source: 'etsy listing',
              errorCode: 'EXTRACTION_FAILED',
              retryCount: 2,
              confidence: 0.4,
            },
          ],
        }}
      />,
    );

    expect(screen.getByRole('region', { name: 'Task diagnostics' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Task steps' })).toBeInTheDocument();
    expect(screen.getByText('Status')).toBeInTheDocument();
    expect(screen.getByText('Current step')).toBeInTheDocument();
    expect(screen.getByText('verify results')).toBeInTheDocument();
    expect(screen.getByText('running')).toBeInTheDocument();
    expect(screen.getByText('1m 5s')).toBeInTheDocument();
    expect(screen.getByText('120')).toBeInTheDocument();
    expect(screen.getByText('80')).toBeInTheDocument();
    expect(screen.getByText('etsy search, etsy listing')).toBeInTheDocument();
    expect(screen.getByText('82%')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getByText('CONNECTOR_UNAVAILABLE')).toBeInTheDocument();
    expect(screen.getByText('extract listings')).toBeInTheDocument();
    expect(screen.getByText('EXTRACTION_FAILED')).toBeInTheDocument();
    expect(screen.getByText('1.5 s')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
  });

  it('renders the Chinese diagnostic labels and empty state', () => {
    renderWithLocale('zh-CN', <TaskDiagnostics task={{ taskId: 'task-2' }} />);

    expect(screen.getByRole('region', { name: '任务诊断' })).toBeInTheDocument();
    expect(screen.getByText('状态')).toBeInTheDocument();
    expect(screen.getByText('当前步骤')).toBeInTheDocument();
    expect(screen.getByText('失败原因')).toBeInTheDocument();
    expect(screen.getByText('暂无步骤记录。')).toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
  });

  it('shows honest placeholders instead of inventing missing values', () => {
    renderWithLocale('en', <TaskDiagnostics task={{ taskId: 'task-2' }} />);

    expect(screen.getByText('No step records yet.')).toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
  });

  it('redacts credential-shaped failure reasons before rendering', () => {
    renderWithLocale(
      'zh-CN',
      <TaskDiagnostics
        task={{
          taskId: 'task-3',
          failureReason: 'request failed with Bearer raw-failure-secret and sk-failure-secret-1234',
        }}
      />,
    );

    const rendered = document.body.textContent ?? '';
    expect(rendered).toContain('Bearer [REDACTED]');
    expect(rendered).not.toContain('raw-failure-secret');
    expect(rendered).not.toContain('sk-failure-secret-1234');
  });
});

describe('diagnostics formatters', () => {
  it('formats durations and confidence without guessing', () => {
    expect(formatDuration(undefined)).toBe('—');
    expect(formatDuration(250)).toBe('250 ms');
    expect(formatDuration(1_250)).toBe('1.3 s');
    expect(formatDuration(59_999)).toBe('59.9 s');
    expect(formatConfidence(undefined)).toBe('—');
    expect(formatConfidence(0.5)).toBe('50%');
    expect(formatConfidence(75)).toBe('75%');
  });

  it('redacts failure reasons defensively', () => {
    expect(redactFailureReason(undefined)).toBeUndefined();
    expect(redactFailureReason('Bearer abcdef')).toBe('Bearer [REDACTED]');
    expect(redactFailureReason('key sk-failure-secret-1234')).toBe('key [REDACTED]');
  });
});
