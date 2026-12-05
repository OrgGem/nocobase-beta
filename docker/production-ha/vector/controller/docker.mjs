import { request } from 'node:http';
import { HttpError } from './domain.mjs';

export function dockerRequest(method, path, data) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: '/var/run/docker.sock',
        path: `/v1.47${path}`,
        method,
        headers: data ? { 'content-type': 'application/json' } : {},
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 1024 * 1024) req.destroy(new Error('Docker response too large'));
        });
        res.on('end', () => {
          if (res.statusCode >= 400) return reject(new HttpError(502, 'Docker operation failed'));
          try {
            resolve(body ? JSON.parse(body) : {});
          } catch {
            reject(new HttpError(502, 'Invalid Docker response'));
          }
        });
        res.on('error', reject);
      },
    );
    req.setTimeout(40000, () => req.destroy(new HttpError(504, 'Docker operation timed out')));
    req.on('error', reject);
    req.end(data ? JSON.stringify(data) : undefined);
  });
}

export function createDocker({ container, project }, call = dockerRequest) {
  async function inspect() {
    const state = await call('GET', `/containers/${encodeURIComponent(container)}/json`);
    const labels = state.Config?.Labels;
    if (labels?.['com.docker.compose.project'] !== project || labels?.['com.docker.compose.service'] !== 'vector') {
      throw new HttpError(403, 'Container identity mismatch');
    }
    return state;
  }
  return {
    async validateConfig() {
      const data = await inspect();
      const volume = data.Mounts?.find((mount) => mount.Destination === '/etc/vector' && mount.Type === 'volume');
      if (!volume?.Name || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/.test(volume.Name)) {
        throw new HttpError(409, 'Configuration volume is not installed');
      }
      // Validate even when Vector is stopped, using its exact image and only the configuration volume.
      const validator = await call('POST', '/containers/create', {
        Image: data.Image,
        Entrypoint: ['timeout'],
        Cmd: ['15s', 'vector', 'validate', '--no-environment', '/etc/vector/candidate.yaml'],
        NetworkDisabled: true,
        Labels: { 'com.docker.compose.project': project, 'vector-manager.purpose': 'configuration-validation' },
        HostConfig: {
          NetworkMode: 'none',
          ReadonlyRootfs: true,
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges:true'],
          Memory: 268435456,
          PidsLimit: 64,
          Binds: [`${volume.Name}:/etc/vector:ro`],
        },
      });
      const id = encodeURIComponent(validator.Id);
      try {
        await call('POST', `/containers/${id}/start`);
        const result = await call('POST', `/containers/${id}/wait?condition=not-running`);
        return result.StatusCode === 0;
      } finally {
        await call('DELETE', `/containers/${id}?force=true`);
      }
    },
    async status() {
      const data = await inspect();
      return {
        name: container,
        status: data.State.Status,
        running: data.State.Running,
        startedAt: data.State.StartedAt,
        restartCount: data.RestartCount,
        image: data.Config.Image,
      };
    },
    async control(operation) {
      if (!['start', 'stop', 'restart'].includes(operation)) throw new HttpError(400, 'Invalid operation');
      const data = await inspect();
      // Use the inspected immutable ID, never a caller-supplied name or Docker command.
      await call(
        'POST',
        `/containers/${encodeURIComponent(data.Id)}/${operation}${operation === 'start' ? '' : '?t=20'}`,
      );
    },
  };
}
