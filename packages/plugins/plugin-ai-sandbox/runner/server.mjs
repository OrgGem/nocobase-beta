import http from 'node:http';
import { attachCodeServer } from './code-server.mjs';
import { timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { executeContainer, reapExpired } from './container.mjs';
import { validateSkillJob, SKILL_WIRE_LIMIT } from './skill-protocol.mjs';

export function validateJob(value) {
  if (
    !value ||
    !['python', 'nodejs'].includes(value.language) ||
    typeof value.code !== 'string' ||
    !value.code.trim() ||
    value.code.length > 64000 ||
    !Number.isInteger(value.timeoutMs) ||
    value.timeoutMs < 100 ||
    value.timeoutMs > 120000 ||
    JSON.stringify(value.input ?? null).length > 256000
  )
    throw new Error('Invalid sandbox request');
  return { language: value.language, code: value.code, input: value.input ?? null, timeoutMs: value.timeoutMs };
}

export function createRunner({
  token,
  image,
  runtime = undefined,
  execute = executeContainer,
  concurrency = 2,
  executeCode = undefined,
}) {
  if (typeof token !== 'string' || token.length < 32)
    throw new Error('SANDBOX_TOKEN must contain at least 32 characters');
  const authorization = Buffer.from(`Bearer ${token}`);
  let active = 0;
  const controllers = new Set();
  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => {
      if (!res.destroyed) {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(body));
      }
    };
    if (req.method === 'GET' && req.url === '/health') return reply(200, { ok: true });
    const supplied = Buffer.from(req.headers.authorization ?? '');
    if (supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization))
      return reply(401, { error: 'Unauthorized' });
    const skill = req.url === '/v1/skill';
    if (req.method !== 'POST' || (!skill && req.url !== '/v1/run')) return reply(404, { error: 'Not found' });
    if (active >= concurrency) return reply(429, { error: 'Sandbox runner is busy' });
    active++;
    const controller = new AbortController();
    controllers.add(controller);
    res.on('close', () => controller.abort());
    const deadline = setTimeout(
      () => {
        controller.abort();
        req.destroy();
      },
      skill ? 630000 : 140000,
    );
    try {
      let bytes = 0;
      const chunks = [];
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > (skill ? SKILL_WIRE_LIMIT : 1500000)) {
          reply(413, { error: 'Request is too large' });
          return;
        }
        chunks.push(chunk);
      }
      let request;
      try {
        request = (skill ? validateSkillJob : validateJob)(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reply(400, { error: 'Invalid sandbox request' });
        return;
      }
      controller.signal.throwIfAborted();
      const result = await execute(request, { image, runtime, signal: controller.signal });
      const encoded = JSON.stringify(result);
      if (Buffer.byteLength(encoded) > (skill ? SKILL_WIRE_LIMIT : 3000000)) throw new Error('Invalid sandbox result');
      reply(200, result);
    } catch {
      reply(502, { error: 'Sandbox execution failed' });
    } finally {
      clearTimeout(deadline);
      controllers.delete(controller);
      active--;
    }
  });
  attachCodeServer(server, {
    authorization,
    image,
    runtime,
    executeCode,
    acquire: () => {
      if (active >= concurrency) return undefined;
      active++;
      const controller = new AbortController();
      controllers.add(controller);
      return controller;
    },
    release: (controller) => {
      controller.abort();
      if (controllers.delete(controller)) active--;
    },
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 10000;
  server.keepAliveTimeout = 5000;
  server.maxConnections = 32;
  return {
    server,
    abortAll: () => {
      for (const controller of controllers) controller.abort();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, abortAll } = createRunner({
    token: process.env.SANDBOX_TOKEN,
    image: process.env.SANDBOX_IMAGE ?? 'nocobase-ai-sandbox-runtime:0.4.0',
    runtime: process.env.SANDBOX_OCI_RUNTIME,
  });
  await reapExpired();
  let reaping = false;
  const reaper = setInterval(async () => {
    if (reaping) return;
    reaping = true;
    try {
      await reapExpired();
    } catch {
      console.error('Sandbox cleanup failed');
    } finally {
      reaping = false;
    }
  }, 15000);
  server.listen(Number(process.env.PORT ?? 8788), process.env.HOST ?? '127.0.0.1');
  const stop = () => {
    clearInterval(reaper);
    abortAll();
    server.close();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}
