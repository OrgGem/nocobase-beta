import json
import sys

sys.path.insert(0, "/opt/sandbox")
with open("/tmp/job/request.json") as stream:
    request = json.load(stream)
namespace = {"__name__": "__main__", "input": request["input"], "result": None}
exec(compile(request["code"], "sandbox.py", "exec"), namespace)
serialized = json.dumps(namespace.get("result"), allow_nan=False)
if len(serialized) > 64000:
    raise ValueError("Sandbox result is too large")
with open("/tmp/job/result.json", "w") as stream:
    stream.write(serialized)
