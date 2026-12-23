import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { chromium, expect, test } from '@playwright/test';

const EXTENSION_PATH = path.resolve(process.cwd(), '.output/chrome-mv3');

async function startLocalServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><html><head><title>Offset Fixture</title><style>html{font-size:10px}body{background:#fff;color:#111;font-family:sans-serif;padding:40px}</style></head><body><h1>Distraction Fixture</h1><p>Host page uses 10px root font-size to verify Shadow DOM px isolation.</p></body></html>`
    );
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}/feed`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
  };
}

function findChromiumExecutable(): string | undefined {
  const winCandidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const candidate of winCandidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }

  const playwrightRoot = '/opt/ms-playwright';
  if (fs.existsSync(playwrightRoot)) {
    const entries = fs
      .readdirSync(playwrightRoot)
      .filter((e) => e.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const entry of entries) {
      for (const subdir of ['chrome-linux64', 'chrome-linux']) {
        const candidate = path.join(playwrightRoot, entry, subdir, 'chrome');
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return undefined;
}

test('live E2E: Popup, Dashboard, Schedules, Settings, real 5s blocking Modal -> 5s Veil -> Leave', async () => {
  test.setTimeout(45_000);
  const server = await startLocalServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offset-pw-'));
  const consoleErrors: string[] = [];

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    executablePath: findChromiumExecutable(),
    args: [
      '--no-sandbox',
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
    ],
  });

  try {
    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent('serviceworker', {
        timeout: 15_000,
      });
    }
    const extensionId = serviceWorker.url().split('/')[2];
    expect(extensionId).toBeTruthy();

    // 1. Verify Popup renders: Focus Anchor + Global Distraction Pool + Mode Picker
    const popupPage = await context.newPage();
    popupPage.on('pageerror', (e) => consoleErrors.push(`popup: ${e.message}`));
    await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popupPage.getByText('Offset')).toBeVisible();
    await expect(popupPage.getByText('Global Distraction Pool')).toBeVisible();
    await popupPage.getByLabel(/Right now I'm doing/i).fill('Finish study block');
    await popupPage.getByRole('button', { name: 'Save' }).click();
    await expect(popupPage.getByText('Focus anchor saved')).toBeVisible();

    // 2. Verify Dashboard tabs: Overview, Schedules, Local Settings, Website Rules
    const dashPage = await context.newPage();
    dashPage.on('pageerror', (e) => consoleErrors.push(`dash: ${e.message}`));
    await dashPage.goto(`chrome-extension://${extensionId}/dashboard.html`);
    await expect(dashPage.getByRole('heading', { name: 'Overview' })).toBeVisible();
    await expect(dashPage.getByText('7-Day Focus Trend')).toBeVisible();
    await expect(dashPage.getByText('Peak Drift Hours')).toBeVisible();
    await expect(dashPage.getByText('Strategy Tips')).toBeVisible();

    // Schedules tab: add preset schedule
    await dashPage.getByRole('button', { name: 'Schedules' }).click();
    await expect(dashPage.getByRole('heading', { name: 'Schedules' })).toBeVisible();
    await dashPage.getByRole('button', { name: /Late-Night Guard/i }).click();
    await expect(dashPage.getByText('Late-Night Guard').last()).toBeVisible();

    // Local Settings tab: verify Cross-site pool + Category Polarity + Import Config
    await dashPage.getByRole('button', { name: 'Local Settings' }).click();
    await expect(
      dashPage.getByText('Cross-site distraction pool (Anti-Whack-a-Mole)')
    ).toBeVisible();
    await expect(dashPage.getByText('Category Polarity')).toBeVisible();
    await expect(dashPage.getByRole('button', { name: 'Import Config JSON' })).toBeVisible();

    // Website Rules tab: add 5-second rule with 5-second snooze and maxSnoozes=1 for 127.0.0.1
    await dashPage.getByRole('button', { name: 'Website Rules' }).click();
    await expect(dashPage.getByRole('heading', { name: 'Website Rules' })).toBeVisible();
    await dashPage.getByRole('button', { name: 'Add Website' }).click();
    await dashPage.getByPlaceholder('youtube.com').fill('127.0.0.1');
    await dashPage.getByLabel('Interval unit').selectOption('sec');
    await dashPage.getByLabel(/Check-in Interval/i).fill('5');
    await dashPage.getByLabel('Snooze unit').selectOption('sec');
    await dashPage.getByLabel(/^Snooze$/i).fill('5');
    await dashPage.getByLabel(/Max Snoozes/i).fill('1');
    await dashPage.getByRole('button', { name: 'Create Rule' }).click();
    await expect(dashPage.getByText('127.0.0.1')).toBeVisible();

    // 3. Visit local HTTP fixture page and let the REAL 5-second timer fire automatically!
    const sitePage = await context.newPage();
    sitePage.on('pageerror', (e) => consoleErrors.push(`site: ${e.message}`));
    await sitePage.goto(server.url);
    await sitePage.bringToFront();

    // Wait for Stage 1 FULL-SCREEN BLOCKING MODAL to appear automatically (real 5s timer!)
    const modalDialog = sitePage.getByRole('dialog', {
      name: /Offset intentional pause for 127\.0\.0\.1/i,
    });
    await expect(modalDialog).toBeVisible({ timeout: 15_000 });

    // Confirm Focus Anchor is shown inside the blocking modal
    await expect(modalDialog.getByText('Finish study block')).toBeVisible();

    // Confirm the backdrop actually covers the full viewport
    const box = await modalDialog.boundingBox();
    const vp = sitePage.viewportSize();
    expect(box).not.toBeNull();
    if (box && vp) {
      expect(box.width).toBeGreaterThanOrEqual(vp.width * 0.9);
      expect(box.height).toBeGreaterThanOrEqual(vp.height * 0.9);
    }

    // Wait for 3-second breathing countdown to unlock Continue, then click Continue
    const continueBtn = modalDialog.getByRole('button', { name: /Continue for/i });
    await expect(continueBtn).toBeEnabled({ timeout: 8_000 });
    await continueBtn.click();
    await expect(modalDialog).toHaveCount(0);

    // Wait for Stage 3 FULL-PAGE FROSTED VEIL to appear automatically after 5s snooze!
    const veilDialog = sitePage.getByRole('dialog', {
      name: /Offset pause veil for 127\.0\.0\.1/i,
    });
    await expect(veilDialog).toBeVisible({ timeout: 15_000 });
    await expect(veilDialog.getByText('Finish study block')).toBeVisible();

    // Click Leave & Close Tab — verify the distraction tab actually closes
    const closedPromise = sitePage.waitForEvent('close', { timeout: 10_000 });
    await veilDialog.getByRole('button', { name: /Leave & Close Tab/i }).click();
    await closedPromise;

    // 4. Refresh Overview and verify activity + check-ins were recorded
    await dashPage.getByRole('button', { name: 'Overview' }).click();
    await dashPage.getByRole('button', { name: 'Refresh overview data' }).click();
    await expect(dashPage.getByText('127.0.0.1')).toBeVisible({ timeout: 10_000 });

    expect(consoleErrors).toEqual([]);
  } finally {
    await context.close();
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
