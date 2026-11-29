// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { APIClient } from '@nocobase/sdk';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PluginWorkflowGitReviewClientV2 from '../../client-v2';
import { reviewApprovalTaskType as v2ApprovalTaskType } from '../../client-v2/Approvals';
import { allowedWorkflowGitReviewMethods } from '../../common/review-request-collection';
import { reviewApprovalTaskType as v1ApprovalTaskType } from '../Approvals';

type RecordedRequest = {
  method: string;
  url: string;
  params: unknown;
  data: unknown;
};

function createServerPolicyApiClient(recorded: RecordedRequest[]) {
  const client = new APIClient({ storageType: 'memory' });
  client.axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const method = String(config.method ?? 'get').toUpperCase();
    const url = String(config.url ?? '');
    const parsedData =
      typeof config.data === 'string' && config.data ? (JSON.parse(config.data) as unknown) : config.data;
    recorded.push({ method, url, params: config.params, data: parsedData });

    if (url.startsWith('workflowGitReview:')) {
      const actionName = url.slice('workflowGitReview:'.length).split('?')[0];
      const allowed = allowedWorkflowGitReviewMethods(actionName);
      if (!allowed.includes(method)) {
        const response = {
          data: { errors: [{ message: 'Method not allowed' }] },
          status: 405,
          statusText: 'Method Not Allowed',
          headers: { allow: allowed.join(', ') },
          config,
        };
        throw new AxiosError('Request failed with status code 405', 'ERR_BAD_REQUEST', config, null, response);
      }
    }

    if (url === 'workflowGitReview:approvals') {
      return {
        data: {
          data: [{ id: 42, title: 'Approve exact review', executionId: 900, reviewId: 7 }],
          meta: { count: 1, page: 1, pageSize: 20, totalPage: 1 },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    if (url === 'workflowGitReview:approval') {
      return {
        data: {
          data: {
            id: 42,
            title: 'Approve exact review',
            executionId: 900,
            reviewId: 7,
            fingerprint: 'a'.repeat(64),
            markdown: '## Verdict\nNo findings',
          },
        },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }

    if (url === 'workflowManualTasks:submit') {
      return {
        data: { data: { id: 42, status: 1 } },
        status: 202,
        statusText: 'Accepted',
        headers: {},
        config,
      };
    }

    return { data: { data: {} }, status: 200, statusText: 'OK', headers: {}, config };
  };
  return client;
}

const mocks = vi.hoisted(() => {
  const i18n = { t: (key: string) => key };
  return {
    apiClient: null as APIClient | null,
    i18n,
    record: { id: 42, title: 'Approve exact review' } as Record<string, unknown>,
    refresh: vi.fn<[], Promise<void>>(async () => undefined),
    openRecord: vi.fn<[Record<string, unknown> | null], void>(),
    success: vi.fn(),
    error: vi.fn(),
    ExtendCollectionsProvider: () => null,
  };
});

vi.mock('@nocobase/client', () => ({
  useAPIClient: () => mocks.apiClient,
  useApp: () => ({ i18n: mocks.i18n }),
  useCollectionRecordData: () => mocks.record,
  useActionContext: () => ({ visible: true, setVisible: vi.fn(), openMode: 'modal' }),
  useListBlockContext: () => ({ service: { refresh: vi.fn(), loading: false } }),
}));

vi.mock('@nocobase/plugin-workflow/client', () => ({
  usePopupRecordContext: () => ({ record: mocks.record, setRecord: vi.fn() }),
  useTasksCountsContext: () => ({ reload: vi.fn() }),
}));

vi.mock('@nocobase/client-v2', () => ({
  Plugin: class Plugin {},
  ExtendCollectionsProvider: mocks.ExtendCollectionsProvider,
  useApp: () => ({
    apiClient: mocks.apiClient,
    i18n: mocks.i18n,
  }),
}));

vi.mock('@nocobase/plugin-workflow/client-v2', () => ({
  Instruction: class Instruction {},
  WorkflowTypedVariableInput: () => null,
  useWorkflowTaskRecord: () => ({
    record: mocks.record,
    refresh: mocks.refresh,
    openRecord: mocks.openRecord,
  }),
}));

vi.mock('antd', async () => {
  const actual = await vi.importActual<typeof import('antd')>('antd');
  return {
    ...actual,
    Popconfirm: (props: { children: React.ReactElement; onConfirm?: () => void }) => {
      const child = props.children as React.ReactElement<{ onClick?: React.MouseEventHandler<HTMLElement> }>;
      return React.cloneElement(child, {
        onClick: (event: React.MouseEvent<HTMLElement>) => {
          child.props.onClick?.(event);
          props.onConfirm?.();
        },
      });
    },
    message: { success: mocks.success, error: mocks.error },
  };
});

describe('Git review approval Task Center integration (client v1 & v2)', () => {
  let recorded: RecordedRequest[];

  beforeEach(() => {
    vi.clearAllMocks();
    recorded = [];
    mocks.apiClient = createServerPolicyApiClient(recorded);
    mocks.record = { id: 42, title: 'Approve exact review' };
  });

  afterEach(cleanup);

  it('loads the task list via APIClient.resource(collection)[action] without 405 Method Not Allowed', async () => {
    if (!mocks.apiClient) throw new Error('Expected test APIClient');

    // Both v1 List.Decorator and v2 WorkflowTasksPage invoke api.resource(collection)[action](params).
    const v2Action = v2ApprovalTaskType.action ?? 'list';
    const v1Action = v1ApprovalTaskType.action ?? 'list';
    const v2List = mocks.apiClient.resource(v2ApprovalTaskType.collection)[v2Action];
    const v1List = mocks.apiClient.resource(v1ApprovalTaskType.collection)[v1Action];

    const v2Response = await v2List({ page: 1, pageSize: 20, sort: ['-createdAt'] });
    const v1Response = await v1List({ page: 1, pageSize: 20, sort: ['-createdAt'] });

    expect(v2Response.status).toBe(200);
    expect(v1Response.status).toBe(200);
    expect(v2Response.data.data).toHaveLength(1);
  });

  it('loads popup approval detail in client-v2 getPopupRecord without 405 Method Not Allowed', async () => {
    if (!mocks.apiClient || !v2ApprovalTaskType.getPopupRecord) {
      throw new Error('Expected v2 getPopupRecord');
    }

    const response = (await v2ApprovalTaskType.getPopupRecord(mocks.apiClient, {
      params: { filterByTk: '42' },
    })) as { status?: number; data?: { data?: { id?: number } } };

    expect(response.status).toBe(200);
    expect(response.data?.data?.id).toBe(42);
  });

  it('distinguishes All vs Pending status params and registers workflowGitReview collection + Actions in v2', async () => {
    expect(v2ApprovalTaskType.useActionParams?.('pending')).not.toEqual(v2ApprovalTaskType.useActionParams?.('all'));
    expect(v1ApprovalTaskType.useActionParams('pending')).not.toEqual(v1ApprovalTaskType.useActionParams('all'));
    expect(v2ApprovalTaskType.Actions).toBeDefined();

    const addProvider = vi.fn();
    const context = {
      app: {
        pm: { get: vi.fn(() => undefined) },
        addProvider,
      },
      t: (key: string) => key,
      pluginSettingsManager: { addMenuItem: vi.fn(), addPageTabItem: vi.fn() },
    };
    await PluginWorkflowGitReviewClientV2.prototype.load.call(context as unknown as PluginWorkflowGitReviewClientV2);

    const registeredCollections = (addProvider.mock.calls[0]?.[1] as { collections?: Array<{ name: string }> })
      ?.collections;
    expect(registeredCollections?.map((item) => item.name)).toContain('workflowGitReview');
  });

  it('submits approval in client-v2 Detail and closes the active popup instead of showing unavailable alert', async () => {
    const Detail = v2ApprovalTaskType.Detail;
    const DetailModal = v2ApprovalTaskType.DetailModal;
    const onClose = vi.fn();
    render(
      DetailModal ? (
        <DetailModal
          type={v2ApprovalTaskType}
          record={mocks.record}
          mobile={false}
          title="Approve exact review"
          onClose={onClose}
        >
          <Detail />
        </DetailModal>
      ) : (
        <Detail />
      ),
    );

    expect(await screen.findByText('a'.repeat(64))).toBeInTheDocument();
    expect(screen.getByText(/No findings/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => {
      expect(recorded).toContainEqual(
        expect.objectContaining({
          method: 'POST',
          url: 'workflowManualTasks:submit',
          params: { filterByTk: 42 },
          data: { result: { review: { fingerprint: 'a'.repeat(64) }, _: 'approve' } },
        }),
      );
    });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.success).toHaveBeenCalledWith('Decision submitted');
    expect(screen.queryByText('Review task is unavailable')).not.toBeInTheDocument();
  });
});
