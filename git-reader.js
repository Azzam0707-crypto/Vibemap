const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// The scanned folder is untrusted: its git config, hooks and files must never choose a program to run.
// Windows looks in the working directory first, so resolve git from PATH only.
function findGit() {
  const name = process.platform === 'win32' ? 'git.exe' : 'git';
  for (const dir of String(process.env.PATH || process.env.Path || '').split(path.delimiter)) {
    if (path.isAbsolute(dir) && fs.existsSync(path.join(dir, name))) return path.join(dir, name);
  }
  return null;
}
const GIT = findGit();

function run(cwd, args, overrides) {
  // Environment form instead of -c: it also works for names that contain "=".
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_COUNT: String(overrides.length) };
  overrides.forEach(([key, value], i) => {
    env['GIT_CONFIG_KEY_' + i] = key;
    env['GIT_CONFIG_VALUE_' + i] = value;
  });
  return new Promise((resolve, reject) => {
    if (!GIT) return reject(new Error('git not found on PATH'));
    execFile(GIT, args, { cwd, env, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

const SAFE = [
  ['core.fsmonitor', 'false'],
  ['core.hooksPath', require('os').devNull],
  ['protocol.ext.allow', 'never'],
];

// Turn off filters defined by the repo itself. The user's own global filters (e.g. Git LFS) stay.
async function filterOverrides(cwd) {
  const fields = (await run(cwd, ['config', '--list', '--show-scope', '--name-only', '--includes', '-z'], SAFE)).split('\0');
  const names = new Set();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] !== 'local' && fields[i] !== 'worktree') continue;
    const m = fields[i + 1].match(/^filter\.([\s\S]+)\.(clean|smudge|process|required)$/);
    if (m) names.add(m[1]);
  }
  return [...names].flatMap((n) => [['filter.' + n + '.clean', ''], ['filter.' + n + '.smudge', ''], ['filter.' + n + '.process', ''], ['filter.' + n + '.required', 'false']]);
}

async function git(cwd, args) {
  return run(cwd, args, [...SAFE, ...(await filterOverrides(cwd))]);
}

async function readGitChanges(root) {
  if (!fs.existsSync(path.join(root, '.git'))) return [];
  const [porcelain, diff] = await Promise.all([
    git(root, ['status', '--porcelain', '-uall', '--ignore-submodules=all']),
    git(root, ['diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', 'HEAD', '--']).catch(() => '')
  ]);
  const status = {};
  for (const line of porcelain.split('\n')) {
    if (!line.trim()) continue;
    const x = line[0];
    const y = line[1];
    const p = line.slice(3).trim().replace(/^"|"$/g, '');
    const code = (x === ' ' ? y : x);
    status[p] = (code === 'A' || code === '?') ? 'added' : code === 'D' ? 'deleted' : code === 'R' ? 'renamed' : 'modified';
  }
  if (!diff.trim()) return Object.entries(status).map(([filePath, changeType]) => ({ filePath, changeType, diffText: '', linesAdded: 0, linesRemoved: 0 }));
  const out = [];
  const hunks = diff.split(/^diff --git /m).filter(Boolean);
  for (const h of hunks) {
    const m = h.match(/^a\/(.+?) b\/(.+?)$/m);
    if (!m) continue;
    const filePath = m[2].replace(/^"|"$/g, '');
    const lines = h.split('\n');
    let linesAdded = 0;
    let linesRemoved = 0;
    for (const l of lines) {
      if (l.startsWith('+++') || l.startsWith('---')) continue;
      if (l.startsWith('+')) linesAdded++;
      else if (l.startsWith('-')) linesRemoved++;
    }
    let changeType = status[filePath];
    if (!changeType) {
      const isNew = /^new file mode/m.test(h);
      const isDel = /^deleted file mode/m.test(h);
      changeType = isNew ? 'added' : isDel ? 'deleted' : 'modified';
    }
    out.push({ filePath, changeType, diffText: 'diff --git ' + h, linesAdded, linesRemoved });
  }
  for (const [filePath, changeType] of Object.entries(status)) {
    if (!out.some((c) => c.filePath === filePath)) {
      out.push({ filePath, changeType, diffText: '', linesAdded: 0, linesRemoved: 0 });
    }
  }
  return out;
}

async function isGitRepo(root) {
  try {
    return (await git(root, ['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
  } catch {
    return false;
  }
}

async function readHeadFile(root, relPath) {
  try {
    return await git(root, ['show', 'HEAD:./' + relPath]);
  } catch {
    return '';
  }
}

module.exports = { readGitChanges, isGitRepo, readHeadFile };
