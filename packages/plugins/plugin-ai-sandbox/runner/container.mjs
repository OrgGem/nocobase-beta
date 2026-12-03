import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

export function containerArguments(name, image, deadline, runtime, skill = false) {
  if (!/^[\w./:@-]+$/.test(image) || image.startsWith('-')) throw new Error('Invalid runtime image');
  if (runtime && !/^[a-zA-Z0-9_-]+$/.test(runtime)) throw new Error('Invalid OCI runtime');
  return [
    'create',
    '--interactive',
    '--name',
    name,
    '--pull=never',
    '--label',
    'nocobase.ai-sandbox=true',
    '--label',
    `nocobase.ai-sandbox.deadline=${deadline}`,
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user=65532:65532',
    '--memory=512m',
    '--memory-swap=512m',
    '--cpus=1',
    '--pids-limit=64',
    '--ulimit=nofile=256:256',
    skill ? '--ulimit=fsize=54525952:54525952' : '--ulimit=fsize=4194304:4194304',
    '--log-driver=none',
    skill
      ? '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=268435456,mode=1777'
      : '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=67108864,mode=1777',
    '--workdir=/tmp',
    ...(runtime ? ['--runtime', runtime] : []),
    ...(skill ? ['--entrypoint', 'python'] : []),
    image,
    ...(skill ? ['-I', '/opt/sandbox/skill-entry.py'] : []),
  ];
}

export function docker(args, { input, signal, maxBytes = 3000000, timeout = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const process = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, signal });
    const chunks = [];
    let bytes = 0;
    let failure;
    const timer = setTimeout(() => {
      failure = new Error('Docker command timed out');
      process.kill();
    }, timeout);
    for (const stream of [process.stdout, process.stderr])
      stream.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          failure = new Error('Sandbox output limit exceeded');
          process.kill();
        } else if (stream === process.stdout) chunks.push(chunk);
      });
    process.on('error', (error) => {
      failure = error;
    });
    process.stdin.on('error', () => {});
    process.on('close', (code) => {
      clearTimeout(timer);
      if (failure || code !== 0) reject(failure ?? new Error('Docker command failed'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.end(input);
  });
}

export async function executeContainer(request, { image, runtime, signal }) {
  const name = `nb-ai-sandbox-${randomUUID()}`;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, request.timeoutMs + 10000);
  try {
    await docker(
      containerArguments(name, image, Date.now() + request.timeoutMs + 10000, runtime, request.mode === 'skill'),
      {
        signal: controller.signal,
      },
    );
    const output = await docker(['start', '--attach', '--interactive', name], {
      input: JSON.stringify(request),
      signal: controller.signal,
      timeout: request.timeoutMs + 10000,
      maxBytes: request.mode === 'skill' ? 72 * 1024 * 1024 : 3000000,
    });
    return JSON.parse(output);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    // Never use the cancelled request signal for cleanup.
    await docker(['rm', '--force', name], { maxBytes: 10000 }).catch(() => {});
  }
}

export async function reapExpired() {
  const names = await docker(['ps', '-aq', '--filter', 'label=nocobase.ai-sandbox=true'], { maxBytes: 64000 });
  for (const id of names.trim().split(/\s+/).filter(Boolean)) {
    const deadline = await docker(
      ['inspect', '--format', '{{ index .Config.Labels "nocobase.ai-sandbox.deadline" }}', id],
      { maxBytes: 1000 },
    );
    if (Number(deadline) < Date.now()) await docker(['rm', '--force', id], { maxBytes: 1000 });
  }
}
