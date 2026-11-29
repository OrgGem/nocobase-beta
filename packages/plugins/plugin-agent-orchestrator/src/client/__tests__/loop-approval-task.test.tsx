// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildLoopEnqueueVariables,
  LoopApprovalContent,
  loopApprovalTask,
  LoopGateApplyNode,
  LoopGatePrepareNode,
} from '../../client-v2/LoopApproval';

vi.mock('@nocobase/client-v2', () => ({ useApp: vi.fn() }));
vi.mock('@nocobase/plugin-workflow/client-v2', () => ({
  Instruction: class {},
  useWorkflowTaskRecord: vi.fn(),
  defaultFieldNames: { value: 'value', label: 'label', children: 'children' },
}));
const translate = (key: string) => key;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));

afterEach(cleanup);

describe('LoopApprovalContent & Task Center contract', () => {
  it('renders action_approval and submits edited JSON input + note to workflowManualTasks:submit', async () => {
    const request = vi.fn().mockResolvedValue({
      data: {
        data: {
          id: 23,
          gateId: 4,
          kind: 'action_approval',
          title: 'Run #5: approve editFile',
          pending: true,
          status: 0,
          runId: 5,
          goal: 'Fix config',
          runStatus: 'waiting_approval',
          autonomyLevel: 'L1',
          leaderUsername: 'lead',
          verifierUsername: 'checker',
          verifierVerdict: null,
          escalationReason: null,
          canAcceptResult: false,
          approvalId: 9,
          toolName: 'editFile',
          actionType: 'tool_call',
          proposedInput: { path: 'a.json', dryRun: false },
          editedInput: null,
          reason: 'Requires approval',
          decisionNote: null,
          approvalStatus: 'pending',
          requestedAt: '2026-11-30T00:00:00.000Z',
          expiresAt: '2099-01-01T00:00:00.000Z',
          expired: false,
        },
      },
    });
    const onSubmitted = vi.fn();

    render(<LoopApprovalContent id={23} api={{ request }} onSubmitted={onSubmitted} />);
    await screen.findByText('editFile');

    fireEvent.change(screen.getByLabelText('Edited input (optional)'), {
      target: { value: '{"path":"a.json","dryRun":true}' },
    });
    fireEvent.change(screen.getByLabelText('Decision note'), {
      target: { value: 'Force dryRun' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(onSubmitted).toHaveBeenCalledOnce());
    expect(request).toHaveBeenLastCalledWith({
      url: 'workflowManualTasks:submit',
      method: 'post',
      params: { filterByTk: 23 },
      data: {
        result: {
          _: 'approve',
          gate: {
            note: 'Force dryRun',
            editedInput: { path: 'a.json', dryRun: true },
          },
        },
      },
    });
  });

  it('disables Accept result on escalated human_review without passing verdict and allows Retry run', async () => {
    const request = vi.fn().mockResolvedValue({
      data: {
        data: {
          id: 31,
          gateId: 7,
          kind: 'human_review',
          title: 'Run #8: human review required',
          pending: true,
          status: 0,
          runId: 8,
          goal: 'Investigate build failure',
          runStatus: 'waiting_human',
          autonomyLevel: 'L2',
          leaderUsername: '',
          verifierUsername: '',
          verifierVerdict: 'escalate',
          escalationReason: 'Tool loop detected',
          finalAnswer: 'Partial findings',
          canAcceptResult: false,
          approvalId: null,
          toolName: null,
          actionType: null,
          reason: null,
          decisionNote: null,
          approvalStatus: null,
          requestedAt: null,
          expiresAt: null,
          expired: false,
        },
      },
    });
    const onSubmitted = vi.fn();

    const { container } = render(<LoopApprovalContent id={31} api={{ request }} onSubmitted={onSubmitted} />);
    await screen.findByText('Tool loop detected');
    expect(screen.getByText('Escalation')).toBeTruthy();
    expect(screen.queryByText('Leader')).toBeNull();
    expect(container.querySelectorAll('.ant-descriptions-row')).toHaveLength(3);

    const acceptButton = screen.getByRole('button', { name: 'Accept result' }) as HTMLButtonElement;
    expect(acceptButton.disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Retry run' }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledOnce());
    expect(request).toHaveBeenLastCalledWith({
      url: 'workflowManualTasks:submit',
      method: 'post',
      params: { filterByTk: 31 },
      data: { result: { _: 'retry', gate: {} } },
    });
  });

  it('exposes getPopupRecord and downstream variables for agent-loop-enqueue', async () => {
    const get = vi.fn().mockResolvedValue({ data: { data: { id: 23 } } });
    const resource = vi.fn(() => ({ get }));
    await loopApprovalTask.getPopupRecord?.({ resource }, { params: { filterByTk: 23 } });
    expect(resource).toHaveBeenCalledWith('agentLoopGateTasks');
    expect(get).toHaveBeenCalledWith({ filterByTk: 23 });

    const variables = buildLoopEnqueueVariables({ key: 'enqueue_1', title: 'Enqueue Loop' });
    expect(variables).toMatchObject({
      value: 'enqueue_1',
      label: 'Enqueue Loop',
      children: expect.arrayContaining([
        expect.objectContaining({ value: 'runId' }),
        expect.objectContaining({ value: 'patternKey' }),
      ]),
    });

    const prepareNode = new LoopGatePrepareNode();
    const applyNode = new LoopGateApplyNode();
    expect(prepareNode.isAvailable()).toBe(false);
    expect(applyNode.isAvailable()).toBe(false);
    expect((await prepareNode.FieldsetLoader()).default).toBeTypeOf('function');
    expect((await applyNode.FieldsetLoader()).default).toBeTypeOf('function');
  });
});
