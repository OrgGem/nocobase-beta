/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import WorkflowPlugin, { Instruction, JOB_STATUS, type FlowNodeModel, type Processor } from '@nocobase/plugin-workflow';
import type { ElasticWorkflowNodeConfig, ThresholdOperator, TimeRangePreset } from '../../shared/types';
import type { ElasticReportService } from '../services/ElasticReportService';

export function evaluateThreshold(
  actual: number | null | undefined,
  operator: ThresholdOperator | undefined,
  threshold: number | undefined,
): boolean {
  if (actual === null || actual === undefined || !Number.isFinite(actual)) return false;
  if (!operator || threshold === undefined || !Number.isFinite(threshold)) return false;
  switch (operator) {
    case 'gt':
      return actual > threshold;
    case 'gte':
      return actual >= threshold;
    case 'lt':
      return actual < threshold;
    case 'lte':
      return actual <= threshold;
    case 'eq':
      return actual === threshold;
    case 'ne':
      return actual !== threshold;
    default:
      return false;
  }
}

export class ElasticReportQueryInstruction extends Instruction {
  constructor(
    workflow: WorkflowPlugin,
    private readonly reportService: ElasticReportService,
  ) {
    super(workflow);
  }

  async run(node: FlowNodeModel, _input: unknown, processor: Processor) {
    const rawConfig = (node.config ?? {}) as ElasticWorkflowNodeConfig;
    const parsedConfig = processor.getParsedValue(rawConfig, node.id) as ElasticWorkflowNodeConfig;
    const reportId = parsedConfig?.reportId;

    if (reportId === undefined || reportId === null || String(reportId).trim() === '') {
      return {
        status: JOB_STATUS.ERROR,
        result: {
          error: 'reportId is required in Elastic Report workflow node configuration',
        },
      };
    }

    try {
      const overrides: {
        query?: string;
        timeRange?: { preset: TimeRangePreset };
      } = {};
      if (typeof parsedConfig.queryOverride === 'string' && parsedConfig.queryOverride.trim()) {
        overrides.query = parsedConfig.queryOverride.trim();
      }
      if (typeof parsedConfig.timePreset === 'string' && parsedConfig.timePreset.trim()) {
        overrides.timeRange = { preset: parsedConfig.timePreset };
      }

      const { report, result } = await this.reportService.runSavedReport({
        reportId,
        overrides: Object.keys(overrides).length > 0 ? overrides : undefined,
        requirePublished: false,
        forMcp: true,
      });

      const targetField = parsedConfig.thresholdField ?? 'total';
      const comparedValue =
        targetField === 'metricValue'
          ? result.metricValue ?? result.total
          : targetField === 'deltaPercent'
            ? result.deltaPercent ?? null
            : result.total;

      const breached = evaluateThreshold(
        comparedValue,
        parsedConfig.thresholdOperator,
        typeof parsedConfig.thresholdValue === 'number'
          ? parsedConfig.thresholdValue
          : parsedConfig.thresholdValue !== undefined
            ? Number(parsedConfig.thresholdValue)
            : undefined,
      );

      return {
        status: JOB_STATUS.RESOLVED,
        result: {
          reportId: report.id,
          title: report.title,
          visualization: report.visualization,
          total: result.total,
          totalRelation: result.totalRelation,
          metricValue: result.metricValue ?? result.total,
          previousMetricValue: result.previousMetricValue ?? null,
          deltaPercent: result.deltaPercent ?? null,
          breached,
          topBuckets: result.series.slice(0, 10),
          sampleRows: result.rows.slice(0, 10).map((r) => r.source),
          executedAt: new Date().toISOString(),
        },
      };
    } catch (error) {
      return {
        status: JOB_STATUS.ERROR,
        result: {
          error: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }
}
