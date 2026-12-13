import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';

// Node 22.0 and 22.1 lack zlib.crc32. PNG uses the reflected IEEE polynomial.
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

// Each Adam7 pass has its own filtered rows. Bound inflation by their exact combined size.
function validRows(data, width, height, bits, interlaced) {
  const passes = interlaced ? [
    [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
    [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
  ] : [[0, 0, 1, 1]];
  const filters = [];
  let size = 0;
  for (const [x, y, dx, dy] of passes) {
    if (x >= width) continue;
    const stride = 1 + Math.ceil(Math.ceil((width - x) / dx) * bits / 8);
    for (let row = y; row < height; row += dy) {
      filters.push(size);
      size += stride;
    }
  }
  const pixels = inflateSync(Buffer.concat(data), { maxOutputLength: size });
  return pixels.length === size && filters.every(offset => pixels[offset] <= 4);
}

function validPng(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(signature)) return false;
  const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
  const [depth, color, compression, filter, interlace] = bytes.subarray(24, 29);
  if (!w || !h || w > 512 || h > 512 || !depths[color]?.includes(depth) || compression || filter || interlace > 1) return false;
  const data = [];
  let palette = false, previous;
  for (let i = 8; i + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(i);
    const type = bytes.toString('latin1', i + 4, i + 8);
    const end = i + 8 + length;
    if (end + 4 > bytes.length || crc32(bytes.subarray(i + 4, end)) !== bytes.readUInt32BE(end)) return false;
    if (i === 8) {
      if (type !== 'IHDR' || length !== 13) return false;
    } else if (type === 'PLTE') {
      if (palette || data.length || !length || length % 3 || length > 768 || color === 0 || color === 4) return false;
      palette = true;
    } else if (type === 'IDAT') {
      if ((color === 3 && !palette) || (data.length && previous !== 'IDAT')) return false;
      data.push(bytes.subarray(i + 8, end));
    } else if (type === 'IEND') {
      const channels = [1, 0, 3, 1, 2, 0, 4][color];
      return !length && end + 4 === bytes.length && data.length && validRows(data, w, h, depth * channels, interlace);
    } else if (!/^[a-z][a-zA-Z][A-Z][a-zA-Z]$/.test(type) || type === 'acTL') return false;
    previous = type;
    i = end + 4;
  }
  return false;
}

function readLogo(root, file) {
  if (typeof file !== 'string' || path.win32.isAbsolute(file) || file.includes(':') || file.split(/[\\/]/).includes('..')) return;
  const target = fs.realpathSync.native(path.join(root, file));
  const relative = path.relative(root, target);
  if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') return;
  const stat = fs.statSync(target);
  if (!stat.isFile() || stat.size > 65536) return;
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    // A replacement between resolution and open must never supply the bytes.
    const opened = fs.fstatSync(fd);
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) return;
    if (process.platform === 'linux' && fs.realpathSync.native('/proc/self/fd/' + fd) !== target) return;
    const bytes = Buffer.alloc(stat.size);
    if (fs.readSync(fd, bytes) === bytes.length && validPng(bytes)) return 'data:image/png;base64,' + bytes.toString('base64');
  } finally {
    fs.closeSync(fd);
  }
}

export function projectBrand(root, brand) {
  const name = typeof brand?.name === 'string' ? brand.name.trim() : '';
  try {
    return { name, logo: readLogo(root, brand?.logo) };
  } catch {
    return { name };
  }
}
