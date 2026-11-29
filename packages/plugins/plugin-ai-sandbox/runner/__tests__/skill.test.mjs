import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSkillJob } from '../skill-protocol.mjs';
import { createRunner } from '../server.mjs';
import { executeContainer } from '../container.mjs';

const job = { language: 'python', code: 'print(1)', inputArgs: {}, files: [], timeoutSeconds: 10, maxOutputSizeMb: 10 };
const image = process.env.SANDBOX_TEST_IMAGE;
test('legacy protocol rejects traversal, Windows paths, duplicate paths and unbounded limits', () => {
  for (const name of ['../secret', '/absolute', 'a/../b', 'a\\b', 'C:/x', 'CON.txt', 'a:ads', 'a\0x']) {
    assert.throws(() => validateSkillJob({ ...job, files: [{ name, base64: '' }] }));
  }
  assert.throws(() =>
    validateSkillJob({
      ...job,
      files: [
        { name: 'a', base64: '' },
        { name: 'A', base64: '' },
      ],
    }),
  );
  assert.throws(() => validateSkillJob({ ...job, timeoutSeconds: 601 }));
  assert.throws(() => validateSkillJob({ ...job, maxOutputSizeMb: 51 }));
  const result = validateSkillJob({
    ...job,
    image: 'guest-controlled',
    files: [{ name: 'scripts/report.py', base64: 'eA==' }],
  });
  assert.equal(result.mode, 'skill');
  assert.equal(result.image, undefined);
});

test('authenticated skill route preserves the separate protocol', async () => {
  const token = 'test-token-for-skill-route-1234567890';
  const { server } = createRunner({
    token,
    execute: async (request) => {
      assert.equal(request.mode, 'skill');
      assert.deepEqual(request.inputArgs, { title: 'Tiếng Việt' });
      return { success: true, stdout: 'ok', stderr: '', files: [], durationMs: 1 };
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/v1/skill`;
  try {
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401);
    const response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...job, inputArgs: { title: 'Tiếng Việt' } }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).stdout, 'ok');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test(
  'legacy Python package supports imports, JSON inputs and nested generated files',
  { skip: !image, timeout: 30000 },
  async () => {
    const request = validateSkillJob({
      ...job,
      inputArgs: { title: 'Việt Nam' },
      files: [{ name: 'scripts/helper.py', base64: Buffer.from('VALUE = 42').toString('base64') }],
      code: `import json, os
from helper import VALUE
from docx import Document
data = json.load(open(os.environ['SKILL_INPUT_FILE']))
doc = Document()
doc.add_paragraph(data['title'])
doc.save(os.environ['OUTPUT_DIR'] + '/report.docx')
os.makedirs(os.environ['OUTPUT_DIR'] + '/generated')
open(os.environ['OUTPUT_DIR'] + '/generated/main.py', 'w').write('print(42)')
print(VALUE, data['title'])`,
    });
    const result = await executeContainer(request, { image });
    assert.equal(result.success, true, JSON.stringify(result));
    assert.match(result.stdout, /42 Việt Nam/);
    assert.equal(result.files.length, 2);
  },
);

test(
  'legacy Node package resolves CommonJS helpers and curated npm modules',
  { skip: !image, timeout: 30000 },
  async () => {
    const request = validateSkillJob({
      ...job,
      language: 'node',
      files: [{ name: 'helper.cjs', base64: Buffer.from('module.exports = 42').toString('base64') }],
      code: `const fs = require('fs');
const ExcelJS = require('exceljs');
console.log(require('./helper.cjs'), typeof ExcelJS.Workbook);
fs.writeFileSync(process.env.OUTPUT_DIR + '/result.json', JSON.stringify(JSON.parse(fs.readFileSync(process.env.SKILL_INPUT_FILE, 'utf8'))));`,
    });
    const result = await executeContainer(request, { image });
    assert.equal(result.success, true, JSON.stringify(result));
    assert.match(result.stdout, /42 function/);
    assert.equal(result.files[0].name, 'result.json');
  },
);

test('legacy runtime stops infinite loops and refuses output symlinks', { skip: !image, timeout: 30000 }, async () => {
  const timeout = await executeContainer(validateSkillJob({ ...job, timeoutSeconds: 0.2, code: 'while True: pass' }), {
    image,
  });
  assert.equal(timeout.success, false);
  assert.equal(timeout.timedOut, true);
  const links = await executeContainer(
    validateSkillJob({
      ...job,
      code: `import os
os.symlink('/etc/passwd', os.environ['OUTPUT_DIR'] + '/leak')`,
    }),
    { image },
  );
  assert.equal(links.success, false);
  assert.deepEqual(links.files, []);
});

test(
  'runtime includes the previous Skill Hub default dependency whitelist',
  { skip: !image, timeout: 60000 },
  async () => {
    const python = await executeContainer(
      validateSkillJob({
        ...job,
        code: `import docx, openpyxl, pandas, matplotlib, PIL, reportlab, jinja2, yaml, tabulate, xlsxwriter, pptx
print('python-whitelist-ok')`,
      }),
      { image },
    );
    assert.equal(python.success, true, JSON.stringify(python));
    const node = await executeContainer(
      validateSkillJob({
        ...job,
        language: 'node',
        code: `const fs = require('fs');
const xlsx = require('xlsx');
const {parse} = require('csv-parse/sync');
const archiver = require('archiver');
const sharp = require('sharp');
const _ = require('lodash');
const dayjs = require('dayjs');
const PDFDocument = require('pdfkit');
require('docx');
async function main() {
  if (_.sum(parse('1,2')[0].map(Number)) !== 3) throw Error('csv');
  if (!dayjs('2026-01-01').isValid()) throw Error('date');
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([[1,2]]), 'Data');
  xlsx.writeFile(workbook, process.env.OUTPUT_DIR + '/data.xlsx');
  await sharp({create:{width:2,height:2,channels:3,background:'red'}}).png().toFile(process.env.OUTPUT_DIR + '/image.png');
  const output = fs.createWriteStream(process.env.OUTPUT_DIR + '/package.zip');
  const archive = archiver('zip');
  archive.pipe(output);
  archive.directory(process.env.SKILL_DIR, false);
  await archive.finalize();
  console.log('node-whitelist-ok');
}
main().catch(error => { console.error(error); process.exitCode = 1; });`,
      }),
      { image },
    );
    assert.equal(node.success, true, JSON.stringify(node));
    assert.match(node.stdout, /node-whitelist-ok/);
    assert.equal(node.files.length, 3);
  },
);
