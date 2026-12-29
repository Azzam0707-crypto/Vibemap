const fs = require('fs');
const path = require('path');
const { scanFolder } = require('./scanner');
const { readGitChanges, isGitRepo, readHeadFile } = require('./git-reader');
const { parseCodeChange } = require('./parser');
const { extractRefs } = require('./refs');
const { generateDiagram } = require('./diagram');
const { summarize, isSecretFile, MAX_DETAIL_FILES, MAX_EXCERPT_CHARS, rankFiles } = require('./summarizer');

const TEXT_EXT = /\.(js|jsx|ts|tsx|mjs|cjs|py|rb|go|java|kt|cs|c|h|cpp|rs|php|html?|css|scss|json|md|txt|yml|yaml|toml|ini|sh|vue|svelte)$/i;
const MAX_RAW_CONTEXT_CHARS = 22000;
const README_RE = /^readme(\.(md|txt|markdown|rst))?$/i;

async function collectContext(root, files, changes, parsedChanges) {
  const byPath = new Map(files.map((f) => [f.filePath, f]));
  const candidates = rankFiles(files.map((f) => f.filePath), changes, parsedChanges)
    .filter((p) => !isSecretFile(p) && TEXT_EXT.test(byPath.get(p).fileExt));
  const readmeEntry = files
    .filter((f) => !isSecretFile(f.filePath) && README_RE.test(f.filePath.split('/').pop()))
    .sort((a, b) => a.depth - b.depth)[0];
  const read = (p) => fs.promises.readFile(path.join(root, ...p.split('/')), 'utf8').catch(() => '');
  const readme = readmeEntry ? await read(readmeEntry.filePath) : '';
  const excerpts = {};
  let total = 0;
  let count = 0;
  for (const p of candidates) {
    if (readmeEntry && p === readmeEntry.filePath) continue;
    if (count >= MAX_DETAIL_FILES || total >= MAX_RAW_CONTEXT_CHARS) break;
    const text = await read(p);
    if (!text) continue;
    const piece = text.slice(0, MAX_EXCERPT_CHARS);
    excerpts[p] = piece;
    total += piece.length;
    count++;
  }
  return { readme, excerpts };
}

async function analyzeFolder(root, providerConfig, onProgress) {
  const prog = onProgress || (() => {});
  const entries = await scanFolder(root);
  const files = entries.filter((e) => e.entryType === 'file');
  if (files.length === 0) return { status: 'empty' };
  prog({ stage: 'scanning', files: files.length });
  if (!providerConfig) return { status: 'ai-error', error: 'no provider configured' };
  const changes = await readGitChanges(root);
  const inGit = await isGitRepo(root);
  const parsed = [];
  const extraRefs = {};
  for (const f of files) {
    if (/\.(html?|css|json)$/i.test(f.fileExt) || f.filePath.split('/').pop().toLowerCase() === 'package.json') {
      try {
        const text = await fs.promises.readFile(path.join(root, ...f.filePath.split('/')), 'utf8');
        const refs = extractRefs(f.filePath, text);
        if (refs.length > 0) extraRefs[f.filePath] = refs;
      } catch { /* unreadable: no refs */ }
    }
    if (!/\.(jsx?|tsx?)$/.test(f.fileExt)) continue;
    const change = changes.find((c) => c.filePath === f.filePath);
    // oldSrc comes from HEAD relative to the scanned folder, so a subfolder of a repo still diffs correctly.
    let oldSrc = '';
    if (inGit && (!change || change.changeType !== 'added')) {
      oldSrc = await readHeadFile(root, f.filePath);
    }
    let newSrc = '';
    try {
      newSrc = await fs.promises.readFile(path.join(root, ...f.filePath.split('/')), 'utf8');
    } catch {
      continue;
    }
    parsed.push(parseCodeChange(f.filePath, oldSrc, newSrc));
  }
  prog({ stage: 'analyzing', files: files.length });
  prog({ stage: 'summarizing', files: files.length });
  const context = await collectContext(root, files, changes, parsed);
  const summary = await summarize(entries, changes, parsed, providerConfig, undefined, context);
  if (!summary.ok) return { status: 'ai-error', error: summary.error, entries, changes };
  prog({ stage: 'mapping', files: files.length });
  const diagram = generateDiagram(entries, parsed, changes, extraRefs);
  const excludedSecrets = files.map((f) => f.filePath).filter(isSecretFile);
  return { status: 'ok', entries, changes, diagram, summary, excludedSecrets };
}

module.exports = { analyzeFolder };
