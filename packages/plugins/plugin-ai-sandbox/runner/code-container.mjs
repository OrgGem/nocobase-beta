import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { containerArguments, docker } from './container.mjs';
import { codeFailure } from './runtime/code-errors.cjs';

export async function executeCodeContainer(request, { image, runtime, signal, invoke }) {
  const name = `nb-ai-sandbox-code-${randomUUID()}`;
  const started = performance.now();
  const timings = {};
  let output;
  try {
    signal.throwIfAborted();
    const args = containerArguments(name, image, Date.now() + request.timeoutMs + 10000, runtime);
    args.splice(args.indexOf(image), 0, '--entrypoint', 'node');
    args.push('/opt/sandbox/code-task.cjs');
    await docker(args, { signal });
    timings.containerCreateMs = performance.now() - started;
    const runStarted = performance.now();
    output = await new Promise((resolve, reject) => {
      const child = spawn('docker', ['start', '--attach', '--interactive', name], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        signal,
      });
      let buffer = Buffer.alloc(0);
      let bytes = 0;
      let result;
      let failure;
      const seen = new Set();
      let pending = 0;
      const fail = (error) => {
        failure ??= error;
        child.kill();
      };
      const receive = async (message) => {
        if (failure || result) return fail(new Error('Unexpected sandbox frame'));
        if (message.type === 'call') {
          if (
            typeof message.id !== 'string' ||
            !/^[a-zA-Z0-9_-]{1,64}$/.test(message.id) ||
            seen.has(message.id) ||
            seen.size >= 20 ||
            pending >= 4 ||
            typeof message.name !== 'string' ||
            !/^[a-zA-Z][a-zA-Z0-9_]{0,99}$/.test(message.name)
          ) {
            throw new Error('Invalid sandbox call');
          }
          seen.add(message.id);
          pending++;
          const reply = await invoke(message);
          pending--;
          if (!failure && !signal.aborted) child.stdin.write(`${JSON.stringify(reply)}\n`);
        } else if (message.type === 'complete' && pending === 0) {
          if (Buffer.byteLength(JSON.stringify(message)) > 34000) throw new Error('Sandbox result too large');
          result = message;
        } else if (message.type === 'error') throw codeFailure(message.code);
        else throw new Error('Sandbox code failed');
      };
      child.stdout.on('data', (chunk) => {
        bytes += chunk.length;
        buffer = Buffer.concat([buffer, chunk]);
        if (bytes > 1024 * 1024 || buffer.length > 262144) return fail(new Error('Sandbox output limit exceeded'));
        let index;
        while ((index = buffer.indexOf(10)) !== -1) {
          const line = buffer.subarray(0, index).toString('utf8');
          buffer = buffer.subarray(index + 1);
          try {
            receive(JSON.parse(line)).catch(fail);
          } catch (error) {
            fail(error);
          }
        }
      });
      child.stderr.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) fail(new Error('Sandbox output limit exceeded'));
      });
      child.stdin.on('error', fail);
      child.on('error', fail);
      child.on('close', (code) => {
        if (failure || code !== 0 || !result || pending || signal.aborted)
          reject(failure ?? new Error('Sandbox code failed'));
        else resolve(result);
      });
      child.stdin.write(`${JSON.stringify(request)}\n`);
    });
    timings.containerRunMs = performance.now() - runStarted;
  } finally {
    const cleanupStarted = performance.now();
    await docker(['rm', '--force', name], { maxBytes: 10000 }).catch(() => {});
    timings.containerCleanupMs = performance.now() - cleanupStarted;
  }
  // Overwrite any guest-supplied timings. These measurements are made by the broker, outside generated code.
  return { ...output, timings };
}
