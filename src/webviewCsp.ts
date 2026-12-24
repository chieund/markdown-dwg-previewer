/** The webview's Content-Security-Policy; `source` is the webview's own `cspSource`. */
export function webviewCsp(source: string): string {
  return [
    "default-src 'none'",
    `script-src ${source} 'wasm-unsafe-eval'`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    `font-src ${source}`,
    // three.js reads textures embedded in a GLB through blob: URLs, and buffers
    // embedded in a .gltf through data: URLs — both with fetch()
    `connect-src ${source} blob: data:`,
  ].join('; ') + ';';
}
