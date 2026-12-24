import * as vscode from 'vscode';
import { WEBVIEW_STYLES } from './webview/styles';
import { webviewCsp } from './webviewCsp';

/** The page both the drawing editor and the comparison panel load; the script decides what to show. */
export function webviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'out', 'webview', 'main.js'));

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${webviewCsp(webview.cspSource)}" />
  <style>${WEBVIEW_STYLES}</style>
</head>
<body>
  <div id="root"></div>
  <script src="${scriptUri}"></script>
</body>
</html>`;
}
