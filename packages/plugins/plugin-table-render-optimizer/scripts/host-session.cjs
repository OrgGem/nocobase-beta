const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

async function session() {
  const config = JSON.parse(await fs.readFile(path.join(os.homedir(), '.nocobase/config.json'), 'utf8'));
  const env =
    Object.values(config.envs || {}).find((entry) => String(entry.apiBaseUrl).includes(':13000')) ||
    config.envs?.[config.lastEnv];
  const token = env?.auth?.accessToken || env?.token;
  if (!token) throw new Error('CLI session missing');
  const base = 'http://localhost:13000';
  async function api(action, params = {}, body, node) {
    const url = new URL(`${base}/api/${action}`);
    for (const [key, value] of Object.entries(params))
      url.searchParams.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(node ? { 'X-KB-Test-Node': node } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(`${action}: HTTP ${response.status} ${String(await response.text()).slice(0, 300)}`);
    return response.status === 204 ? null : response.json();
  }
  await api('auth:check');
  async function browserContext(node) {
    const browser = await chromium
      .launch({ channel: 'chrome', headless: true })
      .catch(() => chromium.launch({ headless: true }));
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      ...(node ? { extraHTTPHeaders: { 'X-KB-Test-Node': node } } : {}),
    });
    await context.addInitScript((value) => localStorage.setItem('NOCOBASE_TOKEN', value), token);
    return { browser, context };
  }
  return { api, base, browserContext };
}
module.exports = { session };
