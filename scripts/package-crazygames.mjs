#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'client', 'dist');
const outZip = path.join(rootDir, 'crazygames-upload.zip');

// Pure Node.js CRC32 + PKZIP writer (zero external deps, cross-platform, guaranteed forward-slash root paths)
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[i] = c >>> 0;
}
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZip(entries, destPath) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local header signature
    local.writeUInt16LE(20, 4);         // version needed
    local.writeUInt16LE(0, 6);          // flags
    local.writeUInt16LE(8, 8);          // deflate
    local.writeUInt16LE(0, 10);         // mod time
    local.writeUInt16LE(0, 12);         // mod date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, nameBuf, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // central dir signature
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(destPath, Buffer.concat([...localParts, centralBuf, eocd]));
}

console.log('1) Building Dropzone 25 client for CrazyGames (relative asset paths)...');
execSync('npm run build:client', { cwd: rootDir, stdio: 'inherit' });

const indexHtmlPath = path.join(distDir, 'index.html');
if (!fs.existsSync(indexHtmlPath)) {
  console.error('ERROR: client/dist/index.html was not generated!');
  process.exit(1);
}

const html = fs.readFileSync(indexHtmlPath, 'utf8');
if (!html.includes('https://sdk.crazygames.com/crazygames-sdk-v3.js')) {
  console.error('ERROR: Missing official CrazyGames SDK v3 script tag in index.html!');
  process.exit(1);
}
if (/src="\/assets\//.test(html) || /href="\/assets\//.test(html)) {
  console.error('ERROR: Found root-absolute /assets/ paths in index.html! CrazyGames requires relative ./ paths.');
  process.exit(1);
}

const entries = [];
let totalBytes = 0;
function walk(dir, relBase = '') {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      walk(full, rel);
    } else {
      const data = fs.readFileSync(full);
      totalBytes += data.length;
      entries.push({ name: rel, data });
    }
  }
}
walk(distDir);

console.log(`2) Verified dist/: ${entries.length} files, ${(totalBytes / (1024 * 1024)).toFixed(2)} MB uncompressed`);
if (entries.length > 1500) {
  console.error('ERROR: Exceeds CrazyGames 1,500 file limit!');
  process.exit(1);
}

console.log('3) Packaging crazygames-upload.zip with index.html at ZIP root...');
createZip(entries, outZip);

const zipSizeMb = (fs.statSync(outZip).size / (1024 * 1024)).toFixed(2);
console.log('');
console.log('=====================================================');
console.log('SUCCESS! CrazyGames upload bundle created:');
console.log(`  File: ${outZip}`);
console.log(`  ZIP Size: ${zipSizeMb} MB (CrazyGames mobile limit: 20 MB, desktop: 50 MB)`);
console.log(`  Files (${entries.length}): ${entries.map((e) => e.name).join(', ')}`);
console.log('  SDK v3 tag: OK');
console.log('  Relative paths: OK');
console.log('  Root index.html: OK');
console.log('=====================================================');
