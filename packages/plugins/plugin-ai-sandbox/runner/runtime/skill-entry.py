"""Compatibility runtime for Skill Hub packages; no application credentials or host mounts."""
import base64
import json
import os
import re
import selectors
import signal
import stat
import subprocess
import sys
import time

ROOT = '/tmp/job'
PACKAGE = ROOT + '/skill'
OUTPUT = ROOT + '/output'
MAXIMUM = 50 * 1024 * 1024


def safe_name(name):
    return (isinstance(name, str) and len(name) <= 240 and all(
        part and part not in ('.', '..') and not re.search(r'[\\\x00-\x1f<>:"|?*]', part)
        and not part.endswith(('.', ' ')) and not re.match(r'^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)', part, re.I)
        for part in name.split('/')))


def read_outputs(maximum):
    result = []
    total = 0
    names = set()
    for directory, dirs, files in os.walk(OUTPUT, followlinks=False):
        if len(dirs) + len(files) > 2000:
            raise ValueError('Too many output entries')
        for name in dirs:
            if not stat.S_ISDIR(os.lstat(os.path.join(directory, name)).st_mode):
                raise ValueError('Output links are not allowed')
        for filename in sorted(files):
            full = os.path.join(directory, filename)
            relative = os.path.relpath(full, OUTPUT).replace(os.sep, '/')
            if not safe_name(relative) or relative.lower() in names or len(result) >= 2000:
                raise ValueError('Invalid output file name')
            names.add(relative.lower())
            descriptor = os.open(full, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(descriptor, 'rb') as stream:
                info = os.fstat(stream.fileno())
                if not stat.S_ISREG(info.st_mode) or info.st_size > maximum - total:
                    raise ValueError('Invalid or oversized output file')
                content = stream.read(maximum - total + 1)
            total += len(content)
            if total > maximum:
                raise ValueError('Skill output exceeds the size limit')
            result.append({'name': relative, 'base64': base64.b64encode(content).decode('ascii')})
    return result


def execute():
    started = time.monotonic()
    raw = sys.stdin.buffer.read(72 * 1024 * 1024 + 1)
    if len(raw) > 72 * 1024 * 1024:
        raise ValueError('Skill request is too large')
    request = json.loads(raw)
    timeout = request['timeoutSeconds']
    maximum = int(request['maxOutputSizeMb'] * 1024 * 1024)
    if not 0 < timeout <= 600 or not 0 < maximum <= MAXIMUM:
        raise ValueError('Invalid limits')
    os.makedirs(PACKAGE, mode=0o700)
    os.makedirs(OUTPUT, mode=0o700)
    total = 0
    names = set()
    for file in request['files']:
        name = file['name']
        if not safe_name(name) or name.lower() in names or len(names) >= 2000:
            raise ValueError('Invalid package path')
        names.add(name.lower())
        content = base64.b64decode(file['base64'], validate=True)
        total += len(content)
        if total > MAXIMUM:
            raise ValueError('Package exceeds the size limit')
        target = os.path.join(PACKAGE, name)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, 'xb') as stream:
            stream.write(content)
    with open(ROOT + '/input.json', 'x') as stream:
        json.dump(request.get('inputArgs', {}), stream, ensure_ascii=False)
    language = request['language']
    if language not in ('python', 'node'):
        raise ValueError('Invalid language')
    script = PACKAGE + ('/__skill_hub_main__.py' if language == 'python' else '/__skill_hub_main__.cjs')
    with open(script, 'x') as stream:
        stream.write(request['code'])
    command = ['python', script] if language == 'python' else ['node', '--max-old-space-size=256', script]
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                               cwd=PACKAGE, start_new_session=True, env={**os.environ,
                               'OUTPUT_DIR': OUTPUT, 'SKILL_DIR': PACKAGE, 'SKILL_INPUT_FILE': ROOT + '/input.json',
                               'PYTHONPATH': PACKAGE + ':' + PACKAGE + '/scripts', 'PYTHONDONTWRITEBYTECODE': '1',
                               'NODE_PATH': '/opt/sandbox/node_modules'})
    selector = selectors.DefaultSelector()
    selector.register(process.stdout, selectors.EVENT_READ, 'stdout')
    selector.register(process.stderr, selectors.EVENT_READ, 'stderr')
    logs = {'stdout': bytearray(), 'stderr': bytearray()}
    deadline = time.monotonic() + timeout
    timed_out = False
    try:
        while selector.get_map():
            if time.monotonic() > deadline:
                timed_out = True
                break
            for key, _ in selector.select(0.05):
                chunk = os.read(key.fileobj.fileno(), 4096)
                if not chunk:
                    selector.unregister(key.fileobj)
                else:
                    logs[key.data].extend(chunk[:max(0, 16000 - len(logs[key.data]))])
        if not timed_out:
            try:
                process.wait(timeout=max(0.01, deadline - time.monotonic()))
            except subprocess.TimeoutExpired:
                timed_out = True
    finally:
        selector.close()
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()
    result = {'success': not timed_out and process.returncode == 0, 'timedOut': timed_out,
              'durationMs': int((time.monotonic() - started) * 1000),
              **{key: value.decode('utf-8', errors='replace') for key, value in logs.items()}, 'files': []}
    if timed_out:
        result['stderr'] = 'Skill execution timed out'
    if result['success']:
        result['files'] = read_outputs(maximum)
    return result


try:
    output = execute()
except Exception as error:
    output = {'success': False, 'stdout': '', 'stderr': str(error)[:2000], 'files': [], 'durationMs': 0}
print(json.dumps(output, ensure_ascii=False, allow_nan=False))
