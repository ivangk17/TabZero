/**
 * Generates PNG icons from the SVG source for the Chrome extension manifest.
 * Run with: npm run generate-icons
 * Requires: sharp (already in devDependencies)
 */

import sharp from 'sharp';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const svgPath   = resolve(__dirname, '../public/icons/icon.svg');
const svgBuffer = readFileSync(svgPath);

const sizes = [16, 32, 48, 128];

for (const size of sizes) {
  const outPath = resolve(__dirname, `../public/icons/icon${size}.png`);
  await sharp(svgBuffer)
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toFile(outPath);
  console.log(`✓ icon${size}.png`);
}

console.log('\nAll icons generated in public/icons/');
