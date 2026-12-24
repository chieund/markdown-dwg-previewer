/**
 * 3D preview harness — runs the real webview bundle in headless Chromium and
 * opens a real 3D model file, so GLB/IFC/STEP failures reproduce without
 * VS Code.
 *
 *   node esbuild → node out-test/preview3d.js <model.glb|ifc|step> [--png out.png]
 *
 * The staged model is served over localhost HTTP, mirroring how the extension
 * serves files to the webview through a resource URL the page can fetch.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { model3dFormatOfExtension } from '../src/shared/types3d';
import { WEBVIEW_STYLES } from '../src/webview/styles';

const BROWSERS = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];

function findBrowser(): string {
  for (const candidate of BROWSERS) {
    try {
      execFileSync('which', [candidate], { stdio: 'pipe' });
      return candidate;
    } catch {
      /* try the next one */
    }
  }
  throw new Error(`Chromium not found. Tried: ${BROWSERS.join(', ')}`);
}

/** Serves the staged folder so the page's `fetch(fileUri)` works like in a webview. */
function serveDir(dir: string): Promise<{ server: http.Server; origin: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const file = path.join(dir, decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname).replace(/^\//, ''));
      try {
        const bytes = fs.readFileSync(file);
        res.writeHead(200, {
          'Content-Type': file.endsWith('.glb') || file.endsWith('.ifc') || file.endsWith('.step') ? 'application/octet-stream' : 'text/html',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(bytes);
      } catch {
        res.writeHead(404);
        res.end('not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, origin: `http://127.0.0.1:${(server.address() as { port: number }).port}` }));
  });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const source = args.find((a) => !a.startsWith('--'));
  const png = args.find((a) => a.startsWith('--png='))?.slice('--png='.length);
  if (!source) {
    console.error('usage: node out-test/preview3d.js <model.glb|ifc|step> [--png out.png]');
    process.exit(2);
  }
  const format = model3dFormatOfExtension(path.extname(source));
  if (!format) throw new Error(`Not a 3D model: ${source}`);

  const stageDir = path.resolve(__dirname, '..', 'out-test', 'preview3d-tmp');
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  const stagedName = 'model.' + format;
  fs.copyFileSync(source, path.join(stageDir, stagedName));

  // The 3D bundle goes first, so the page finds it already loaded
  const bundle = ['model3d.js', 'main.js']
    .map((name) => fs.readFileSync(path.resolve(__dirname, '..', 'out', 'webview', name), 'utf-8'))
    .join('\n');
  // --csp reproduces the extension's exact Content-Security-Policy: the bundle
  // moves to a separate file (script-src 'self') and fetch is bound to the
  // page's own origin, exactly what connect-src ${webview.cspSource} does.
  const useCsp = args.includes('--csp');
  const bootstrap = `
  window.__console = [];
  ['error', 'warn'].forEach((kind) => {
    const original = console[kind].bind(console);
    console[kind] = (...parts) => {
      window.__console.push(kind + ': ' + parts.map((p) => (p instanceof Error ? p.stack : String(p))).join(' '));
      original(...parts);
    };
  });
  window.addEventListener('error', (event) => {
    window.__console.push('uncaught: ' + event.message + ' @ ' + (event.filename ?? '') + ':' + event.lineno);
  });
  window.addEventListener('unhandledrejection', (event) => {
    window.__console.push('unhandled-rejection: ' + (event.reason && event.reason.stack ? event.reason.stack : String(event.reason)));
  });
  window.acquireVsCodeApi = () => ({
    postMessage: (m) => {
      const log = document.getElementById('sent-log');
      if (log) log.textContent += JSON.stringify(m) + '\\n';
    },
  });`;
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
${useCsp ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src 'self'; connect-src 'self';" />` : ''}
<style>${WEBVIEW_STYLES}</style>
</head>
<body>
<div id="root"></div>
<pre id="sent-log" style="display:none"></pre>
__BOOTSTRAP__
__BUNDLE__
<script>
  const origin = '__ORIGIN__';
  window.postMessage({
    type: 'MODEL3D_OPEN',
    format: '${format}',
    fileUri: origin + '/${stagedName}',
    name: ${JSON.stringify(path.basename(source))},
  }, '*');
</script>
</body>
</html>`
    .replace('__BOOTSTRAP__', useCsp ? `<script src="bootstrap.js"></script>` : `<script>${bootstrap}</script>`)
    .replace('__BUNDLE__', useCsp ? `<script src="main.js"></script>` : `<script>${bundle}</script>`);

  if (useCsp) {
    fs.writeFileSync(path.join(stageDir, 'bootstrap.js'), bootstrap, 'utf-8');
    fs.writeFileSync(path.join(stageDir, 'main.js'), bundle, 'utf-8');
  }

  const { server, origin } = await serveDir(stageDir);
  try {
    const htmlFile = path.join(stageDir, 'index.html');
    fs.writeFileSync(htmlFile, html.replace('__ORIGIN__', origin), 'utf-8');

    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/index.html`;
    const browser = findBrowser();
    const commonFlags = [
      '--headless', '--no-sandbox', '--hide-scrollbars',
      '--enable-unsafe-swiftshader', // software WebGL: the 3D renderer must start without a GPU
      '--window-size=1200,800',
      '--enable-logging=stderr', '--v=0',
    ];

    // One run for the console + what the webview posted back
    const run = (extra: string[]) =>
      execFileSync(browser, [...commonFlags, ...extra, `--virtual-time-budget=15000`, url], {
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 128 * 1024 * 1024,
      });

    let stdout = '';
    let stderr = '';
    try {
      const result = run(png ? ['--screenshot=' + png] : ['--dump-dom']);
      stdout = result.toString();
      stderr = (result as unknown as { stderr: Buffer }).stderr?.toString?.() ?? '';
    } catch (err) {
      const e = err as { stdout?: Buffer; stderr?: Buffer };
      stdout = e.stdout?.toString() ?? '';
      stderr = e.stderr?.toString() ?? '';
    }

    const dom = stdout.includes('sent-log') || png ? stdout : stdout;
    // With --screenshot there is no DOM; take the console from stderr either way
    const chromeConsole = stderr
      .split('\n')
      .filter((line) => /CONSOLE|Uncaught|ERROR:/.test(line))
      .slice(0, 20);

    console.log('--- Chrome console:');
    if (chromeConsole.length) for (const line of chromeConsole) console.log('   ', line.slice(0, 400));
    else console.log('    (clean)');

    if (!png) {
      const sent = dom.match(/<pre id="sent-log"[^>]*>([\s\S]*?)<\/pre>/)?.[1] ?? '(no sent-log found)';
      console.log('--- Webview → host messages:');
      console.log(sent.replace(/&quot;/g, '"').trim() || '(none)');
    }
    if (png) console.log('--- screenshot:', png);
  } finally {
    server.close();
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
