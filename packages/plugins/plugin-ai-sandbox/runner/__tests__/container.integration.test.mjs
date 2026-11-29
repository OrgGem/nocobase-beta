import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { executeContainer } from '../container.mjs';

const image = process.env.SANDBOX_TEST_IMAGE;
const docker = promisify(execFile);
const run = (language, code, timeoutMs = 30000) =>
  executeContainer({ language, code, input: { values: [1, 2, 3] }, timeoutMs }, { image });

test(
  'Python supports the data/report stack and emits real Office, PDF and chart files',
  { skip: !image, timeout: 60000 },
  async () => {
    const result = await run(
      'python',
      `import io
import pandas as pd
from docx import Document
from openpyxl import Workbook
from reportlab.pdfgen import canvas
import matplotlib.pyplot as plt
from nb import emit_file
result = {"total": int(pd.Series(input["values"]).sum())}
doc = Document()
doc.add_paragraph("Sandbox report")
data = io.BytesIO()
doc.save(data)
emit_file("report.docx", data.getvalue())
book = Workbook()
book.active.append(["total", result["total"]])
data = io.BytesIO()
book.save(data)
emit_file("report.xlsx", data.getvalue())
data = io.BytesIO()
pdf = canvas.Canvas(data)
pdf.drawString(20, 20, "Sandbox report")
pdf.save()
emit_file("report.pdf", data.getvalue())
fig, ax = plt.subplots()
ax.plot(input["values"])
data = io.BytesIO()
fig.savefig(data, format="png")
emit_file("chart.png", data.getvalue())
print("python-ok")`,
    );
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.result.total, 6);
    assert.equal(result.files.length, 4);
    for (const file of result.files) assert(Buffer.from(file.base64, 'base64').length > 1000);
  },
);

test('Node.js supports npm packages and async file generation', { skip: !image, timeout: 30000 }, async () => {
  const result = await run(
    'nodejs',
    `const ExcelJS = require('exceljs');
const { Document, Paragraph, Packer } = require('docx');
const book = new ExcelJS.Workbook();
book.addWorksheet('Report').addRow(['total', 6]);
emit_file('report.xlsx', await book.xlsx.writeBuffer());
const doc = new Document({ sections: [{ children: [new Paragraph('Sandbox report')] }] });
emit_file('report.docx', await Packer.toBuffer(doc));
result = { total: input.values.reduce((a, b) => a + b, 0), node: process.versions.node };
console.log('node-ok');`,
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.result.total, 6);
  assert.equal(result.files.length, 2);
});

test(
  'guest has non-root identity, read-only root, no capabilities or network',
  { skip: !image, timeout: 30000 },
  async () => {
    const result = await run(
      'python',
      `import os, socket
result = {"uid": os.geteuid(), "token": os.environ.get("SANDBOX_TOKEN")}
try:
    open("/etc/sandbox-test", "w").write("no")
    result["readonly"] = False
except OSError:
    result["readonly"] = True
try:
    socket.create_connection(("1.1.1.1", 443), timeout=0.2)
    result["network"] = True
except OSError:
    result["network"] = False
result["caps"] = [line.strip() for line in open("/proc/self/status") if line.startswith("CapEff:")][0].split()[1]`,
    );
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.result, {
      uid: 65532,
      token: null,
      readonly: true,
      network: false,
      caps: '0000000000000000',
    });
  },
);

test('timeouts stop guest code and reject output symlinks', { skip: !image, timeout: 30000 }, async () => {
  const timed = await run('python', 'while True: pass', 300);
  assert.equal(timed.ok, false);
  assert.match(timed.error, /timed out/);
  const link = await run('python', 'import os\nos.symlink("/etc/passwd", "/tmp/job/output/leak.txt")');
  assert.equal(link.ok, false);
  assert.equal(link.files.length, 0);
});

test('cancellation removes the active container', { skip: !image, timeout: 30000 }, async () => {
  const ids = async () =>
    (await docker('docker', ['ps', '-aq', '--filter', 'label=nocobase.ai-sandbox=true'])).stdout.trim();
  const before = await ids();
  const controller = new AbortController();
  const pending = executeContainer(
    { language: 'nodejs', code: 'while (true) {}', input: null, timeoutMs: 30000 },
    { image, signal: controller.signal },
  );
  const timer = setTimeout(() => controller.abort(), 1000);
  try {
    await assert.rejects(pending);
  } finally {
    clearTimeout(timer);
  }
  assert.equal(await ids(), before);
});
