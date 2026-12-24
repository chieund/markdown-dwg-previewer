const esbuild = require('esbuild');

const watch = process.argv.includes('--watch');

const extensionConfig = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'out/extension.js',
  platform: 'node',
  format: 'cjs',
  external: ['vscode', '@mlightcad/libredwg-web'],
  sourcemap: true,
};

// Worker thread that converts and parses drawings. It sits beside
// out/extension.js so converter.ts resolves the WASM along the same path.
const workerConfig = {
  ...extensionConfig,
  entryPoints: ['src/dwg/worker.ts'],
  outfile: 'out/worker.js',
};

const webviewConfig = {
  entryPoints: ['src/webview/main.ts'],
  bundle: true,
  outfile: 'out/webview/main.js',
  platform: 'browser',
  format: 'iife',
  minify: true,
  sourcemap: true,
};

// The 3D view (three.js, web-ifc, the STEP glue), loaded by main.js the first
// time a model is shown — see src/webview/model3dLazy.ts.
const model3dConfig = {
  ...webviewConfig,
  entryPoints: ['src/webview/model3dView.ts'],
  outfile: 'out/webview/model3d.js',
  globalName: 'DwgModel3d',
};

// Corpus test harness. Output lands one level below the project root — the same
// depth as out/extension.js — so converter.ts resolves the WASM through exactly
// the path it will use in the packaged extension.
const corpusConfig = {
  entryPoints: ['test/corpus.ts'],
  bundle: true,
  outfile: 'out-test/corpus.js',
  platform: 'node',
  format: 'cjs',
  external: ['vscode', '@mlightcad/libredwg-web'],
  sourcemap: true,
};

// Preview harness — renders the real webview to a PNG via headless Chromium.
const previewConfig = {
  entryPoints: ['scripts/preview.ts'],
  bundle: true,
  outfile: 'out-test/preview.js',
  platform: 'node',
  format: 'cjs',
  external: ['vscode', '@mlightcad/libredwg-web'],
  sourcemap: true,
};

// AI agent evaluation harness (claude -p against the in-process MCP server).
const aiEvalConfig = {
  entryPoints: ['scripts/aiEval.ts'],
  bundle: true,
  outfile: 'out-test/aiEval.js',
  platform: 'node',
  format: 'cjs',
  external: ['vscode', '@mlightcad/libredwg-web'],
  sourcemap: true,
};

async function run() {
  if (process.argv.includes('--ai-eval')) {
    await esbuild.build(aiEvalConfig);
    return;
  }
  if (process.argv.includes('--corpus')) {
    await esbuild.build(corpusConfig);
    return;
  }
  if (process.argv.includes('--preview')) {
    await esbuild.build(previewConfig);
    return;
  }
  if (watch) {
    const ctxExtension = await esbuild.context(extensionConfig);
    const ctxWebview = await esbuild.context(webviewConfig);
    const ctxWorker = await esbuild.context(workerConfig);
    const ctxModel3d = await esbuild.context(model3dConfig);
    await Promise.all([ctxExtension.watch(), ctxWebview.watch(), ctxModel3d.watch(), ctxWorker.watch()]);
    console.log('Watching for changes...');
  } else {
    await Promise.all([
      esbuild.build(extensionConfig),
      esbuild.build(webviewConfig),
      esbuild.build(model3dConfig),
      esbuild.build(workerConfig),
    ]);
    console.log('Build complete.');
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
