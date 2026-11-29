import os
import re


def emit_file(name, data):
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_. -]{0,99}", name) or ".." in name:
        raise ValueError("Invalid sandbox file")
    if isinstance(data, str):
        data = data.encode("utf-8")
    if len(data) > 1000000:
        raise ValueError("Sandbox file is too large")
    target = os.path.join("/tmp/job/output", name)
    with open(target, "xb") as stream:
        stream.write(data)
