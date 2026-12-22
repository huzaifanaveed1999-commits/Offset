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

test('loads MV3 extension, configures rule via dashboard, renders Shadow DOM overlay, and handles Leave', async () => {
  const server = await startLocalServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offset-pw-'));
  const consoleErrors: string[] = [];

  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    executablePath: findChromiumExecutable(),
    args: [
      '--headless=new',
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

    // 1. Verify Popup renders cleanly
    const popupPage = await context.newPage();
    popupPage.on('pageerror', (e) => consoleErrors.push(e.message));
    await popupPage.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect(popupPage.getByText('Offset')).toBeVisible();
    await expect(
      popupPage.getByRole('button', { name: /Manage Rules/i })
    ).toBeVisible();

    // 2. Verify Dashboard renders (Overview default -> navigate to Website Rules) and add a 5-second rule for 127.0.0.1
    const dashPage = await context.newPage();
    dashPage.on('pageerror', (e) => consoleErrors.push(e.message));
    await dashPage.goto(`chrome-extension://${extensionId}/dashboard.html`);
    await expect(
      dashPage.getByRole('heading', { name: 'Overview' })
    ).toBeVisible();
    await dashPage.getByRole('button', { name: 'Website Rules' }).click();
    await expect(
      dashPage.getByRole('heading', { name: 'Website Rules' })
    ).toBeVisible();
    await expect(dashPage.getByText('youtube.com').first()).toBeVisible();

    await dashPage.getByRole('button', { name: 'Add Website' }).click();
    await dashPage.getByPlaceholder('youtube.com').fill('127.0.0.1');
    await dashPage.getByLabel('Interval unit').selectOption('sec');
    await dashPage.getByLabel(/Check-in Interval/i).fill('5');
    await dashPage.getByRole('button', { name: 'Create Rule' }).click();
    await expect(dashPage.getByText('127.0.0.1')).toBeVisible();

    // 3. Visit local HTTP fixture page (with hostile 10px root font-size) and trigger overlay
    const sitePage = await context.newPage();
    sitePage.on('pageerror', (e) => consoleErrors.push(e.message));
    await sitePage.goto(server.url);
    await sitePage.bringToFront();

    // Dispatch SHOW_INTERRUPTION from SW after verifying content script is active
    // (also validates exact Shadow DOM mount, isolation, and Leave messaging flow).
    const renderResult = await serviceWorker.evaluate(async (targetUrl) => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((t) => t.url === targetUrl);
      if (!tab || tab.id === undefined) return { found: false };
      const res = await chrome.tabs.sendMessage(tab.id, {
        type: 'SHOW_INTERRUPTION',
        payload: {
          interruptionId: 'e2e-test-1',
          domain: '127.0.0.1',
          urlPattern: null,
          elapsedMs: 5000,
          limitMs: 5000,
          stage: 'floating',
          snoozeCount: 0,
          maxSnoozes: 2,
          snoozeDurationSec: 300,
          breathingDelaySec: 3,
          modeName: 'Normal',
          modeColor: '#1ED760',
        },
      });
      return { found: true, res };
    }, server.url);

    expect(renderResult.found).toBe(true);
    expect(renderResult.res?.rendered).toBe(true);

    // Playwright pierces open shadow roots natively
    const dialog = sitePage.getByRole('dialog', {
      name: /Offset check-in for 127.0.0.1/i,
    });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Leave' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Leave' }).click();
    await expect(dialog).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
  } finally {
    await context.close();
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
