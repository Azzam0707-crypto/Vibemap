const { test, expect } = require('@playwright/test');
const { buildPrompt, summarize, redact, MAX_EXCERPT_CHARS, MAX_DIFF_CHARS, MAX_README_CHARS } = require('../summarizer');

const file = (filePath) => ({ filePath, entryType: 'file', fileExt: '.' + filePath.split('.').pop(), sizeBytes: 10, depth: 1 });

const SK = 'sk-FAKEtestSECRET1234567890abcd';
const GH = 'ghp_FAKEfakeFAKEfake1234567890abcd';
const BEARER = 'FAKEbearerTOKEN987654321';
const PW = 'hunter2-FAKE-pass';
const KEY_BODY = 'FAKEKEYMATERIALxyz123';
const README_KEY = 'README_FAKE_KEY_12345';
const EXCERPT_TOKEN = 'EXCERPT_FAKE_TOKEN_98765';
const ENV_VALUE = 'ENV_FAKE_VALUE_should_never_appear';

const entries = [
  '.env', '.env.local', 'certs/server.pem', 'id_rsa', 'config/credentials.json',
  'src/app.js', 'README.md',
].map(file);

const changes = [
  { filePath: '.env', changeType: 'modified', diffText: '+' + ENV_VALUE + '=1', linesAdded: 1, linesRemoved: 0 },
  { filePath: 'src/app.js', changeType: 'modified', diffText: '+const key = "' + SK + '";\n+const auth = "Bearer ' + BEARER + '";', linesAdded: 2, linesRemoved: 0 },
];
const parsed = [
  { filePath: 'src/app.js', functionsAdded: ['greet'], functionsRemoved: [], functionsModified: [], importsChanged: [] },
];
const context = {
  readme: '# VibeMap demo\napi_key = "' + README_KEY + '"\nline ' + GH,
  excerpts: {
    '.env': 'SECRET=' + ENV_VALUE,
    'id_rsa': '-----BEGIN RSA PRIVATE KEY-----\n' + KEY_BODY + '\n-----END RSA PRIVATE KEY-----',
    'src/app.js': 'export function greet() { return 1; }\nconst token = "' + EXCERPT_TOKEN + '";\nconst aws = "AKIAFAKE1234567890AB";\npassword = "' + PW + '";\n-----BEGIN RSA PRIVATE KEY-----\n' + KEY_BODY + '\n-----END RSA PRIVATE KEY-----\n',
  },
};

function assertNoSecrets(prompt) {
  for (const s of [SK, GH, BEARER, PW, KEY_BODY, README_KEY, EXCERPT_TOKEN, ENV_VALUE, 'AKIAFAKE1234567890AB']) {
    expect(prompt).not.toContain(s);
  }
  for (const p of ['.env', 'server.pem', 'id_rsa', 'credentials.json']) {
    expect(prompt).not.toContain(p);
  }
}

test('buildPrompt excludes secret files and redacts token-like patterns everywhere', () => {
  const prompt = buildPrompt(entries, changes, parsed, context);
  assertNoSecrets(prompt);
  expect(prompt).toContain('src/app.js');
  expect(prompt).toContain('export function greet()');
  expect(prompt).toContain('VibeMap demo');
  expect(prompt).toContain('[REDACTED');
});

test('summarize sends no secret to the provider', async () => {
  let body = '';
  const fetchImpl = async (url, opts) => {
    body = JSON.parse(opts.body).messages[0].content;
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify({ overallSummary: 'x', fileSummaries: [] }) } }] }) };
  };
  const r = await summarize(entries, changes, parsed,
    { type: 'cloud', endpoint: 'https://api.test.com/v1', apiKey: 'sk-x', model: 'm' }, fetchImpl, context);
  expect(r.ok).toBe(true);
  expect(body.length).toBeGreaterThan(0);
  assertNoSecrets(body);
});

const LEAKS = [
  ['prefixed env variable', 'OPENAI_API_KEY=fakevalue123456', 'fakevalue123456'],
  ['quoted DB password', 'DB_PASSWORD="fakepass123"', 'fakepass123'],
  ['JWT secret', 'JWT_SECRET=fakesecret999', 'fakesecret999'],
  ['JSON quoted key', '{"password": "fakejson123"}', 'fakejson123'],
  ['prefixed and suffixed AWS key', 'AWS_SECRET_ACCESS_KEY=fakeaws123456', 'fakeaws123456'],
  ['credentials in URL', 'postgres://user:fakepw123@host/db', 'fakepw123'],
  ['quoted value with spaces', 'password = "fake pass with space"', 'fake pass with space'],
  ['YAML quoted key', '  db_password: "fake yaml pass"', 'fake yaml pass'],
  ['quoted secret value', 'const cfg = { client_secret: "fakclient9876" };', 'fakclient9876'],
];

test('redact catches prefixed keys, quoted keys, URLs and spaces', () => {
  for (const [name, input, secret] of LEAKS) {
    const out = redact(input);
    expect(out, name).not.toContain(secret);
    expect(out, name).toContain('[REDACTED');
  }
});

test('redact keeps ordinary code intact', () => {
  const keep = [
    'const password = getPassword();',
    'function check(password) { return password.length > 0; }',
    'const apiKey = process.env.OPENAI_API_KEY;',
    'if (token === null) return;',
    'const url = "https://example.com/docs";',
    'const timeout = 3000;',
  ];
  for (const line of keep) expect(redact(line)).toBe(line);
});

test('secrets are redacted before truncation in diff, excerpt and README', () => {
  const file = (filePath) => ({ filePath, entryType: 'file', fileExt: '.js', sizeBytes: 10, depth: 1 });
  const entries = [file('src/big.js')];
  const changes = [{ filePath: 'src/big.js', changeType: 'modified', diffText: 'a'.repeat(MAX_DIFF_CHARS - 10) + ' sk-FAKEboundarySECRET9999', linesAdded: 1, linesRemoved: 0 }];
  const parsed = [{ filePath: 'src/big.js', functionsAdded: [], functionsRemoved: [], functionsModified: [], importsChanged: [] }];
  const prompt = buildPrompt(entries, changes, parsed, {
    readme: 'r'.repeat(MAX_README_CHARS - 10) + ' sk-FAKEreadmeSECRET9999',
    excerpts: { 'src/big.js': 'e'.repeat(MAX_EXCERPT_CHARS - 10) + ' sk-FAKEexcerptSECRET9999' },
  });
  expect(prompt).not.toMatch(/sk-FAKE/);
  expect(prompt).not.toContain('sk-FAKEb');
  expect(prompt).not.toContain('sk-FAKEe');
  expect(prompt).not.toContain('sk-FAKEr');
  expect(prompt).toContain('[REDACTED]');
});
