import { createServer, request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { dockerRequest } from './docker.mjs';

export function scopedPath(raw, project) {
  if (raw.length > 8192) throw new Error('Request too large');
  const url = new URL(raw, 'http://docker-reader');
  const path = url.pathname.replace(/^\/v\d+\.\d+\//, '/');
  if (path === '/_ping' || path === '/version') return { path };
  if (path === '/containers/json' || path === '/events') {
    // Never let a client override the source project, including OR-style label filters.
    const filters = { label: [`com.docker.compose.project=${project}`] };
    if (path === '/events') {
      filters.type = ['container'];
      filters.event = ['start', 'unpause', 'die', 'pause'];
    }
    url.searchParams.set('filters', JSON.stringify(filters));
    return { path: path + url.search };
  }
  const match = path.match(/^\/containers\/([a-f0-9]{64})\/(json|logs)$/);
  if (!match) throw new Error('Docker endpoint denied');
  return { path: path + url.search, containerId: match[1], inspect: match[2] === 'json' };
}

export function createDockerReader(project, inspectRequest = dockerRequest, upstreamRequest = request) {
  return createServer({ requestTimeout: 10000, headersTimeout: 10000 }, (req, res) => {
    async function forward() {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405).end();
        return;
      }
      let target;
      try {
        target = scopedPath(req.url, project);
        if (target.containerId) {
          const container = await inspectRequest('GET', `/containers/${target.containerId}/json`);
          if (container.Config?.Labels?.['com.docker.compose.project'] !== project) throw new Error('Wrong project');
          if (target.inspect) {
            // Vector needs identity/log metadata. Do not disclose environment, mounts or host configuration.
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(
              JSON.stringify({
                Id: container.Id,
                Name: container.Name,
                Created: container.Created,
                State: container.State,
                Config: { Labels: container.Config.Labels, Image: container.Config.Image, Tty: container.Config.Tty },
              }),
            );
            return;
          }
        }
      } catch {
        res.writeHead(403).end();
        return;
      }
      const upstream = upstreamRequest(
        {
          socketPath: '/var/run/docker.sock',
          method: req.method,
          path: `/v1.47${target.path}`,
        },
        (incoming) => {
          res.writeHead(incoming.statusCode, {
            'content-type': incoming.headers['content-type'] || 'application/json',
          });
          incoming.on('error', () => res.destroy());
          incoming.pipe(res);
        },
      );
      const timeout = setTimeout(() => upstream.destroy(new Error('Docker connection timed out')), 10000);
      upstream.once('response', () => clearTimeout(timeout));
      upstream.on('error', () => {
        clearTimeout(timeout);
        if (!res.headersSent) res.writeHead(502).end();
        else res.destroy();
      });
      res.on('close', () => {
        clearTimeout(timeout);
        upstream.destroy();
      });
      upstream.end();
    }
    forward().catch(() => {
      if (!res.headersSent) res.writeHead(502).end();
      else res.destroy();
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const project = process.env.VECTOR_SOURCE_PROJECT;
  if (!project || !/^[a-zA-Z0-9_-]+$/.test(project)) throw new Error('A source project is required');
  const server = createDockerReader(project);
  server.listen(2375, '0.0.0.0');
  process.once('SIGTERM', () => {
    server.close();
    server.closeAllConnections();
  });
}
