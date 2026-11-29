const fs = require('node:fs');
const request = JSON.parse(fs.readFileSync('/tmp/job/request.json', 'utf8'));
global.emit_file = (name, content) => {
  if (typeof name !== 'string' || !/^[\w][\w. -]{0,99}$/.test(name) || name.includes('..'))
    throw new Error('Invalid sandbox file');
  const bytes = Buffer.from(content);
  if (bytes.length > 1000000) throw new Error('Sandbox file is too large');
  fs.writeFileSync(`/tmp/job/output/${name}`, bytes, { flag: 'wx' });
};
async function main() {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const execute = new AsyncFunction('input', 'require', `let result = null;\n${request.code}\nreturn result;`);
  const result = await execute(request.input, require);
  const serialized = JSON.stringify(result ?? null);
  if (serialized.length > 64000) throw new Error('Sandbox result is too large');
  fs.writeFileSync('/tmp/job/result.json', serialized);
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
