import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeCodeContainer } from '../code-container.mjs';
import { docker } from '../container.mjs';

const image = process.env.SANDBOX_TEST_IMAGE;
const run = (code, invoke, signal = AbortSignal.timeout(15000)) =>
  executeCodeContainer({ code, toolNames: ['dataQuery'], timeoutMs: 10000 }, { image, invoke, signal });

test(
  'Code Mode real container queues independent calls and computes a compact result',
  { skip: !image, timeout: 30000 },
  async () => {
    let active = 0;
    let max = 0;
    let calls = 0;
    const result = await run(
      'const rows = await Promise.all(Array.from({length: 8}, (_, id) => tools.dataQuery({id}))); return rows.reduce((a,b) => a+b, 0);',
      async (call) => {
        calls++;
        max = Math.max(max, ++active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active--;
        return { type: 'reply', id: call.id, ok: true, value: call.args.id };
      },
    );
    assert.equal(result.result, 28);
    assert.equal(calls, 8);
    assert.equal(max, 4);
    for (const value of Object.values(result.timings)) assert.ok(Number.isFinite(value) && value >= 0);
  },
);

test(
  'Code Mode untrusted process cannot reach network or host secrets; timeout removes its container',
  { skip: !image, timeout: 30000 },
  async () => {
    const result = await run(
      'let network; try { await fetch("http://1.1.1.1"); network=true; } catch { network=false; } return {network, token: process.env.SANDBOX_TOKEN ?? null, uid: process.getuid()};',
      async () => assert.fail(),
    );
    assert.deepEqual(result.result, { network: false, token: null, uid: 65532 });
    await assert.rejects(run('while(true) {}', async () => assert.fail(), AbortSignal.timeout(2000)));
    const names = await docker(['ps', '-a', '--filter', 'name=nb-ai-sandbox-code-', '--format', '{{.Names}}']);
    assert.equal(names.trim(), '');
  },
);

test('Code Mode rejects unawaited calls and forged duplicate messages', { skip: !image, timeout: 30000 }, async () => {
  const reply = async (call) => ({ type: 'reply', id: call.id, ok: true, value: 1 });
  await assert.rejects(run('tools.dataQuery({}); return 1;', reply));
  await assert.rejects(
    run(
      'process.stdout.write(JSON.stringify({type:"call",id:"a",name:"dataQuery",args:{}})+"\\n"); process.stdout.write(JSON.stringify({type:"call",id:"a",name:"dataQuery",args:{}})+"\\n"); await new Promise(()=>{});',
      reply,
    ),
  );
});

test(
  'Code Mode requires a return and exposes bounded, redacted diagnostics',
  { skip: !image, timeout: 30000 },
  async () => {
    const reply = async (call) => ({
      type: 'reply',
      id: call.id,
      ok: false,
      code: 'CODE_MODE_PERMISSION_DENIED',
      error: 'SECRET',
    });
    const result = await run(
      'try { await tools.dataQuery({}); } catch(error) { return {code:error.code, message:error.message}; }',
      reply,
    );
    assert.equal(result.result.code, 'CODE_MODE_PERMISSION_DENIED');
    assert.ok(!JSON.stringify(result).includes('SECRET'));
    await assert.rejects(run('console.log("SECRET");', reply), { code: 'CODE_MODE_MISSING_RETURN' });
    await assert.rejects(run('return (', reply), { code: 'CODE_MODE_INVALID_CODE' });
    await assert.rejects(run('throw new Error("SECRET row value");', reply), { code: 'CODE_MODE_RUNTIME_ERROR' });
    const explicitNull = await run('return null;', reply);
    assert.equal(explicitNull.result, null);
  },
);
