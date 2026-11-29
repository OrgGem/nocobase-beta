// Trusted bootstrap. Guest code runs only in a disposable worker, never in this frame.
const endpoint = new URL(document.currentScript.src);
const asset = (name) => {
  const url = new URL(endpoint);
  url.searchParams.set('name', name);
  return url.href;
};
let attached = false;
addEventListener('message', async (event) => {
  if (attached || event.source !== parent || event.data?.type !== 'sandbox:init' || !event.ports[0]) return;
  attached = true;
  const port = event.ports[0];
  let worker;
  let objectUrl;
  port.onmessage = (message) => {
    if (message.data?.type === 'cancel') worker?.terminate();
    else if (message.data?.type === 'run') worker?.postMessage(message.data);
  };
  try {
    const response = await fetch(asset('worker.js'), { credentials: 'omit' });
    if (!response.ok) throw new Error('Sandbox runtime failed to load');
    objectUrl = URL.createObjectURL(new Blob([await response.text()], { type: 'text/javascript' }));
    worker = new Worker(objectUrl);
    worker.onmessage = (message) => port.postMessage(message.data);
    worker.onerror = (error) => {
      console.error('Sandbox worker failed', error.message);
      port.postMessage({ type: 'failure', error: 'Sandbox worker failed' });
    };
    worker.postMessage({ type: 'boot', moduleUrl: asset('micropython.mjs'), wasmUrl: asset('micropython.wasm') });
  } catch (error) {
    console.error('Sandbox frame initialization failed', error);
    port.postMessage({ type: 'failure', error: 'Sandbox runtime failed to load' });
  }
  addEventListener(
    'pagehide',
    () => {
      worker?.terminate();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      port.close();
    },
    { once: true },
  );
});
