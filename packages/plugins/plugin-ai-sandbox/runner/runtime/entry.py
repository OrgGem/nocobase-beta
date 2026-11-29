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


def bounded_file(filename, maximum):
    descriptor = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > maximum:
            raise ValueError("Invalid sandbox output file")
        content = stream.read(maximum + 1)
        if len(content) > maximum:
            raise ValueError("Sandbox output is too large")
        return content


def execute():
    raw = sys.stdin.buffer.read(1500001)
    if len(raw) > 1500000:
        raise ValueError("Sandbox input is too large")
    request = json.loads(raw)
    language = request["language"]
    if language not in ("python", "nodejs"):
        raise ValueError("Invalid language")
    timeout = request["timeoutMs"] / 1000
    if timeout <= 0 or timeout > 120:
        raise ValueError("Invalid timeout")
    os.makedirs("/tmp/job/output", mode=0o700)
    with open("/tmp/job/request.json", "x") as stream:
        json.dump(request, stream)
    command = ["python", "-I", "/opt/sandbox/python-task.py"] if language == "python" else ["node", "--max-old-space-size=256", "/opt/sandbox/node-task.cjs"]
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                               cwd="/tmp/job", start_new_session=True, env={**os.environ, "OUTPUT_DIR": "/tmp/job/output"})
    selector = selectors.DefaultSelector()
    selector.register(process.stdout, selectors.EVENT_READ, "stdout")
    selector.register(process.stderr, selectors.EVENT_READ, "stderr")
    logs = {"stdout": bytearray(), "stderr": bytearray()}
    deadline = time.monotonic() + timeout
    try:
        while selector.get_map():
            if time.monotonic() > deadline:
                raise TimeoutError("Sandbox execution timed out")
            for key, _ in selector.select(0.05):
                chunk = os.read(key.fileobj.fileno(), 4096)
                if not chunk:
                    selector.unregister(key.fileobj)
                else:
                    logs[key.data].extend(chunk[:max(0, 16000 - len(logs[key.data]))])
        process.wait(timeout=max(0.01, deadline - time.monotonic()))
    finally:
        selector.close()
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()
    result = {"ok": process.returncode == 0, "result": None,
              **{key: value.decode("utf-8", errors="replace") for key, value in logs.items()}, "files": []}
    if not result["ok"]:
        result["error"] = "Sandbox code failed"
        return result
    result["result"] = json.loads(bounded_file("/tmp/job/result.json", 256000))
    if len(json.dumps(result["result"], ensure_ascii=False)) > 64000:
        raise ValueError("Sandbox result is too large")
    total = 0
    for file in os.scandir("/tmp/job/output"):
        if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_. -]{0,99}", file.name) or ".." in file.name:
            raise ValueError("Invalid output file name")
        content = bounded_file(file.path, 1000000)
        total += len(content)
        if len(result["files"]) >= 10 or total > 2000000:
            raise ValueError("Sandbox files are too large")
        result["files"].append({"name": file.name, "base64": base64.b64encode(content).decode("ascii")})
    return result


try:
    output = execute()
except Exception as error:
    output = {"ok": False, "result": None, "stdout": "", "stderr": "", "files": [], "error": str(error)[:2000]}
print(json.dumps(output, ensure_ascii=False, allow_nan=False))
