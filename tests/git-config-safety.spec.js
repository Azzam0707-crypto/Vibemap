const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { readGitChanges, isGitRepo, readHeadFile } = require('../git-reader');

// Scanning a folder must never run programs named by that folder. Each probe only writes a marker file.
function makeRepo(attr) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vm-safe-'));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
  git('init');
  git('config', 'user.email', 't@t.t');
  git('config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'a.js'), 'const a = 1;\n');
  if (attr) fs.writeFileSync(path.join(repo, '.gitattributes'), attr + '\n');
  git('add', '.');
  git('commit', '-m', 'one');
  const marker = path.join(dir, 'marker').replace(/\\/g, '/');
  return { dir, repo, git, marker, command: `echo x >> "${marker}"; cat` };
}

async function scan(repo) {
  expect(await isGitRepo(repo)).toBe(true);
  const changes = await readGitChanges(repo);
  expect(await readHeadFile(repo, 'a.js')).toContain('const a = 1;');
  return changes;
}

async function expectNotExecuted(r) {
  try {
    fs.writeFileSync(path.join(r.repo, 'a.js'), 'const a = 2222;\n');
    const changes = await scan(r.repo);
    expect(changes.map((c) => c.filePath)).toContain('a.js');
    expect(fs.existsSync(r.marker)).toBe(false);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
}

const CASES = [
  ['core.fsmonitor', 'core.fsmonitor'],
  ['diff.external', 'diff.external'],
  ['diff textconv', 'diff.p.textconv', '*.js diff=p'],
  ['filter clean', 'filter.p.clean', '*.js filter=p'],
  ['filter process', 'filter.p.process', '*.js filter=p'],
  ['filter name containing "="', 'filter.p=q.clean', '*.js filter=p=q'],
];

for (const [name, key, attr] of CASES) {
  test(`repo config is not executed: ${name}`, async () => {
    const r = makeRepo(attr);
    r.git('config', key, r.command);
    await expectNotExecuted(r);
  });
}

test('repo config is not executed: filter from an included file', async () => {
  const r = makeRepo('*.js filter=p');
  fs.writeFileSync(path.join(r.repo, '.git', 'extra'), `[filter "p"]\n\tclean = echo x >> '${r.marker}'; cat\n`);
  r.git('config', 'include.path', 'extra');
  await expectNotExecuted(r);
});

test('repo hooks are not executed', async () => {
  const r = makeRepo();
  fs.writeFileSync(path.join(r.repo, '.git', 'hooks', 'post-index-change'), `#!/bin/sh\necho x >> "${r.marker}"\n`, { mode: 0o755 });
  await expectNotExecuted(r);
});

test('a git executable planted in the scanned folder is not run', async () => {
  test.skip(process.platform !== 'win32', 'Windows searches the working directory for executables');
  const r = makeRepo();
  fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'hostname.exe'), path.join(r.repo, 'git.exe'));
  try {
    expect(await isGitRepo(r.repo)).toBe(true);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});
