const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const { analyzeFolder } = require('../analyze');
const { parseCodeChange } = require('../parser');

const PROVIDER = { type: 'cloud', endpoint: 'https://stub.test/v1', apiKey: 'k', model: 'm' };

function git(cwd, cmd) {
  execSync(`git ${cmd}`, { cwd, stdio: 'ignore' });
}

async function withStubbedFetch(fn) {
  const orig = globalThis.fetch;
  let prompt = '';
  globalThis.fetch = async (url, opts) => {
    prompt = JSON.parse(opts.body).messages[0].content;
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ overallSummary: 'x', fileSummaries: [] }) } }] }) };
  };
  try {
    const result = await fn();
    return { result, prompt };
  } finally {
    globalThis.fetch = orig;
  }
}

const edgeKeys = (d) => d.edges.map((e) => e.from + '->' + e.to);

test('dirty tree: all JS files parsed, old source read from HEAD, edges kept', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibemap-dirty-'));
  try {
    git(tmp, 'init');
    git(tmp, 'config user.email t@t.t');
    git(tmp, 'config user.name t');
    fs.writeFileSync(path.join(tmp, 'a.js'), "import { b } from './b';\nexport function a() { return b(); }\n");
    fs.writeFileSync(path.join(tmp, 'b.js'), 'export function b() { return 1; }\n');
    fs.writeFileSync(path.join(tmp, 'c.js'), "import { b } from './b';\nexport function c() { return b(); }\n");
    git(tmp, 'add .');
    git(tmp, 'commit -m one');
    // uncommitted edit: add a function, keep the import
    fs.writeFileSync(path.join(tmp, 'a.js'), "import { b } from './b';\nexport function a() { return b(); }\nexport function extra() { return 2; }\n");
    fs.writeFileSync(path.join(tmp, 'd.js'), "import { b } from './b';\nexport function d() { return b(); }\n");

    const { result, prompt } = await withStubbedFetch(() => analyzeFolder(tmp, PROVIDER));
    expect(result.status).toBe('ok');
    const keys = edgeKeys(result.diagram);
    expect(keys).toContain('a.js->b.js');
    expect(keys).toContain('c.js->b.js');
    expect(keys).toContain('d.js->b.js');
    expect(prompt).toContain('"functionsAdded":["extra"]');
    expect(prompt).not.toContain('"functionsAdded":["a","extra"]');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('subfolder of repo: old source read via git show HEAD relative to scanned folder', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibemap-sub-'));
  try {
    git(tmp, 'init');
    git(tmp, 'config user.email t@t.t');
    git(tmp, 'config user.name t');
    fs.mkdirSync(path.join(tmp, 'sub'));
    fs.writeFileSync(path.join(tmp, 'sub/main.js'), "import { u } from './util';\nexport function main() { return u(); }\n");
    fs.writeFileSync(path.join(tmp, 'sub/util.js'), 'export function u() { return 1; }\n');
    git(tmp, 'add .');
    git(tmp, 'commit -m one');
    fs.writeFileSync(path.join(tmp, 'sub/main.js'), "import { u } from './util';\nexport function main() { return u(); }\nexport function extra2() { return 2; }\n");

    const { result, prompt } = await withStubbedFetch(() => analyzeFolder(path.join(tmp, 'sub'), PROVIDER));
    expect(result.status).toBe('ok');
    expect(edgeKeys(result.diagram)).toContain('main.js->util.js');
    expect(prompt).toContain('"functionsAdded":["extra2"]');
    expect(prompt).not.toContain('"functionsAdded":["main","extra2"]');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('non-git folder: old source empty, edges still built from current imports', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibemap-plain-'));
  try {
    fs.writeFileSync(path.join(tmp, 'x.js'), "import { y } from './y';\nexport function x() { return y(); }\n");
    fs.writeFileSync(path.join(tmp, 'y.js'), 'export function y() { return 1; }\n');
    const { result } = await withStubbedFetch(() => analyzeFolder(tmp, PROVIDER));
    expect(result.status).toBe('ok');
    expect(edgeKeys(result.diagram)).toContain('x.js->y.js');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('unparseable old source keeps current imports and marks function changes unknown', () => {
  const p = parseCodeChange('src/x.js', 'function broken( {', "import { z } from './z';\nfunction used() {}\n");
  expect(p.importsChanged).toContain('./z');
  expect(p.functionsAdded).toEqual([]);
  expect(p.functionsUnknown).toBe(true);
});

test('analyze reports excluded secret-like files by name only and never sends them', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vibemap-secret-list-'));
  try {
    fs.mkdirSync(path.join(tmp, 'certs'));
    fs.writeFileSync(path.join(tmp, '.env.local'), 'OPENAI_API_KEY=fakeEnvValue999\n');
    fs.writeFileSync(path.join(tmp, 'certs', 'server.pem'), '-----BEGIN RSA PRIVATE KEY-----\nfakeKeyBody999\n-----END RSA PRIVATE KEY-----\n');
    fs.writeFileSync(path.join(tmp, 'credentials.json'), '{"token":"fakeCredValue999"}\n');
    fs.writeFileSync(path.join(tmp, 'app.js'), 'export function app() { return 1; }\n');
    const { result, prompt } = await withStubbedFetch(() => analyzeFolder(tmp, PROVIDER));
    expect(result.status).toBe('ok');
    expect(result.excludedSecrets.slice().sort()).toEqual(['.env.local', 'certs/server.pem', 'credentials.json']);
    for (const s of ['fakeEnvValue999', 'fakeKeyBody999', 'fakeCredValue999']) expect(prompt).not.toContain(s);
    for (const p of ['.env.local', 'server.pem', 'credentials.json']) expect(prompt).not.toContain(p);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
