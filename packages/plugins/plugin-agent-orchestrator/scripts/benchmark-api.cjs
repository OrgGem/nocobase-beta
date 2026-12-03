/* Local benchmark transport. Credentials travel over stdin, never command-line arguments. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const base = process.env.CODE_MODE_API_BASE || 'http://127.0.0.1:13000/api/';

async function request(resource, values, token, method = 'POST', role = 'root', nodeBase = base) {
  const headers = {
    'Content-Type': 'application/json',
    'X-Timezone': '+07:00',
    ...(token ? { Authorization: 'Bearer ' + token, 'X-Role': role } : {}),
  };
  let raw;
  if (nodeBase.startsWith('docker:')) {
    const container = nodeBase.slice(7);
    assert.ok(['nocobase-portal-app1-1', 'nocobase-portal-app2-1'].includes(container));
    const script = `let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',async()=>{try{const p=JSON.parse(s);const r=await fetch('http://127.0.0.1:13000/api/'+p.resource,{method:p.method,headers:p.headers,...(p.method!=='GET'?{body:JSON.stringify(p.values||{})}:{}),signal:AbortSignal.timeout(60000)});console.log(JSON.stringify({status:r.status,text:await r.text()}));}catch(e){console.error(e.message);process.exitCode=1;}});`;
    raw = await new Promise((resolve, reject) => {
      const child = cp.spawn('docker', ['exec', '-i', container, 'node', '-e', script], { windowsHide: true });
      let output = '',
        error = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (error += chunk));
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) return reject(new Error(error || 'Docker request exited with code ' + code));
        try {
          resolve(JSON.parse(output));
        } catch {
          reject(new Error('Docker request returned invalid JSON.'));
        }
      });
      child.stdin.end(JSON.stringify({ resource, values, method, headers }));
    });
  } else {
    const response = await fetch(nodeBase + resource, {
      method,
      headers,
      ...(method !== 'GET' ? { body: JSON.stringify(values || {}) } : {}),
      signal: AbortSignal.timeout(60000),
    });
    raw = { status: response.status, text: await response.text() };
  }
  let body;
  try {
    body = JSON.parse(raw.text);
  } catch {
    body = { text: raw.text.slice(0, 300) };
  }
  return { status: raw.status, body };
}

async function login() {
  const config = process.env.CODE_MODE_CLI_CONFIG || path.join(os.homedir(), '.nocobase', 'config.json');
  const environment = process.env.CODE_MODE_CLI_ENV || 'local';
  const token = JSON.parse(fs.readFileSync(config, 'utf8')).envs?.[environment]?.auth?.accessToken;
  assert.ok(token, 'No existing NocoBase CLI login for environment ' + environment);
  return token;
}

module.exports = { request, login, base };
