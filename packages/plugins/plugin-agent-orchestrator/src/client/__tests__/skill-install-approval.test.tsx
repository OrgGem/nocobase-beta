// SPDX-License-Identifier: Apache-2.0

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  InstallApprovalContent,
  installApprovalTask,
  SkillPrepareNode,
  SkillPublishNode,
  SkillSandboxNode,
} from '../../client-v2/skill-hub/InstallApproval';

vi.mock('@nocobase/client-v2', () => ({ useApp: vi.fn() }));
vi.mock('@nocobase/plugin-workflow/client-v2', () => ({ Instruction: class {}, useWorkflowTaskRecord: vi.fn() }));
const translate = (key: string) => key;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: translate }) }));
afterEach(cleanup);

it('shows exact manifest and sends the displayed fingerprint to native workflow approval', async () => {
  const request = vi.fn().mockResolvedValue({
    data: {
      data: {
        id: 17,
        pending: true,
        fingerprint: 'reviewed-hash',
        packageDigest: 'package-hash',
        manifest: { skill: { codeTemplate: '<script>not executable</script>' } },
        files: [{ name: 'main.py', size: 12, sha256: 'file-hash' }],
      },
    },
  });
  const submitted = vi.fn();
  render(<InstallApprovalContent id={17} api={{ request }} onSubmitted={submitted} />);
  await screen.findByText('reviewed-hash');
  expect(screen.getByLabelText('Generated skill manifest').textContent).toContain('<script>not executable</script>');
  fireEvent.click(screen.getByRole('button', { name: 'Approve skill installation' }));
  await waitFor(() => expect(submitted).toHaveBeenCalledOnce());
  expect(request).toHaveBeenLastCalledWith({
    url: 'workflowManualTasks:submit',
    method: 'post',
    params: { filterByTk: 17 },
    data: { result: { _: 'approve', install: { fingerprint: 'reviewed-hash' } } },
  });
});

it('loads the v2 popup with the resource GET contract', async () => {
  const get = vi.fn().mockResolvedValue({ data: { data: { id: 17 } } });
  const resource = vi.fn(() => ({ get }));
  await installApprovalTask.getPopupRecord?.({ resource }, { params: { filterByTk: 17 } });
  expect(resource).toHaveBeenCalledWith('skillInstallApprovals');
  expect(get).toHaveBeenCalledWith({ filterByTk: 17 });

  for (const NodeClass of [SkillSandboxNode, SkillPrepareNode, SkillPublishNode]) {
    const instance = new NodeClass();
    expect(instance.isAvailable()).toBe(false);
    expect((await instance.FieldsetLoader()).default).toBeTypeOf('function');
  }
});
