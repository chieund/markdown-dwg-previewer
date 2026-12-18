/** Parse every DXF in a folder through the real pipeline, reporting failures. */
import * as fs from 'fs';
import * as path from 'path';
import { processDrawing } from '../src/dwg/pipeline';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node out-test/parseAll.js <folder>');
  process.exit(1);
}

async function main() {
  const files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.dxf')).sort();
  let failures = 0;
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(dir, file));
    const started = Date.now();
    try {
      const parsed = await processDrawing(new Uint8Array(bytes), path.join(dir, file), '', () => {});
      const entities = parsed.pages.reduce((sum, page) => sum + page.entities.length, 0);
      const model3d = parsed.model3d ? parsed.model3d.meshes.length + ' 3d-chunks' : 'no-3d';
      console.log(`OK   ${file} · ${parsed.pages.length} page(s) · ${entities} entities · ${model3d} · skipped:${parsed.skippedEntityTypes.slice(0, 5).join(',') || '-'} · ${Date.now() - started}ms`);
    } catch (err) {
      failures++;
      console.log(`FAIL ${file} · ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
    }
  }
  console.log(`\n${files.length - failures}/${files.length} DXF files parsed`);
  if (failures > 0) process.exit(2);
}

void main();
