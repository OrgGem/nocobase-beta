// This worker inherits the opaque iframe's CSP. No NocoBase globals or credentials are supplied.
let runtime;
let started = false;
let stdout = '';
let stderr = '';
const files = [];
let fileBytes = 0;
const outDecoder = new TextDecoder();
const errDecoder = new TextDecoder();

self.onmessage = async ({ data }) => {
  if (data?.type === 'boot' && !started) {
    started = true;
    try {
      const { loadMicroPython } = await import(data.moduleUrl);
      runtime = await loadMicroPython({
        url: data.wasmUrl,
        heapsize: 8 * 1024 * 1024,
        linebuffer: false,
        stdout: (bytes) => {
          stdout = (stdout + outDecoder.decode(bytes, { stream: true })).slice(0, 16000);
        },
        stderr: (bytes) => {
          stderr = (stderr + errDecoder.decode(bytes, { stream: true })).slice(0, 16000);
        },
      });
      runtime.FS.mkdirTree('/lib');
      runtime.registerJsModule('_nb_bridge', {
        emit: (name, base64) => {
          if (typeof name !== 'string' || !/^[\w][\w. -]{0,99}$/.test(name) || name.includes('..'))
            throw new Error('Invalid sandbox file');
          if (
            typeof base64 !== 'string' ||
            base64.length > 1333336 ||
            files.length >= 10 ||
            files.some((f) => f.name === name)
          )
            throw new Error('Sandbox files are too large');
          fileBytes += atob(base64).length;
          if (fileBytes > 2000000) throw new Error('Sandbox files are too large');
          files.push({ name, base64 });
        },
      });
      runtime.FS.writeFile(
        '/lib/nb.py',
        `import binascii\nfrom _nb_bridge import emit\ndef emit_file(name, data):\n    if isinstance(data, str):\n        data = data.encode('utf-8')\n    if len(data) > 1000000:\n        raise ValueError('Sandbox files are too large')\n    emit(name, binascii.b2a_base64(data).decode().strip())\n`,
      );
      postMessage({ type: 'ready' });
    } catch (error) {
      console.error('MicroPython initialization failed', error);
      postMessage({ type: 'failure', error: 'Sandbox runtime failed to load' });
    }
    return;
  }
  if (data?.type !== 'run' || !runtime) return;
  // Accept exactly one execution. Each invocation gets a new interpreter and filesystem.
  self.onmessage = null;
  try {
    runtime.globals.set('_nb_input_json', JSON.stringify(data.request.input));
    runtime.runPython('import json\ninput = json.loads(_nb_input_json)\ndel _nb_input_json\nresult = None');
    await runtime.runPythonAsync(data.request.code);
    runtime.runPython('_nb_result_json = json.dumps(result)');
    const serialized = runtime.globals.get('_nb_result_json');
    if (typeof serialized !== 'string' || serialized.length > 64000) throw new Error('Sandbox result is too large');
    postMessage({ type: 'result', value: { ok: true, result: JSON.parse(serialized), stdout, stderr, files } });
  } catch (error) {
    postMessage({
      type: 'result',
      value: {
        ok: false,
        result: null,
        stdout,
        stderr,
        files: [],
        error: String(error?.message || error).slice(0, 2000),
      },
    });
  }
};
