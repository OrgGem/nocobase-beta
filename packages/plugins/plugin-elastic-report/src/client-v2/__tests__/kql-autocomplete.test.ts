/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { describe, expect, it } from 'vitest';
import { buildFieldCapabilityMap, compileKqlToQueryDsl } from '../../server/services/ReportQueryCompiler';
import type { EsFieldCapability } from '../../shared/types';
import {
  type KqlSuggestionItem,
  analyzeKqlCursorContext,
  buildKqlSuggestions,
  formatKqlValueLiteral,
} from '../utils/kqlAutocomplete';

const SAMPLE_FIELDS: EsFieldCapability[] = [
  { name: '@timestamp', type: 'date', searchable: true, aggregatable: true },
  { name: 'service', type: 'keyword', searchable: true, aggregatable: true },
  { name: 'service.keyword', type: 'keyword', searchable: true, aggregatable: true, isSubfield: true },
  { name: 'status', type: 'integer', searchable: true, aggregatable: true },
  { name: 'latency_ms', type: 'double', searchable: true, aggregatable: true },
  { name: 'published', type: 'boolean', searchable: true, aggregatable: true },
  { name: 'message', type: 'text', searchable: true, aggregatable: false },
];

const identityT = (k: string) => k;

function mustFind(items: KqlSuggestionItem[], token: string): KqlSuggestionItem {
  const found = items.find((i) => i.displayToken === token);
  if (!found) {
    throw new Error(`Expected suggestion "${token}" in [${items.map((i) => i.displayToken).join(', ')}]`);
  }
  return found;
}

describe('kqlAutocomplete', () => {
  it('guides a beginner step-by-step from empty input through numeric, connector, keyword, and group clauses', () => {
    const fieldMap = buildFieldCapabilityMap(SAMPLE_FIELDS);

    // 1. Empty input -> primary fields (hiding .keyword subfield)
    const step1 = buildKqlSuggestions({ input: '', fields: SAMPLE_FIELDS, t: identityT });
    expect(step1.context.stage).toBe('field');
    expect(step1.items.some((i) => i.displayToken === 'service')).toBe(true);
    expect(step1.items.some((i) => i.displayToken === 'service.keyword')).toBe(false);

    // Pick numeric field `status` -> inserts `status ` and enters `operator` stage
    const pickStatus = mustFind(step1.items, 'status');
    expect(pickStatus.nextQuery).toBe('status ');

    // 2. Operator stage for `status `
    const step2 = buildKqlSuggestions({ input: pickStatus.nextQuery, fields: SAMPLE_FIELDS, t: identityT });
    expect(step2.context.stage).toBe('operator');
    const pickGte = mustFind(step2.items, 'status >=');
    expect(pickGte.nextQuery).toBe('status >= ');

    // 3. Value stage for `status >= ` with real top values
    const step3 = buildKqlSuggestions({
      input: pickGte.nextQuery,
      fields: SAMPLE_FIELDS,
      topValueBuckets: [
        { value: '500', count: 42 },
        { value: '404', count: 15 },
      ],
      t: identityT,
    });
    expect(step3.context.stage).toBe('value');
    const pick500 = mustFind(step3.items, '500');
    expect(pick500.nextQuery).toBe('status >= 500 ');

    // 4. Connector stage after completed clause `status >= 500 `
    const step4 = buildKqlSuggestions({ input: pick500.nextQuery, fields: SAMPLE_FIELDS, t: identityT });
    expect(step4.context.stage).toBe('connector');
    const pickAnd = mustFind(step4.items, 'AND');
    expect(pickAnd.nextQuery).toBe('status >= 500 AND ');

    // 5. Pick keyword field `service` -> jumps straight to `service: `
    const step5 = buildKqlSuggestions({ input: pickAnd.nextQuery, fields: SAMPLE_FIELDS, t: identityT });
    const pickService = mustFind(step5.items, 'service');
    expect(pickService.nextQuery).toBe('status >= 500 AND service: ');

    // 6. Pick multi-value group `(` -> `status >= 500 AND service: (`
    const step6 = buildKqlSuggestions({
      input: pickService.nextQuery,
      fields: SAMPLE_FIELDS,
      topValueBuckets: [
        { value: 'api gateway', count: 30 },
        { value: 'auth:v2', count: 12 },
      ],
      t: identityT,
    });
    const pickGroup = mustFind(step6.items, '(');
    expect(pickGroup.nextQuery).toBe('status >= 500 AND service: (');

    // 7. Inside group, pick value containing space -> quoted safely
    const step7 = buildKqlSuggestions({
      input: pickGroup.nextQuery,
      fields: SAMPLE_FIELDS,
      topValueBuckets: [
        { value: 'api gateway', count: 30 },
        { value: 'auth:v2', count: 12 },
      ],
      t: identityT,
    });
    expect(step7.context.insideFieldGroup).toBe(true);
    const pickFirstGroupVal = mustFind(step7.items, '"api gateway"');
    expect(pickFirstGroupVal.nextQuery).toBe('status >= 500 AND service: ("api gateway" ');

    // 8. Group connector -> `OR ` -> second value with colon -> close `)`
    const step8 = buildKqlSuggestions({ input: pickFirstGroupVal.nextQuery, fields: SAMPLE_FIELDS, t: identityT });
    expect(step8.context.stage).toBe('group_connector');
    const pickGroupOr = mustFind(step8.items, 'OR');
    const step9 = buildKqlSuggestions({
      input: pickGroupOr.nextQuery,
      fields: SAMPLE_FIELDS,
      topValueBuckets: [{ value: 'auth:v2', count: 12 }],
      t: identityT,
    });
    const pickSecondGroupVal = mustFind(step9.items, '"auth:v2"');
    const step10 = buildKqlSuggestions({ input: pickSecondGroupVal.nextQuery, fields: SAMPLE_FIELDS, t: identityT });
    const pickCloseGroup = mustFind(step10.items, ')');
    expect(pickCloseGroup.nextQuery).toBe('status >= 500 AND service: ("api gateway" OR "auth:v2") ');

    // Resulting KQL must compile cleanly through ReportQueryCompiler without syntax errors
    const compiled = compileKqlToQueryDsl(pickCloseGroup.nextQuery, fieldMap);
    expect(compiled).toEqual({
      bool: {
        must: [
          { range: { status: { gte: 500 } } },
          {
            bool: {
              should: [{ term: { service: 'api gateway' } }, { term: { service: 'auth:v2' } }],
              minimum_should_match: 1,
            },
          },
        ],
      },
    });
  });

  it('auto-inserts AND when user starts typing a new field after a completed clause without a boolean connector', () => {
    const res = buildKqlSuggestions({
      input: 'status >= 500 ser',
      fields: SAMPLE_FIELDS,
      t: identityT,
    });
    expect(res.context.stage).toBe('connector');
    expect(res.context.needsLeadingAnd).toBe(true);
    const autoAndService = mustFind(res.items, 'AND service');
    expect(autoAndService.nextQuery).toBe('status >= 500 AND service: ');
  });

  it('consumes adjacent closing quote when editing inside an existing quoted value and formats literals safely', () => {
    const input = 'service: "gat" AND status >= 400';
    // Cursor right after `gat` (index 13, before closing `"`)
    const ctx = analyzeKqlCursorContext(input, 13, SAMPLE_FIELDS);
    expect(ctx.stage).toBe('value');
    expect(ctx.field).toBe('service');
    expect(ctx.partial).toBe('gat');

    const res = buildKqlSuggestions({
      input,
      cursorPos: 13,
      fields: SAMPLE_FIELDS,
      topValueBuckets: [{ value: 'gateway', count: 10 }],
      t: identityT,
    });
    const pickGateway = mustFind(res.items, '"gateway"');
    expect(pickGateway.nextQuery).toBe('service: "gateway" AND status >= 400');

    expect(formatKqlValueLiteral('true', SAMPLE_FIELDS[5])).toBe('true');
    expect(formatKqlValueLiteral('250.5', SAMPLE_FIELDS[4])).toBe('250.5');
    expect(formatKqlValueLiteral('say "hi"', SAMPLE_FIELDS[1])).toBe('"say \\"hi\\""');
  });
});
