import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const bundle = async (entry, platform) =>
  (
    await build({
      entryPoints: [fileURLToPath(new URL(entry, root))],
      bundle: true,
      write: false,
      platform,
      format: 'esm',
      target: 'es2022',
    })
  ).outputFiles[0].text;
const browserCode = await bundle('src/client-v2/browser-runner.ts', 'browser');
const browserSessionCode = await bundle('src/client-v2/browser-session.ts', 'browser');
const assetsCode = await bundle('src/server/assets.ts', 'node');
const { frameDocument, sandboxCsp, browserFrameDocument, browserSandboxCsp } = await import(
  `data:text/javascript;base64,${Buffer.from(assetsCode).toString('base64')}`
);
const origin = 'http://127.0.0.1:18979';
const endpoint = origin + '/api/aiSandbox:asset';
let secretRequests = 0;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, origin);
  if (url.pathname === '/client.js') {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(browserCode);
    return;
  }
  if (url.pathname === '/browser-session.js') {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(browserSessionCode);
    return;
  }
  if (url.pathname === '/secret') {
    secretRequests++;
    res.end('secret');
    return;
  }
  if (url.pathname === '/requests') {
    res.end(String(secretRequests));
    return;
  }
  if (url.pathname === '/api/aiSandbox:asset') {
    const name = url.searchParams.get('name');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (name === 'frame.html') {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Content-Security-Policy', sandboxCsp(endpoint));
      res.end(frameDocument(endpoint));
    } else if (name === 'frame-browser.html') {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Content-Security-Policy', browserSandboxCsp(endpoint));
      res.end(browserFrameDocument(endpoint));
    } else if (
      ['frame.js', 'frame-browser.js', 'capnweb.mjs', 'worker.js', 'micropython.mjs', 'micropython.wasm'].includes(name)
    ) {
      res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
      res.end(await readFile(new URL('runtime/' + name, root)));
    } else {
      res.statusCode = 404;
      res.end();
    }
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><html><body><script type="module">
    import { runBrowserPython } from '/client.js';
    import * as browserSandbox from '/browser-session.js';
    document.cookie = 'app_secret=not-for-python';
    localStorage.setItem('app_secret', 'not-for-python');
    window.run = (request, options) => runBrowserPython('${endpoint}?name=frame.html', request, options);
    window.browserFrameUrl = '${endpoint}?name=frame-browser.html';
    window.browserSandbox = browserSandbox;
  </script></body></html>`);
});
server.listen(18979, '127.0.0.1');
