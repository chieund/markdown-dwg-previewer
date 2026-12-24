import * as vscode from 'vscode';
import { assetUrl, checkAsset, type WasmAsset } from './assets';

/**
 * The 3D geometry engines (web-ifc, OpenCascade) are WASM modules too big to
 * ship in the extension. They are downloaded once into extension storage, on
 * the first IFC or STEP file the user opens, after a confirmation.
 */

const ASSETS_DIR = '3d-assets';

/**
 * Returns the stored asset, downloading it first if needed.
 *
 * @returns the file URI to hand to the webview (via `asWebviewUri`).
 * @throws when the user declines or the download fails; the caller shows it.
 */
export async function ensureWasmAsset(context: vscode.ExtensionContext, asset: WasmAsset): Promise<vscode.Uri> {
  // One folder per engine version: an update never pairs new glue with an old engine
  const root = vscode.Uri.joinPath(context.globalStorageUri, ASSETS_DIR);
  const dir = vscode.Uri.joinPath(root, `${asset.package}@${asset.version}`);
  const target = vscode.Uri.joinPath(dir, asset.file);
  try {
    await vscode.workspace.fs.stat(target);
    return target;
  } catch {
    // Not stored yet — download below.
  }

  const answer = await vscode.window.showInformationMessage(
    `Opening this file needs the ${asset.label} (~${asset.sizeMb} MB), downloaded once to this extension's storage. Download it now?`,
    'Download'
  );
  if (answer !== 'Download') {
    throw new Error(`The ${asset.label} is needed to open this file, and it was not downloaded.`);
  }

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Downloading ${asset.label}…` },
    async () => {
      await vscode.workspace.fs.createDirectory(dir);
      const response = await fetch(assetUrl(asset));
      if (!response.ok) throw new Error(`Download failed (${response.status} ${response.statusText})`);
      const bytes = Buffer.from(await response.arrayBuffer());
      checkAsset(asset, bytes);
      // Written under a temp name and renamed, so a failed download never leaves a half file behind
      const temp = vscode.Uri.joinPath(dir, `${asset.file}.part`);
      await vscode.workspace.fs.writeFile(temp, bytes);
      await vscode.workspace.fs.rename(temp, target, { overwrite: true });
      // 1.5.1 and older kept the engine unversioned, right in the assets folder
      await vscode.workspace.fs.delete(vscode.Uri.joinPath(root, asset.file)).then(undefined, () => {});
    }
  );
  return target;
}
