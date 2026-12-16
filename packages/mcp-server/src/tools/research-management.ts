import type { ResearchReport, ResearchTask, ResearchTaskStep } from '@openscout/contracts';
import { z } from 'zod';

import type { McpServices } from '../services.ts';
import { defineTool, type McpToolDefinition } from '../tool-registry.ts';
import { notFound, resultSchema, uniqueStrings } from './helpers.ts';

const taskSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  status: z.string(),
  platforms: z.array(z.string()),
  progress: z.number(),
  createdAt: z.string(),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
  input: z.unknown(),
});

const stepSchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  name: z.string(),
  status: z.string(),
  retryCount: z.number(),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
  error: z.string().optional(),
  input: z.unknown().optional(),
  output: z.unknown().optional(),
});

const reportSchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  opportunityIds: z.array(z.string().min(1)),
  format: z.string(),
  filePath: z.string(),
  generatedAt: z.string(),
  evidenceIds: z.array(z.string().min(1)),
});

const opportunitySummarySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  status: z.string(),
  targetMarkets: z.array(z.string()),
  platforms: z.array(z.string()),
  createdAt: z.string(),
  description: z.string().optional(),
  score: z.number().optional(),
  confidence: z.number().optional(),
  evidenceIds: z.array(z.string().min(1)),
});

function toTask(task: ResearchTask) {
  return {
    id: task.id,
    name: task.name,
    status: task.status,
    platforms: task.platforms,
    progress: task.progress,
    createdAt: task.createdAt,
    input: task.input,
    ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt }),
    ...(task.completedAt === undefined ? {} : { completedAt: task.completedAt }),
  };
}

function toStep(step: ResearchTaskStep) {
  return {
    id: step.id,
    taskId: step.taskId,
    name: step.name,
    status: step.status,
    retryCount: step.retryCount,
    ...(step.startedAt === undefined ? {} : { startedAt: step.startedAt }),
    ...(step.completedAt === undefined ? {} : { completedAt: step.completedAt }),
    ...(step.error === undefined ? {} : { error: step.error }),
    ...(step.input === undefined ? {} : { input: step.input }),
    ...(step.output === undefined ? {} : { output: step.output }),
  };
}

function toReport(report: ResearchReport) {
  return {
    id: report.id,
    taskId: report.taskId,
    opportunityIds: report.opportunityIds,
    format: report.format,
    filePath: report.filePath,
    generatedAt: report.generatedAt,
    evidenceIds: report.evidenceIds,
  };
}

export function researchManagementTools(services: McpServices): McpToolDefinition[] {
  return [
    defineTool({
      name: 'create_research_task',
      description:
        'Create a persisted research task. This mutates application state and must be explicitly confirmed.',
      mutates: true,
      input: z.object({
        goal: z.string().min(1),
        platforms: z.array(z.string().min(1)).min(1),
        targetProfitMargin: z.number().min(0).max(1).optional(),
        competitionPreference: z.enum(['low', 'medium', 'high', 'any']).optional(),
        timeRange: z
          .object({ from: z.string().min(1).optional(), to: z.string().min(1).optional() })
          .optional(),
      }),
      output: resultSchema({ task: taskSchema }),
      handler: async (input) => {
        const task = await services.research.create({
          goal: input.goal,
          platforms: input.platforms,
          ...(input.targetProfitMargin === undefined
            ? {}
            : { targetProfitMargin: input.targetProfitMargin }),
          ...(input.competitionPreference === undefined
            ? {}
            : { competitionPreference: input.competitionPreference }),
          ...(input.timeRange === undefined ? {} : { timeRange: input.timeRange }),
        });
        return {
          status: 'ok' as const,
          warnings: [],
          evidenceIds: [],
          task: toTask(task),
        };
      },
    }),

    defineTool({
      name: 'get_research_task',
      description: 'Load one research task and its persisted steps.',
      mutates: false,
      input: z.object({ taskId: z.string().min(1) }),
      output: resultSchema({
        task: taskSchema,
        steps: z.array(stepSchema),
      }),
      handler: (input) => {
        const task = services.research.get(input.taskId);
        if (task === undefined) {
          return notFound(`research task not found: ${input.taskId}`);
        }
        return {
          status: 'ok' as const,
          warnings: [],
          evidenceIds: [],
          task: toTask(task),
          steps: services.research.steps(task.id).map(toStep),
        };
      },
    }),

    defineTool({
      name: 'get_research_results',
      description:
        'Load a research task with its steps, generated reports, linked opportunities and every evidence id those rows reference.',
      mutates: false,
      input: z.object({ taskId: z.string().min(1) }),
      output: resultSchema({
        task: taskSchema,
        steps: z.array(stepSchema),
        reports: z.array(reportSchema),
        opportunities: z.array(opportunitySummarySchema),
      }),
      handler: (input) => {
        const task = services.research.get(input.taskId);
        if (task === undefined) {
          return notFound(`research task not found: ${input.taskId}`);
        }
        const reports = services.reports.listReports(task.id);
        const opportunityIds = uniqueStrings(reports.flatMap((report) => report.opportunityIds));
        const opportunities = opportunityIds
          .map((id) => services.opportunities.findById(id))
          .filter((opportunity) => opportunity !== undefined);
        const opportunityEvidence = opportunities.flatMap((opportunity) => [
          ...services.opportunities
            .listScores(opportunity.id)
            .flatMap((score) => score.evidenceIds),
          ...services.opportunities.listEvidence(opportunity.id).map((entry) => entry.evidenceId),
        ]);
        const warnings =
          task.status === 'completed'
            ? []
            : [`research task status is "${task.status}", results may be incomplete`];
        return {
          status: 'ok' as const,
          warnings,
          evidenceIds: uniqueStrings([
            ...reports.flatMap((report) => report.evidenceIds),
            ...opportunityEvidence,
          ]),
          task: toTask(task),
          steps: services.research.steps(task.id).map(toStep),
          reports: reports.map(toReport),
          opportunities: opportunities.map((opportunity) => ({
            id: opportunity.id,
            name: opportunity.name,
            status: opportunity.status,
            targetMarkets: opportunity.targetMarkets,
            platforms: opportunity.platforms,
            createdAt: opportunity.createdAt,
            evidenceIds: uniqueStrings([
              ...services.opportunities
                .listScores(opportunity.id)
                .flatMap((score) => score.evidenceIds),
              ...services.opportunities
                .listEvidence(opportunity.id)
                .map((entry) => entry.evidenceId),
            ]),
            ...(opportunity.description === undefined
              ? {}
              : { description: opportunity.description }),
            ...(opportunity.score === undefined ? {} : { score: opportunity.score }),
            ...(opportunity.confidence === undefined ? {} : { confidence: opportunity.confidence }),
          })),
        };
      },
    }),

    defineTool({
      name: 'generate_research_report',
      description:
        'Render a report document from persisted task, opportunity and evidence rows. Markdown is assembled by the report engine; no section prose is invented.',
      mutates: false,
      input: z.object({
        taskId: z.string().min(1),
        format: z.enum(['markdown', 'json']).optional(),
      }),
      output: resultSchema({
        taskId: z.string().min(1),
        format: z.enum(['markdown', 'json']),
        title: z.string(),
        content: z.string(),
      }),
      handler: (input) => {
        const task = services.research.get(input.taskId);
        if (task === undefined) {
          return notFound(`research task not found: ${input.taskId}`);
        }
        const format = input.format ?? 'markdown';
        const reports = services.reports.listReports(task.id);
        const opportunityIds = uniqueStrings(reports.flatMap((report) => report.opportunityIds));
        const opportunities = opportunityIds
          .map((id) => services.opportunities.findById(id))
          .filter((opportunity) => opportunity !== undefined);
        const evidenceIds = uniqueStrings([
          ...reports.flatMap((report) => report.evidenceIds),
          ...opportunities.flatMap((opportunity) =>
            services.opportunities.listScores(opportunity.id).flatMap((score) => score.evidenceIds),
          ),
        ]);
        const evidence = services.evidence.findByIds(evidenceIds);
        const generatedAt = (services.now ?? (() => new Date()))().toISOString();
        const opportunityLines = opportunities.map((opportunity) => {
          const score = opportunity.score === undefined ? '' : `，评分 ${opportunity.score}`;
          const description =
            opportunity.description === undefined ? '' : `：${opportunity.description}`;
          return `${opportunity.name}${score}${description}`;
        });
        const risks = [
          '本报告仅汇总本地数据库中已持久化的任务、机会与证据。',
          ...(task.status === 'completed' ? [] : [`任务状态为 ${task.status}，结果可能不完整。`]),
          ...(reports.length === 0 ? ['该任务尚未生成持久化报告记录。'] : []),
        ];
        const document = {
          title: task.name,
          generatedAt,
          executiveSummary:
            `研究任务 ${task.id}，状态 ${task.status}，进度 ${Math.round(task.progress * 100)}%。` +
            `关联机会 ${opportunities.length} 个，证据 ${evidence.length} 条。`,
          ...(opportunityLines.length === 0 ? {} : { opportunity: opportunityLines.join('\n') }),
          sources: evidence.map((entry) => ({
            title: entry.fieldPath ?? entry.sourceId ?? entry.id,
            ...(entry.sourceUrl === undefined ? {} : { url: entry.sourceUrl }),
            ...(entry.observedAt === undefined ? {} : { note: entry.observedAt }),
          })),
          risks,
          evidence: evidence.map((entry) => ({
            id: entry.id,
            title: entry.fieldPath ?? entry.sourceId ?? entry.id,
            sourceType: entry.sourceType,
            ...(entry.sourceUrl === undefined ? {} : { sourceUrl: entry.sourceUrl }),
            ...(entry.observedAt === undefined ? {} : { observedAt: entry.observedAt }),
            ...(entry.confidence === undefined ? {} : { confidence: entry.confidence }),
            ...(entry.methodology === undefined ? {} : { summary: entry.methodology }),
          })),
          opportunities: opportunities.map((opportunity) => ({
            id: opportunity.id,
            name: opportunity.name,
            ...(opportunity.targetMarkets[0] === undefined
              ? {}
              : { market: opportunity.targetMarkets[0] }),
            ...(opportunity.score === undefined ? {} : { score: opportunity.score }),
            ...(opportunity.confidence === undefined ? {} : { confidence: opportunity.confidence }),
            ...(opportunity.description === undefined
              ? {}
              : { description: opportunity.description }),
          })),
        };
        const content =
          format === 'markdown'
            ? services.reportEngine.generateMarkdownReport(document)
            : JSON.stringify(
                {
                  task: toTask(task),
                  steps: services.research.steps(task.id).map(toStep),
                  reports: reports.map(toReport),
                  opportunities: document.opportunities,
                  evidence,
                },
                null,
                2,
              );
        return {
          status: 'ok' as const,
          warnings:
            evidence.length < evidenceIds.length
              ? [
                  `${evidenceIds.length - evidence.length} evidence id(s) referenced by the task were not found`,
                ]
              : [],
          evidenceIds,
          taskId: task.id,
          format,
          title: task.name,
          content,
        };
      },
    }),
  ];
}
