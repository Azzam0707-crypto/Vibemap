const { test, expect, _electron: electron } = require('@playwright/test');
const { launchApp, stubDialog, stubAnalyze, stubConfig } = require('./helpers');

const RESULT = {
  status: 'ok',
  entries: [],
  changes: [],
  excludedSecrets: ['.env.local', 'certs/server.pem'],
  diagram: { groups: [], rootFiles: [], edges: [] },
  summary: { ok: true, overallSummary: 'Small project recap.', fileSummaries: [] },
};

const PLAIN = {
  status: 'ok',
  entries: [],
  changes: [],
  diagram: { groups: [], rootFiles: [], edges: [] },
  summary: { ok: true, overallSummary: 'No secrets here.', fileSummaries: [] },
};

let app;
let win;

test.beforeAll(async () => {
  ({ app, win } = await launchApp(electron));
  await stubConfig(app);
});

test.afterAll(async () => {
  if (app) await app.close();
});

test('dashboard lists files excluded from the AI by name', async () => {
  await stubDialog(app, 'C:\\fake\\secrets');
  await stubAnalyze(app, RESULT);
  await win.getByRole('button', { name: 'Pick a project folder' }).click();
  await expect(win.locator('#dashScreen')).toBeVisible({ timeout: 10000 });
  const card = win.locator('#excludedCard');
  await expect(card).toBeVisible();
  await expect(card).toContainText('.env.local');
  await expect(card).toContainText('certs/server.pem');
  await expect(card).toContainText(/not sent|kept private|left out/i);
});

test('no excluded-files card when nothing was excluded', async () => {
  await stubDialog(app, 'C:\\fake\\plain');
  await stubAnalyze(app, PLAIN);
  await win.getByRole('button', { name: 'Choose a different project' }).click();
  await win.getByRole('button', { name: 'Pick a project folder' }).click();
  await expect(win.locator('#dashScreen')).toBeVisible({ timeout: 10000 });
  await expect(win.locator('#excludedCard')).toBeHidden();
});
