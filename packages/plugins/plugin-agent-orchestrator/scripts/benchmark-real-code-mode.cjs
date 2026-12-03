/* Benchmark an already installed plugin using disposable fixtures; never changes core or model credentials. */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const cp = require('node:child_process');

const dir = process.env.CODE_MODE_BENCH_DIR || path.join(process.env.TEMP, 'code-mode-real-bench-20261204');
const helper = process.env.CODE_MODE_API_HELPER || './benchmark-api.cjs';
const { request, login } = require(helper);
fs.mkdirSync(dir, { recursive: true });
const manifestFile = path.join(dir, 'manifest.json');
const save = (name, value) => fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(value, null, 2) + '\n');
const read = (name) => JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8'));
const nodeBase = (node) => 'docker:nocobase-portal-' + node + '-1';
const unwrap = (r) => r.body.data?.data ?? r.body.data;
async function api(p, v, token, node = 'app1', method = 'POST', role = 'root') {
  const r = await request(p, v, token, method, role, nodeBase(node));
  assert.equal(r.status, 200, p + ': HTTP ' + r.status + ' ' + JSON.stringify(r.body.errors));
  return unwrap(r);
}
const list = (resource, filter, token, node = 'app1') =>
  api(
    resource + ':list?filter=' + encodeURIComponent(JSON.stringify(filter)) + '&pageSize=200',
    null,
    token,
    node,
    'GET',
  );

function state() {
  return ['app1', 'app2'].map((node) => {
    const container = 'nocobase-portal-' + node + '-1';
    const s = JSON.parse(cp.execFileSync('docker', ['inspect', container], { encoding: 'utf8' }))[0];
    const script =
      'const fs=require("fs"),c=require("crypto"),path=require("path"),p=require.resolve("plugin-agent-orchestrator/package.json"),base=path.dirname(p),h=c.createHash("sha256");function walk(dir){for(const name of fs.readdirSync(dir).sort()){const f=path.join(dir,name);if(fs.statSync(f).isDirectory())walk(f);else h.update(path.relative(base,f)).update(fs.readFileSync(f));}}walk(path.join(base,"dist/server"));if(fs.existsSync(path.join(base,"dist/shared")))walk(path.join(base,"dist/shared"));console.log(JSON.stringify({version:require(p).version,hash:c.createHash("sha256").update(fs.readFileSync(path.join(base,"dist/server/index.js"))).digest("hex"),serverTreeHash:h.digest("hex"),coreVersion:require("@nocobase/server/package.json").version}))';
    const version = JSON.parse(
      cp.execFileSync('docker', ['exec', container, 'node', '-e', script], { encoding: 'utf8' }),
    );
    return {
      node,
      startedAt: s.State.StartedAt,
      healthy: s.State.Health.Status,
      containerId: s.Id,
      image: s.Image,
      ...version,
    };
  });
}

async function setup() {
  assert.ok(!fs.existsSync(manifestFile), 'Existing fixture: resume run or clean it up; do not recreate.');
  const token = await login();
  const m = {
    prefix: 'cm_bench_20261204',
    collection: 'cm_bench_rows_20261204',
    role: 'cm_bench_reader_20261204',
    root: 'cm_bench_root_20261204',
    specialist: 'cm_bench_specialist_20261204',
    worker: 'cm_bench_worker_20261204',
    service: 'v_71x2jh8qm46',
    model: 'codex-minipod',
    profiles: [],
    bindings: [],
    sessions: [],
    baseline: state(),
  };
  assert.ok(m.baseline.every((x) => x.healthy === 'healthy'));
  assert.equal(m.baseline[0].hash, m.baseline[1].hash);
  save('manifest', m);
  m.userId = (await api('auth:check', null, token, 'app1', 'GET')).id;
  await api(
    'collections:create',
    {
      name: m.collection,
      title: 'Disposable real LLM benchmark 20261204',
      template: 'general',
      fields: [
        { name: 'amount', type: 'integer', interface: 'integer' },
        { name: 'category', type: 'string', interface: 'input' },
        { name: 'secret', type: 'string', interface: 'input' },
      ],
    },
    token,
  );
  const rows = Array.from({ length: 60 }, (_, i) => ({
    amount: (((i + 1) * 17) % 97) + 1,
    category: ['A', 'B', 'C'][i % 3],
    secret: 'SYNTHETIC-ONLY-' + i,
  }));
  await api(m.collection + ':create', rows, token);
  m.expected = rows.reduce(
    (a, r) => {
      a.rowCount++;
      a.total += r.amount;
      a.byCategory[r.category] += r.amount;
      a.maxAmount = Math.max(a.maxAmount, r.amount);
      return a;
    },
    { rowCount: 0, total: 0, byCategory: { A: 0, B: 0, C: 0 }, maxAmount: 0 },
  );
  m.dataDigest = crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  await api(
    'roles:create',
    { name: m.role, title: 'Disposable LLM benchmark reader', hidden: true, strategy: { actions: [] } },
    token,
  );
  await api('roles/' + m.role + '/users:add', [m.userId], token);
  await api(
    'roles:applyDataPermissions?filterByTk=' + m.role,
    {
      dataSourceKey: 'main',
      resources: [
        {
          name: m.collection,
          usingActionsConfig: true,
          actions: [{ name: 'view', fields: ['id', 'amount', 'category'] }],
        },
      ],
    },
    token,
  );
  const routing = ['orchestrator_list_agents', 'orchestrator_delegate_task'];
  for (const [username, target] of [
    [m.root, m.specialist],
    [m.specialist, m.worker],
    [m.worker, null],
  ]) {
    const prompt = target
      ? 'You are a delegation-only benchmark coordinator. Immediately call orchestrator_delegate_task with username ' +
        target +
        ' and the exact unchanged user request. Do not answer before the delegation finishes. Relay its final JSON exactly. Never calculate or invent results. Do not use other tools or other employees.'
      : 'You are a read-only benchmark worker. Follow the execution strategy in the request exactly. Query only the named synthetic collection, read every requested page, calculate only from actual returned records, and return the requested compact JSON. Never guess, hardcode values, use unrelated tools or collections, or delegate. Do not write data. Native dataSourceQuery returns a success envelope whose JSON content has records as arrays of {name,value}; decode fields by name. Code Mode SDK tools.dataSourceQuery returns decoded page.rows objects. page.total is record count, never a sum of amounts.';
    const e = await api(
      'aiEmployees:create',
      {
        username,
        nickname: 'Benchmark ' + username,
        enabled: true,
        category: 'business',
        defaultPrompt: prompt,
        chatSettings: { enableSkills: false },
        skillSettings: { tools: (target ? routing : ['dataSourceQuery']).map((name) => ({ name, autoCall: true })) },
        modelSettings: { llmService: m.service, model: m.model },
        roles: [m.role, 'root'],
      },
      token,
    );
    if (username === m.root) m.employee = e;
    save('manifest', m);
  }
  for (const [kind, tools] of [
    ['specialist', routing],
    ['direct', ['dataSourceQuery']],
    ['code', ['dataSourceQuery']],
  ]) {
    const tag = m.prefix + '_' + kind;
    const p = await api(
      'agentHarnessProfiles:createProfile',
      {
        tag,
        title: 'Disposable benchmark ' + kind,
        settings: {
          routing: { models: { primary: { llmService: m.service, model: m.model }, fallback: [] } },
          tools: {
            allow: kind === 'code' ? [] : tools,
            ask: kind === 'code' ? tools : [],
            effects: Object.fromEntries(tools.map((n) => [n, 'read'])),
          },
          limits: { timeoutMs: 300000, maxInvocations: 8 },
          observability: { enabled: true, sharing: 'full' },
        },
      },
      token,
    );
    m.profiles.push({ id: p.profile.id, tag, kind });
    save('manifest', m);
  }
  for (const values of [
    {
      leaderUsername: m.root,
      subAgentUsername: m.specialist,
      routingRole: 'specialist',
      maxDepth: 2,
      harnessTag: m.prefix + '_specialist',
    },
    {
      leaderUsername: m.specialist,
      subAgentUsername: m.worker,
      routingRole: 'worker',
      maxDepth: 1,
      harnessTag: m.prefix + '_direct',
      toolExecutionMode: 'direct',
    },
  ]) {
    const b = await api(
      'orchestratorConfig:create',
      {
        ...values,
        enabled: true,
        routingEnabled: true,
        routingPrompt: 'Delegate the exact benchmark request unchanged.',
        timeout: 300000,
      },
      token,
    );
    m.bindings.push(b.id);
    save('manifest', m);
  }
  m.keyName = 'Disposable real Code Mode benchmark 20261204';
  const key = await api('apiKeys:create', { name: m.keyName, role: { name: m.role }, expiresIn: '4h' }, token);
  assert.ok(key.token);
  fs.writeFileSync(path.join(dir, 'reader-token.txt'), key.token);
  m.keyId = (await list('apiKeys', { name: m.keyName }, token))[0].id;
  m.setupAt = new Date().toISOString();
  save('manifest', m);
  console.log(JSON.stringify({ setup: true, expected: m.expected, baseline: m.baseline }));
}

function question(m, mode) {
  const strategy = {
    direct:
      'DIRECT SEQUENTIAL: issue exactly one native dataSourceQuery call in each model turn. Read offset 0, inspect its result, then call offset 20 in the next turn, inspect it, then call offset 40. Do not emit multiple tool calls in one turn.',
    parallel:
      'NATIVE PARALLEL: emit exactly three native dataSourceQuery tool calls together in ONE assistant/model turn, for offsets 0, 20 and 40. These reads are independent. Do not wait for one page result before requesting the next. Do not use Code Mode.',
    code: 'CODE MODE: call orchestrator_code once. Inside that JavaScript function body, use Promise.all to read all three offsets 0, 20 and 40 concurrently with tools.dataSourceQuery. Compute every requested aggregate inside the code and explicitly return only the compact JSON, never raw pages.',
  }[mode];
  return (
    'Delegate through the specialist to its read-only worker. TASK: read exactly three pages from collection ' +
    m.collection +
    ' on datasource main, offsets 0,20,40, limit 20 each, fields ["id","amount","category"], appends [], filter {}, sort ["id"]. Read all pages, without skipping or repeating any. Return only JSON {"rowCount":number,"total":number,"byCategory":{"A":number,"B":number,"C":number},"maxAmount":number}. total is SUM(amount), byCategory is SUM(amount) per category, and maxAmount is MAX(amount), computed from the returned rows. Do not sum page.total, infer data or include raw rows. Root and specialist must relay the worker JSON exactly. EXECUTION STRATEGY: ' +
    strategy
  );
}

async function stream(node, values, token, role) {
  const script = `let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',async()=>{const p=JSON.parse(s),start=Date.now();let frames=[],buffer='',parseErrors=0;try{const r=await fetch('http://127.0.0.1:13000/api/aiConversations:sendMessages',{method:'POST',headers:p.headers,body:JSON.stringify(p.values),signal:AbortSignal.timeout(600000)});const reader=r.body.getReader(),decoder=new TextDecoder();let bytes=0;while(true){const x=await reader.read();if(x.done)break;bytes+=x.value.length;buffer+=decoder.decode(x.value,{stream:true});let n;while((n=buffer.indexOf('\\n'))>=0){const line=buffer.slice(0,n).trim();buffer=buffer.slice(n+1);if(!line.startsWith('data:'))continue;try{const e=JSON.parse(line.slice(5));frames.push({atMs:Date.now()-start,type:e.type,from:e.from,...(e.type==='error'?{errorKind:e.body==='There are conversations in progress. Please try again later.'?'concurrency-limit':'stream-error'}:{})});}catch{parseErrors++;}}}console.log(JSON.stringify({status:r.status,durationMs:Date.now()-start,bytes,frames,parseErrors}));}catch(e){console.log(JSON.stringify({status:0,durationMs:Date.now()-start,frames,parseErrors,error:e.message}));}});`;
  return new Promise((resolve, reject) => {
    const child = cp.spawn('docker', ['exec', '-i', 'nocobase-portal-' + node + '-1', 'node', '-e', script], {
      windowsHide: true,
    });
    let out = '',
      err = '';
    child.stdout.on('data', (c) => {
      out += c;
    });
    child.stderr.on('data', (c) => {
      err += c;
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
    child.stdin.end(
      JSON.stringify({
        values,
        headers: {
          'Content-Type': 'application/json',
          'X-Timezone': '+07:00',
          Authorization: 'Bearer ' + token,
          'X-Role': role,
        },
      }),
    );
  });
}

function cleanMessage(message) {
  const c = message.content || {},
    meta = c.metadata || {},
    response = meta.response_metadata || {};
  return {
    role: message.role,
    messageId: String(c.messageId || ''),
    text: c.content,
    usage: meta.usage_metadata,
    responseUsage: response.usage,
    responseId: meta.id,
    responseCreatedAt: response.created_at,
    model: meta.model,
    provider: meta.provider,
    toolChoice: response.tool_choice,
    parallelToolCalls: response.parallel_tool_calls,
    advertisedToolCount: response.tools?.length,
    toolCalls: (c.tool_calls || []).map((t) => ({
      id: t.id,
      name: t.name,
      args: t.args,
      status: t.status,
      invokeStatus: t.invokeStatus,
      start: t.invokeStartTime,
      end: t.invokeEndTime,
      result: t.content,
    })),
  };
}

async function collect(result, m, admin) {
  const filter = { rootRunId: 'hierarchy:' + result.sessionId };
  const spans = await list('agentExecutionSpans', filter, admin, result.node);
  const sessionIds = [...new Set([result.sessionId, ...spans.map((s) => s.subSessionId).filter(Boolean)])];
  result.spans = spans;
  result.conversations = [];
  result.unavailableConversations = [];
  for (const sessionId of sessionIds) {
    const response = await request(
      'aiConversations:getMessages?sessionId=' + sessionId + '&paginate=false',
      null,
      admin,
      'GET',
      'root',
      nodeBase(result.node),
    );
    if ([400, 403, 404].includes(response.status) && sessionId !== result.sessionId) {
      result.unavailableConversations.push({ sessionId, status: response.status });
      continue;
    }
    assert.equal(response.status, 200, 'Cannot collect conversation: HTTP ' + response.status);
    const messages = unwrap(response);
    result.conversations.push({ sessionId, messages: messages.map(cleanMessage) });
  }
  result.usageLedger = await list('agentExecutionSpans', { usageSessionId: { $in: sessionIds } }, admin, result.node);
  if (result.mode === 'code')
    result.codeTrace = await api('agentCodeMode:trace', { sessionId: result.sessionId }, admin, result.node);
  const root = result.conversations[0].messages.find((x) => x.role === m.root);
  result.answer = root?.text;
  try {
    result.parsedAnswer = JSON.parse(result.answer.replace(/^```(?:json)?\s*|\s*```$/g, '').trim());
    result.jsonOnly = true;
  } catch {
    result.parsedAnswer = null;
    result.jsonOnly = false;
    try {
      result.parsedAnswer = JSON.parse(result.answer?.match(/\{[\s\S]*\}/)?.[0]);
    } catch {
      /* Keep format failure separate from numeric accuracy. */
    }
  }
  result.correct = false;
  try {
    assert.deepEqual(result.parsedAnswer, m.expected);
    result.correct = true;
  } catch {
    /* Accuracy failures remain measured samples. */
  }
  const worker = result.conversations.find((c) => c.messages.some((x) => x.role === m.worker));
  result.workerToolBatches =
    worker?.messages
      .filter((x) => x.toolCalls.length)
      .map((x) => x.toolCalls.length)
      .reverse() || [];
  result.workerToolCalls = worker?.messages.flatMap((x) => x.toolCalls) || [];
  result.workerModelCalls = worker?.messages.filter((x) => x.role === m.worker).length || 0;
  result.actualStrategy =
    result.mode === 'code'
      ? result.codeTrace?.items.length === 1 && result.codeTrace.items[0].calls.length === 3
        ? 'code-three-reads'
        : 'code-deviation'
      : result.workerToolBatches.length === 1 && result.workerToolBatches[0] === 3
        ? 'native-three-call-batch'
        : result.workerToolBatches.length === 3 && result.workerToolBatches.every((n) => n === 1)
          ? 'three-sequential-model-turns'
          : 'other';
}

async function run(index) {
  const m = read('manifest'),
    admin = await login(),
    token = fs.readFileSync(path.join(dir, 'reader-token.txt'), 'utf8');
  assert.ok(!m.stopReason, m.stopReason);
  const baseOrder = [
    ['app1', 'direct'],
    ['app2', 'parallel'],
    ['app1', 'code'],
    ['app2', 'direct'],
    ['app1', 'parallel'],
    ['app2', 'code'],
  ];
  const round = Math.floor(index / 6),
    [node, mode] = baseOrder[((index % 6) + round * 2) % 6];
  const file = 'run-' + String(index).padStart(2, '0');
  assert.ok(!fs.existsSync(path.join(dir, file + '.json')), 'Sample already recorded.');
  const before = state();
  assert.ok(
    before.every((x) => x.healthy === 'healthy'),
    'Both nodes must be healthy before a measured sample.',
  );
  assert.deepEqual(before, m.baseline, 'Deployment/health changed; stop the benchmark rather than mix baselines.');
  await api(
    'orchestratorConfig:update?filterByTk=' + m.bindings[1],
    {
      harnessTag: m.prefix + (mode === 'code' ? '_code' : '_direct'),
      toolExecutionMode: mode === 'code' ? 'code' : 'direct',
    },
    admin,
    node,
  );
  const c = await api(
    'aiConversations:create',
    { aiEmployee: m.employee, modelSettings: { llmService: m.service, model: m.model } },
    token,
    node,
    'POST',
    m.role,
  );
  m.sessions.push(c.sessionId);
  save('manifest', m);
  if (mode === 'code') {
    const preview = await api('agentCodeMode:preview', { sessionId: c.sessionId }, token, node, 'POST', m.role);
    assert.equal(preview.items.length, 1);
    await api(
      'agentCodeMode:grant',
      { sessionId: c.sessionId, selections: preview.items },
      token,
      node,
      'POST',
      m.role,
    );
  }
  const result = {
    index,
    round,
    node,
    mode,
    sessionId: c.sessionId,
    model: m.model,
    service: m.service,
    startedAt: new Date().toISOString(),
    before,
    prompt: question(m, mode),
  };
  save(file + '-pending', result);
  console.log(JSON.stringify({ phase: 'start', index, node, mode, sessionId: c.sessionId, at: result.startedAt }));
  result.transport = await stream(
    node,
    {
      sessionId: c.sessionId,
      aiEmployee: m.root,
      model: { llmService: m.service, model: m.model },
      messages: [{ role: 'user', content: { type: 'text', content: result.prompt } }],
      stream: true,
    },
    token,
    m.role,
  );
  result.endedAt = new Date().toISOString();
  result.after = state();
  result.stableDeployment = JSON.stringify(before) === JSON.stringify(result.after);
  save(file + '-transport', result);
  await collect(result, m, admin);
  if (!result.usageLedger.length && result.transport.frames.some((frame) => frame.errorKind === 'concurrency-limit')) {
    result.exclusionReason =
      'Request rejected before any recorded model call; not a completed latency/accuracy sample.';
    save(file + '-rejected', result);
    throw new Error(result.exclusionReason);
  }
  save(file, result);
  console.log(
    JSON.stringify({
      phase: 'complete',
      index,
      node,
      mode,
      durationMs: result.transport.durationMs,
      correct: result.correct,
      strategy: result.actualStrategy,
      workerModelCalls: result.workerModelCalls,
      batches: result.workerToolBatches,
      answer: result.answer,
      usageRows: result.usageLedger.length,
      stable: result.stableDeployment,
    }),
  );
  assert.ok(result.stableDeployment, 'Deployment changed during sample.');
  assert.ok(
    result.transport.frames.some((frame) => frame.type === 'stream_end'),
    'Response stream did not complete.',
  );
}

async function cleanup() {
  const m = read('manifest'),
    token = await login(),
    actions = [];
  assert.equal(m.prefix, 'cm_bench_20261204');
  for (const sessionId of m.sessions) await api('agentCodeMode:revoke', { sessionId }, token);
  actions.push('Revoked ' + m.sessions.length + ' fixture conversations');
  for (const id of m.bindings) await api('orchestratorConfig:update?filterByTk=' + id, { enabled: false }, token);
  for (const username of [m.root, m.specialist, m.worker])
    await api('aiEmployees:update?filterByTk=' + username, { enabled: false }, token);
  actions.push('Disabled fixture employees and bindings');
  const keys = await list('apiKeys', { name: m.keyName }, token);
  for (const key of keys) {
    assert.equal(key.roleName, m.role);
    await api('apiKeys:destroy?filterByTk=' + key.id, {}, token);
  }
  await api('roles/' + m.role + '/users:remove', [m.userId], token);
  await api('roles:destroy?filterByTk=' + m.role, {}, token);
  await api('collections:destroy?filterByTk=' + m.collection, {}, token);
  actions.push('Deleted fixture key, role, membership and synthetic collection');
  const reader = fs.readFileSync(path.join(dir, 'reader-token.txt'), 'utf8');
  for (const node of ['app1', 'app2']) {
    const r = await request('auth:check', null, reader, 'GET', m.role, nodeBase(node));
    assert.equal(r.status, 401);
  }
  fs.unlinkSync(path.join(dir, 'reader-token.txt'));
  save('cleanup', { at: new Date().toISOString(), passed: true, actions, tokenRevokedBothNodes: true, after: state() });
  console.log(JSON.stringify({ cleanup: true, actions }));
}

async function main() {
  const command = process.argv[2];
  if (command === 'baseline') {
    const m = read('manifest'),
      snapshot = state();
    assert.ok(snapshot.every((x) => x.healthy === 'healthy'));
    assert.equal(snapshot[0].serverTreeHash, snapshot[1].serverTreeHash);
    assert.equal(snapshot[0].version, snapshot[1].version);
    m.baseline = snapshot;
    m.primaryBaselineAt = new Date().toISOString();
    save('manifest', m);
    console.log(JSON.stringify({ baseline: snapshot }));
    return;
  }
  if (command === 'setup') return setup();
  if (command === 'run') return run(Number(process.argv[3]));
  if (command === 'collect') {
    const index = String(Number(process.argv[3])).padStart(2, '0');
    const file = fs.existsSync(path.join(dir, 'run-' + index + '.json')) ? 'run-' + index : 'run-' + index + '-timeout';
    const r = read(file);
    await collect(r, read('manifest'), await login());
    save(file, r);
    return;
  }
  if (command === 'cleanup') return cleanup();
  throw new Error('Usage: benchmark-real-code-mode.cjs setup | run <0..17> | collect <index> | cleanup');
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
