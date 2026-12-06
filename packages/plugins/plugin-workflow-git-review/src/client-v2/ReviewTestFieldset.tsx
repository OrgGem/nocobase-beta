// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { Form, Input } from 'antd';
import { useCurrentWorkflowContext, type TriggerLoaderOf } from '@nocobase/plugin-workflow/client-v2';
import { REVIEW_TEST_DIFF_LIMIT, REVIEW_TEST_EVIDENCE_LIMIT } from '../common/review-test-limits';
import { useT } from './locale';

const sample = [
  'diff --git a/example.txt b/example.txt',
  '--- a/example.txt',
  '+++ b/example.txt',
  '@@ -1 +1 @@',
  '-before',
  '+after',
].join('\n');

export function installReviewTestFieldset(trigger?: { TriggerFieldsetLoader?: TriggerLoaderOf }) {
  const original = trigger?.TriggerFieldsetLoader;
  if (!trigger || !original) return;
  trigger.TriggerFieldsetLoader = async () => {
    const { default: CollectionFieldset } = await original();
    function ReviewTestFieldset() {
      const workflow = useCurrentWorkflowContext();
      const t = useT();
      if (workflow.config?.collection !== 'gitReviewRequests') return <CollectionFieldset />;
      return (
        <>
          <Form.Item
            name="reviewTestDiff"
            label={t('Test diff')}
            extra={t('Review test description')}
            initialValue={sample}
            rules={[
              { required: true, whitespace: true, max: REVIEW_TEST_DIFF_LIMIT, message: t('Invalid review test diff') },
            ]}
          >
            <Input.TextArea rows={7} maxLength={REVIEW_TEST_DIFF_LIMIT} />
          </Form.Item>
          {workflow.options?.gitReview?.mrEvidence && (
            <Form.Item name="reviewTestEvidence" label={t('Supporting evidence (optional)')}>
              <Input.TextArea rows={4} maxLength={REVIEW_TEST_EVIDENCE_LIMIT} />
            </Form.Item>
          )}
        </>
      );
    }
    return { default: ReviewTestFieldset };
  };
}
