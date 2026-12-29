const { test, expect } = require('@playwright/test');
const { summarize } = require('../summarizer');

const file = (filePath) => ({ filePath, entryType: 'file', fileExt: '.js', sizeBytes: 10, depth: 2 });

async function run(entries, changes, parsed, context) {
  let prompt = '';
  const fetchImpl = async (url, opts) => {
    prompt = JSON.parse(opts.body).messages[0].content;
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ overallSummary: 'x', fileSummaries: [] }) } }] }) };
  };
  const r = await summarize(entries, changes, parsed,
    { type: 'cloud', endpoint: 'https://api.test.com/v1', apiKey: 'k', model: 'm' }, fetchImpl, context);
  expect(r.ok).toBe(true);
  return prompt;
}

test('prompt includes README text and file excerpts', async () => {
  const entries = [file('src/app.js'), file('src/util.js'), file('README.md')];
  const changes = [{ filePath: 'src/app.js', changeType: 'modified', diffText: '+x', linesAdded: 1, linesRemoved: 0 }];
  const parsed = [{ filePath: 'src/app.js', functionsAdded: [], functionsRemoved: [], functionsModified: [], importsChanged: [] }];
  const prompt = await run(entries, changes, parsed, {
    readme: '# VibeMap\nThis app draws a dependency map.',
    excerpts: {
      'src/app.js': 'export function boot() { return "APP_BODY_MARKER"; }',
      'src/util.js': 'export function help() { return "UTIL_BODY_MARKER"; }',
    },
  });
  expect(prompt).toContain('This app draws a dependency map.');
  expect(prompt).toContain('APP_BODY_MARKER');
  expect(prompt).toContain('UTIL_BODY_MARKER');
});

test('prompt context stays within a fixed budget and prioritises changed and entry files', async () => {
  const entries = [];
  const changes = [];
  const parsed = [];
  const excerpts = {};
  for (let i = 0; i < 40; i++) {
    const fp = 'src/zfile' + i + '.js';
    entries.push(file(fp));
    excerpts[fp] = 'BODY_' + i + '_' + 'x'.repeat(4000) + '_TAIL_' + i;
  }
  entries.push(file('src/index.js'));
  excerpts['src/index.js'] = 'ENTRY_BODY_MARKER';
  changes.push({ filePath: 'src/zfile39.js', changeType: 'modified', diffText: '+y', linesAdded: 1, linesRemoved: 0 });
  parsed.push({ filePath: 'src/zfile39.js', functionsAdded: [], functionsRemoved: [], functionsModified: [], importsChanged: [] });
  excerpts['src/zfile39.js'] = 'CHANGED_BODY_MARKER_' + 'x'.repeat(4000) + '_TAIL_39';

  const prompt = await run(entries, changes, parsed, { readme: 'README_BODY', excerpts });
  expect(prompt).toContain('CHANGED_BODY_MARKER');
  expect(prompt).toContain('ENTRY_BODY_MARKER');
  expect(prompt).not.toContain('_TAIL_39');
  const excerptCount = (prompt.match(/"excerpt":"[^"]+"/g) || []).length;
  expect(excerptCount).toBeGreaterThanOrEqual(12);
  expect(prompt).toContain('BODY_10_');
  expect(prompt.length).toBeLessThan(60000);
});
