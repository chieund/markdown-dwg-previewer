/**
 * E2E for the 3D flow, driven by Playwright: the real webview bundle in a real
 * Chromium, opening a real model over HTTP — the closest stand-in for a VS Code
 * webview without VS Code.
 *
 *   node out-test/glbE2e.js <model.glb|ifc|step>
 */
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { chromium } from 'playwright-core';
import { model3dFormatOfExtension } from '../src/shared/types3d';
import { WEBVIEW_STYLES } from '../src/webview/styles';

function serveDir(dir: string): Promise<{ server: http.Server; origin: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const file = path.join(dir, decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname).replace(/^\//, ''));
      // Read before writing headers: a miss (favicon.ico) must answer 404 once.
      try {
        const bytes = fs.readFileSync(file);
        const type = file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': type });
        res.end(bytes);
      } catch {
        res.writeHead(404);
        res.end('nope');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${(server.address() as { port: number }).port}` }));
  });
}

async function main(): Promise<void> {
  const source = process.argv[2];
  if (!source) throw new Error('usage: node out-test/glbE2e.js <model>');
  const format = model3dFormatOfExtension(path.extname(source));
  if (!format) throw new Error('not a 3D model: ' + source);

  const stageDir = path.resolve(__dirname, '..', 'out-test', 'glb-e2e-tmp');
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  fs.copyFileSync(source, path.join(stageDir, 'model.' + format));
  // The 3D bundle goes first, so the page finds it already loaded
  const bundle = ['model3d.js', 'main.js']
    .map((name) => fs.readFileSync(path.resolve(__dirname, '..', 'out', 'webview', name), 'utf-8'))
    .join('\n');
  /** Records what the webview would send the host, plus every console error. */
  const bootstrap = `
  window.acquireVsCodeApi = () => ({
    postMessage: (m) => {
      const log = document.getElementById('sent-log');
      if (log) log.textContent += JSON.stringify(m) + '\\n';
    },
  });`;

  const { server, origin } = await serveDir(stageDir);

  const html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><style>${WEBVIEW_STYLES}</style></head>
<body><div id="root"></div><pre id="sent-log" style="display:none"></pre>
<script>${bootstrap}</script>
<script>${bundle}</script>
<script>
  const origin = '${origin}';
  window.postMessage({ type: 'MODEL3D_OPEN', format: '${format}', fileUri: origin + '/model.${format}', name: ${JSON.stringify(path.basename(source))} }, '*');
</script></body></html>`;
  fs.writeFileSync(path.join(stageDir, 'index.html'), html, 'utf-8');

  const browser = await chromium.launch({
    executablePath: '/home/chieund/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
    args: ['--enable-unsafe-swiftshader', '--no-sandbox'],
  });
  const page = await browser.newPage({ viewport: { width: 1100, height: 750 } });
  const consoleLines: string[] = [];
  page.on('console', (msg) => consoleLines.push(`${msg.type()}: ${msg.text().slice(0, 300)}`));
  page.on('pageerror', (err) => consoleLines.push('PAGEERROR: ' + String(err).slice(0, 600)));

  await page.goto(origin + '/index.html');

  // Either a WebGL canvas appears in the 3D view, or an error state does
  const outcome = await Promise.race([
    page
      .waitForSelector('.dwg-canvas canvas', { timeout: 30_000 })
      .then(() => 'canvas')
      .catch(() => null),
    page
      .waitForSelector('.dwg-error', { timeout: 30_000 })
      .then(() => 'error')
      .catch(() => null),
  ]);

  await page.waitForTimeout(format === 'glb' ? 4_000 : 12_000);
  const sent = await page.locator('#sent-log').textContent().catch(() => '');
  const errorText = await page.locator('.dwg-error').textContent().catch(() => '');
  const canvasCount = await page.locator('.dwg-canvas canvas').count();
  const buttons = await page.locator('.dwg-toolbar button').allTextContents().catch(() => []);
  const status = await page.locator('.dwg-statusbar span').allTextContents().catch(() => []);

  console.log('=== outcome:', outcome);
  console.log('=== canvas count:', canvasCount);
  console.log('=== toolbar:', buttons.join(' | '));
  console.log('=== status:', status.join(' · '));
  if (errorText) console.log('=== error shown:', errorText.trim().slice(0, 500));
  console.log('=== webview sent:', (sent ?? '').trim().slice(0, 400) || '(none)');
  console.log('=== console:', consoleLines.slice(0, 10).join('\n  ') || '(clean)');

  await page.screenshot({ path: '/tmp/opencode/glb-e2e.png' });
  console.log('=== screenshot: /tmp/opencode/glb-e2e.png');

  await browser.close();
  server.close();
  fs.rmSync(stageDir, { recursive: true, force: true });
}

void main().catch((err) => {
  console.error('E2E failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
