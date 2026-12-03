/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

/**
 * This file is part of the NocoBase (R) project.
 * Copyright (c) 2020-2024 NocoBase Co., Ltd.
 * Authors: NocoBase Team.
 *
 * This project is dual-licensed under AGPL-3.0 and NocoBase Commercial License.
 * For more information, please refer to: https://www.nocobase.com/agreement.
 */

import { inheritableBinds } from '../orchestrator/docker-adapter';

describe('DockerAdapter bind inheritance', () => {
  it('never passes the Docker socket on to worker or sandbox containers', () => {
    expect(
      inheritableBinds([
        '/var/run/docker.sock:/var/run/docker.sock',
        '/run/user/1000/docker.sock:/var/run/docker.sock:ro',
        './scripts/app-runtime-entrypoint.sh:/usr/local/bin/app-runtime-entrypoint.sh:ro',
        'app-storage:/app/nocobase/storage',
      ]),
    ).toEqual([
      './scripts/app-runtime-entrypoint.sh:/usr/local/bin/app-runtime-entrypoint.sh:ro',
      'app-storage:/app/nocobase/storage',
    ]);
  });
});
