const MAX_DETAIL_FILES = 60;
const MAX_DIFF_CHARS = 1500;
const MAX_README_CHARS = 1500;
const MAX_EXCERPT_CHARS = 1200;
const MAX_CONTEXT_CHARS = 20000;

const ENTRY_BASENAMES = new Set(['index.js', 'index.jsx', 'index.ts', 'index.tsx', 'main.js', 'main.jsx', 'main.ts', 'main.tsx', 'app.js', 'app.jsx', 'app.ts', 'app.tsx', 'server.js', 'app.py', 'main.py', 'server.py']);

// Env files, private keys, certificates and credential files never go to the AI provider.
const SECRET_FILE = /(^|\/)(\.env[^/]*|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*\.(pem|key|crt|cer|p12|pfx|der|jks|keystore|ppk|p8|asc)|credentials(\.[^/]*)?|secrets?(\.[^/]*)?|\.netrc|\.npmrc|\.pypirc|\.htpasswd|\.git-credentials|service-account[^/]*\.json)$/i;

const SECRET_KEY = 'api[_-]?key|secret|password|passwd|pwd|token|access[_-]?key|credential';
const KEY_ASSIGN = '(["\\\']?)([A-Za-z0-9_.-]*(?:' + SECRET_KEY + ')[A-Za-z0-9_.-]*)\\1(\\s*[:=]\\s*)';
const QUOTED_ASSIGN = new RegExp(KEY_ASSIGN + '(["\'])([^"\'\\n]*)\\4', 'gi');
const BARE_ASSIGN = new RegExp(KEY_ASSIGN + '([^\\s"\',;)]+)', 'gi');

const REDACTIONS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED PRIVATE KEY]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,})/g, '[REDACTED]'],
  [/\bAKIA[0-9A-Z]{12,}\b/g, '[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, '[REDACTED]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED]'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+\/-]{8,}/gi, '$1[REDACTED]'],
  [/\b([a-z][a-z0-9+.-]*:\/\/[^:/@\s]+:)([^@\s/]+)(@)/gi, '$1[REDACTED]$3'],
];

const CODE_REF = /^[A-Za-z_$][\w$]*(\(|(\.[A-Za-z_$][\w$]*)+$)/;

function isSecretFile(filePath) {
  return SECRET_FILE.test(String(filePath || ''));
}

function redact(text) {
  let s = String(text || '');
  for (const [re, rep] of REDACTIONS) s = s.replace(re, rep);
  // password/quoted value with spaces, JSON/YAML quoted keys, prefixed/suffixed variable names
  s = s.replace(QUOTED_ASSIGN, (m, q1, key, sep, q2) => q1 + key + q1 + sep + q2 + '[REDACTED]' + q2);
  s = s.replace(BARE_ASSIGN, (m, q1, key, sep, val) => (val.length < 4 || CODE_REF.test(val) ? m : q1 + key + q1 + sep + '[REDACTED]'));
  return s;
}

function baseName(f) {
  return String(f).split('/').pop().toLowerCase();
}

function rankFiles(allFiles, changes, parsedChanges) {
  const byChange = new Set((changes || []).map((c) => c.filePath));
  const degree = new Map(allFiles.map((f) => [f, 0]));
  for (const p of parsedChanges || []) {
    for (const spec of p.imports || p.importsChanged || []) {
      const s = String(spec).replace(/^(\.\.?\/)+/, '').split('/').pop();
      const hit = allFiles.find((f) => f === spec || f.split('/').pop() === s);
      if (hit) {
        degree.set(p.filePath, (degree.get(p.filePath) || 0) + 1);
        degree.set(hit, (degree.get(hit) || 0) + 1);
      }
    }
  }
  const priority = (f) => (byChange.has(f) ? 2 : 0) + (ENTRY_BASENAMES.has(baseName(f)) ? 1 : 0);
  return [...allFiles].sort((a, b) => priority(b) - priority(a) || (degree.get(b) || 0) - (degree.get(a) || 0));
}

function buildPrompt(entries, changes, parsedChanges, context = {}) {
  const allFiles = (entries || []).filter((e) => e.entryType === 'file').map((e) => e.filePath).filter((f) => !isSecretFile(f));
  const byChange = new Map((changes || []).map((c) => [c.filePath, c]));
  const byParsed = new Map((parsedChanges || []).map((p) => [p.filePath, p]));
  const ranked = rankFiles(allFiles, changes, parsedChanges);
  const detailed = ranked.slice(0, MAX_DETAIL_FILES);
  const rest = ranked.slice(MAX_DETAIL_FILES);
  const readme = redact(String(context.readme || '')).slice(0, MAX_README_CHARS);
  const excerpts = context.excerpts || {};
  let budget = MAX_CONTEXT_CHARS - readme.length;
  const detail = detailed.map((f) => {
    const c = byChange.get(f) || {};
    const p = byParsed.get(f) || {};
    let diff = redact(typeof c.diffText === 'string' ? c.diffText : '');
    if (diff.length > MAX_DIFF_CHARS) diff = diff.slice(0, MAX_DIFF_CHARS) + '\n...[truncated]';
    const raw = excerpts instanceof Map ? excerpts.get(f) : excerpts[f];
    let excerpt = '';
    if (typeof raw === 'string' && raw && budget > 0) {
      const piece = redact(raw).slice(0, Math.min(MAX_EXCERPT_CHARS, budget));
      excerpt = piece;
      budget -= piece.length;
    }
    return {
      filePath: f,
      changeType: c.changeType || 'unchanged',
      diffText: diff,
      excerpt,
      functionsAdded: p.functionsAdded || [],
      functionsRemoved: p.functionsRemoved || [],
      functionsModified: p.functionsModified || [],
      importsChanged: p.importsChanged || [],
      ...(p.functionsUnknown ? { functionsUnknown: true } : {}),
    };
  });
  let prompt = 'Explain this project in plain language for a non-technical person. Reply with JSON only: {"overallSummary": "...", "fileSummaries": [{"filePath": "...", "summary": "..."}]}.\n';
  if (readme) prompt += 'README (truncated to ' + MAX_README_CHARS + ' chars): ' + readme + '\n';
  prompt += 'Files in detail (' + detailed.length + ' most relevant): ' + JSON.stringify(detail) + '\n';
  if (rest.length > 0) {
    prompt += 'Other files, name only (' + rest.length + ' more files not detailed): ' + JSON.stringify(rest) + '\n';
  }
  return prompt;
}

function toSummary(obj) {
  if (!obj || typeof obj.overallSummary !== 'string' || !Array.isArray(obj.fileSummaries)) return null;
  return {
    ok: true,
    overallSummary: obj.overallSummary,
    fileSummaries: obj.fileSummaries.map((f) => ({ filePath: String(f.filePath), summary: String(f.summary) })),
  };
}

function parseJsonLoose(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(t);
  } catch {
    const s = t.indexOf('{');
    const e = t.lastIndexOf('}');
    if (s >= 0 && e > s) return JSON.parse(t.slice(s, e + 1));
    throw new Error('unparseable');
  }
}

function err(e) {
  return { ok: false, error: e instanceof Error ? e.message : String(e) };
}

const noSlash = (s) => String(s || '').replace(/\/+$/, '');

async function summarize(entries, changes, parsedChanges, providerConfig, fetchImpl = globalThis.fetch, context = {}) {
  const cfg = providerConfig || {};
  const prompt = buildPrompt(entries, changes, parsedChanges, context);
  const target = cfg.type === 'ollama' ? noSlash(cfg.endpoint) + '/api/chat' : noSlash(cfg.endpoint) + '/chat/completions';
  console.log('summarizer: POST', target, 'model:', cfg.model);
  try {
    if (cfg.type === 'ollama') {
      const res = await fetchImpl(noSlash(cfg.endpoint) + '/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: cfg.model, stream: false, messages: [{ role: 'user', content: prompt }] }),
      });
      if (!res.ok) return { ok: false, error: 'AI request failed with status ' + res.status };
      const data = await res.json();
      const out = toSummary(parseJsonLoose(data.message.content));
      return out || { ok: false, error: 'AI returned an unexpected response' };
    }
    const res = await fetchImpl(noSlash(cfg.endpoint) + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify({ model: cfg.model, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!res.ok) return { ok: false, error: 'AI request failed with status ' + res.status };
    const data = await res.json();
    const out = toSummary(parseJsonLoose(data.choices[0].message.content));
    return out || { ok: false, error: 'AI returned an unexpected response' };
  } catch (e) {
    return err(e);
  }
}

module.exports = { summarize, buildPrompt, redact, isSecretFile, rankFiles, ENTRY_BASENAMES, MAX_DETAIL_FILES, MAX_EXCERPT_CHARS, MAX_README_CHARS, MAX_CONTEXT_CHARS };
