// This program runs only inside the disposable, networkless OCI container.
const readline = require('node:readline');
const { safeCode, codeFailure } = require('./code-errors.cjs');
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const pending = new Map();
const queue = [];
let sequence = 0;
let started = false;
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const pump = () => {
  while (queue.length && pending.size < 4) {
    const call = queue.shift();
    pending.set(call.id, call);
    send({ type: 'call', id: call.id, name: call.name, args: call.args });
  }
};
const run = async (request) => {
  const tools = Object.create(null);
  for (const name of request.toolNames) {
    tools[name] = (args) =>
      new Promise((resolve, reject) => {
        if (++sequence > 20) return reject(codeFailure('CODE_MODE_LIMIT_EXCEEDED'));
        queue.push({ id: `call_${sequence}`, name, args, resolve, reject });
        pump();
      });
  }
  const logs = [];
  let logBytes = 0;
  const log = (...values) => {
    const line = values.map((value) => (typeof value === 'string' ? value : JSON.stringify(value))).join(' ');
    logBytes += Buffer.byteLength(JSON.stringify(line)) + 1;
    if (logBytes > 16000) throw codeFailure('CODE_MODE_LIMIT_EXCEEDED');
    logs.push(line);
  };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const result = await new AsyncFunction('tools', 'console', `"use strict";\n${request.code}`)(
    Object.freeze(tools),
    Object.freeze({ log, warn: log, error: log }),
  );
  if (pending.size || queue.length) throw codeFailure('CODE_MODE_UNAWAITED_CALLS');
  if (result === undefined) throw codeFailure('CODE_MODE_MISSING_RETURN');
  const encoded = JSON.stringify(result);
  if (encoded === undefined) throw codeFailure('CODE_MODE_INVALID_RESULT');
  if (Buffer.byteLength(encoded) > 16384) throw codeFailure('CODE_MODE_LIMIT_EXCEEDED');
  send({ type: 'complete', result, logs });
  lines.close();
  process.stdin.destroy();
};
lines.on('line', (line) => {
  try {
    const message = JSON.parse(line);
    if (!started) {
      started = true;
      run(message).catch((error) => {
        const code = safeCode(
          error?.code,
          error instanceof SyntaxError ? 'CODE_MODE_INVALID_CODE' : 'CODE_MODE_RUNTIME_ERROR',
        );
        send({ type: 'error', code });
        process.exitCode = 1;
        lines.close();
        process.stdin.destroy();
      });
    } else {
      const call = pending.get(message.id);
      if (!call || message.type !== 'reply') throw new Error('Unexpected reply');
      pending.delete(message.id);
      if (message.ok) call.resolve(message.value);
      else call.reject(codeFailure(message.code));
      pump();
    }
  } catch {
    send({ type: 'error' });
    process.exit(1);
  }
});
