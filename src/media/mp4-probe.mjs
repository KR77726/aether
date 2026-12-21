/**
 * Pure-Node MP4 box probe, Image dimension probe, PKG/LZ4 container reader,
 * embedded MP4 detection/extraction for Scene wallpapers, and virtual faststart layout.
 *
 * Zero external binary dependencies — parses MP4 moov/mvhd/trak/tkhd/mdia/mdhd/stsd/stts
 * and Wallpaper Engine PKGV containers directly in Node.
 */

import { Buffer } from 'node:buffer';
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

// ── MP4 Box Probe ───────────────────────────────────────────────────────────

const MEDIA_INFO_CACHE = new Map();
const MEDIA_INFO_CACHE_MAX = 500;
const VIDEO_CODECS = new Set(['avc1', 'avc3', 'hvc1', 'hev1', 'av01', 'vp09', 'mp4v']);
const MP4_MOOV_MAX_BYTES = 64 * 1024 * 1024;

function readBoxes(buf, start, end, onBox) {
  let off = start;
  while (off + 8 <= end) {
    let size = buf.readUInt32BE(off);
    const type = buf.toString('latin1', off + 4, off + 8);
    let header = 8;
    if (size === 1) {
      if (off + 16 > end) break;
      size = Number(buf.readBigUInt64BE(off + 8));
      header = 16;
    } else if (size === 0) {
      size = end - off;
    }
    if (!Number.isSafeInteger(size) || size < header || off + size > end) break;
    if (onBox(type, off, size, header)) return;
    off += size;
  }
}

function boxChild(buf, container, type) {
  let found = null;
  readBoxes(
    buf,
    container.off + container.header,
    container.off + container.size,
    (t, o, s, h) => {
      if (t === type) {
        found = { off: o, size: s, header: h };
        return true;
      }
      return false;
    },
  );
  return found;
}

function findTopBoxOffsets(fd, fileSize) {
  const head = Buffer.alloc(16);
  let off = 0;
  let moov = null;
  let mdat = null;
  let count = 0;
  while (off + 8 <= fileSize && count < 64) {
    const n = readSync(fd, head, 0, 16, off);
    if (n < 8) break;
    let size = head.readUInt32BE(0);
    const type = head.toString('latin1', 4, 8);
    let header = 8;
    if (size === 1) {
      if (n < 16) break;
      size = Number(head.readBigUInt64BE(8));
      header = 16;
    } else if (size === 0) {
      size = fileSize - off;
    }
    if (!Number.isSafeInteger(size) || size < header || off + size > fileSize) break;
    if (type === 'moov' && !moov) moov = { start: off, size };
    if (type === 'mdat' && !mdat) mdat = { start: off, size };
    off += size;
    count += 1;
  }
  return { moov, mdat };
}

function probeMp4Uncached(abs) {
  const fd = openSync(abs, 'r');
  try {
    const fileSize = fstatSync(fd).size;
    if (fileSize < 64) return null;

    // Fast path: walk top-level boxes directly (only a handful of 16B reads!)
    const top = findTopBoxOffsets(fd, fileSize);
    let moov = top.moov;
    const mdatStart = top.mdat ? top.mdat.start : -1;

    // Fallback scan if top-level boxes had non-standard framing
    if (!moov) {
      const findMoov = (buf, bufStart, anchoredToEof, limit) => {
        const scanEnd = Math.min(buf.length - 4, limit || buf.length);
        for (let i = scanEnd; i >= 4; i--) {
          if (buf[i] === 0x6d && buf[i + 1] === 0x6f && buf[i + 2] === 0x6f && buf[i + 3] === 0x76) {
            const s = buf.readUInt32BE(i - 4);
            const start = bufStart + i - 4;
            if (s >= 8 && s <= MP4_MOOV_MAX_BYTES && start >= 0 && start + s <= fileSize) {
              if (!anchoredToEof || start + s >= fileSize - 128) return { start, size: s };
            }
          }
        }
        return null;
      };

      const headLen = Math.min(fileSize, 8 * 1024 * 1024);
      const head = Buffer.alloc(headLen);
      let got = 0;
      while (got < headLen) {
        const n = readSync(fd, head, got, headLen - got, got);
        if (n <= 0) break;
        got += n;
      }
      moov = findMoov(head, 0, false, 1024 * 1024);

      if (!moov) {
        const tailLen = Math.min(fileSize, 8 * 1024 * 1024);
        const tail = Buffer.alloc(tailLen);
        got = 0;
        while (got < tailLen) {
          const n = readSync(fd, tail, got, tailLen - got, fileSize - tailLen + got);
          if (n <= 0) break;
          got += n;
        }
        moov = findMoov(tail, fileSize - tailLen, true, tailLen);
      }
    }

    if (!moov || moov.start < 0 || moov.size < 8 || moov.size > MP4_MOOV_MAX_BYTES || moov.start + moov.size > fileSize) {
      return null;
    }

    const moovBuf = Buffer.alloc(moov.size);
    let read = 0;
    while (read < moov.size) {
      const n = readSync(fd, moovBuf, read, moov.size - read, moov.start + read);
      if (n <= 0) break;
      read += n;
    }
    if (read !== moov.size) return null;

    const moovEnd = moov.size;
    let mvhdDuration = null;
    const mvhd = boxChild(moovBuf, { off: 0, size: moovEnd, header: 8 }, 'mvhd');
    if (mvhd && mvhd.off + mvhd.header + 20 <= moovEnd) {
      const ver = moovBuf.readUInt8(mvhd.off + mvhd.header);
      if (ver === 1 && mvhd.off + mvhd.header + 32 <= moovEnd) {
        const ts = moovBuf.readUInt32BE(mvhd.off + mvhd.header + 20);
        const dur = Number(moovBuf.readBigUInt64BE(mvhd.off + mvhd.header + 24));
        if (ts > 0 && dur > 0) mvhdDuration = Math.round((dur / ts) * 100) / 100;
      } else if (ver === 0) {
        const ts = moovBuf.readUInt32BE(mvhd.off + mvhd.header + 12);
        const dur = moovBuf.readUInt32BE(mvhd.off + mvhd.header + 16);
        if (ts > 0 && dur > 0) mvhdDuration = Math.round((dur / ts) * 100) / 100;
      }
    }

    const traks = [];
    readBoxes(moovBuf, 8, moovEnd, (t, o, s, h) => {
      if (t === 'trak') traks.push({ off: o, size: s, header: h });
      return false;
    });

    let best = null;
    for (const trak of traks) {
      const mdia = boxChild(moovBuf, trak, 'mdia');
      if (!mdia) continue;
      const hdlr = boxChild(moovBuf, mdia, 'hdlr');
      if (hdlr && hdlr.off + hdlr.header + 12 <= moovEnd) {
        const htype = moovBuf.toString('latin1', hdlr.off + hdlr.header + 8, hdlr.off + hdlr.header + 12);
        if (htype !== 'vide') continue;
      }

      const tkhd = boxChild(moovBuf, trak, 'tkhd');
      const mdhd = boxChild(moovBuf, mdia, 'mdhd');
      const minf = boxChild(moovBuf, mdia, 'minf');
      const stbl = minf ? boxChild(moovBuf, minf, 'stbl') : null;
      const stsd = stbl ? boxChild(moovBuf, stbl, 'stsd') : null;
      const stts = stbl ? boxChild(moovBuf, stbl, 'stts') : null;

      const info = {
        width: 0,
        height: 0,
        fps: null,
        duration: mvhdDuration,
        codec: null,
        moovAtStart: mdatStart >= 0 ? moov.start < mdatStart : moov.start < 1024 * 1024,
        moovStart: moov.start,
        moovSize: moov.size,
      };

      if (stsd) {
        const entryStart = stsd.off + stsd.header + 8;
        if (entryStart + 36 <= moovEnd) {
          const codec = moovBuf.toString('latin1', entryStart + 4, entryStart + 8);
          if (VIDEO_CODECS.has(codec)) {
            info.codec = codec;
            info.width = moovBuf.readUInt16BE(entryStart + 32);
            info.height = moovBuf.readUInt16BE(entryStart + 34);
          }
        }
      }

      // Fallback dimensions from tkhd (16.16 fixed-point at tail of tkhd)
      if ((!info.width || !info.height) && tkhd) {
        const tkVer = moovBuf.readUInt8(tkhd.off + tkhd.header);
        const wOff = tkhd.off + tkhd.header + (tkVer === 1 ? 88 : 76);
        if (wOff + 8 <= moovEnd) {
          const tw = moovBuf.readUInt32BE(wOff) >>> 16;
          const th = moovBuf.readUInt32BE(wOff + 4) >>> 16;
          if (tw > 0 && th > 0) {
            info.width = tw;
            info.height = th;
          }
        }
      }

      if (mdhd && (info.codec || info.width)) {
        const ver = moovBuf.readUInt8(mdhd.off + mdhd.header);
        if (
          (ver === 1 && mdhd.off + mdhd.header + 32 <= moovEnd)
          || (ver === 0 && mdhd.off + mdhd.header + 20 <= moovEnd)
        ) {
          const timescale = ver === 1
            ? moovBuf.readUInt32BE(mdhd.off + mdhd.header + 20)
            : moovBuf.readUInt32BE(mdhd.off + mdhd.header + 12);
          const duration = ver === 1
            ? Number(moovBuf.readBigUInt64BE(mdhd.off + mdhd.header + 24))
            : moovBuf.readUInt32BE(mdhd.off + mdhd.header + 16);
          if (timescale > 0 && duration > 0) {
            info.duration = Math.round((duration / timescale) * 100) / 100;
            if (stts && stts.off + stts.header + 8 <= moovEnd) {
              const entryCount = moovBuf.readUInt32BE(stts.off + stts.header + 4);
              let samples = 0;
              let ticks = 0;
              for (let i = 0; i < entryCount; i++) {
                const e = stts.off + stts.header + 8 + i * 8;
                if (e + 8 > moovEnd) break;
                const cnt = moovBuf.readUInt32BE(e);
                const delta = moovBuf.readUInt32BE(e + 4);
                samples += cnt;
                ticks += cnt * delta;
              }
              if (ticks > 0 && samples > 0) {
                info.fps = Math.round(((samples * timescale) / ticks) * 100) / 100;
              }
            }
          }
        }
      }

      if (info.codec || (info.width > 0 && info.height > 0)) {
        best = info;
        break;
      }
    }

    return best && (best.fps || best.width) ? best : null;
  } finally {
    closeSync(fd);
  }
}

/**
 * Probe an MP4/MOV/M4V file for video metadata without spawning ffmpeg.
 * @param {string} filePath
 * @returns {{ width: number, height: number, fps: number|null, duration: number|null, codec: string|null, moovAtStart: boolean, moovStart: number, moovSize: number } | null}
 */
export function probeMp4(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  let st;
  try {
    st = statSync(filePath);
    if (!st.isFile()) return null;
  } catch {
    return null;
  }
  const key = `${filePath}|${st.size}|${Math.round(st.mtimeMs)}`;
  if (MEDIA_INFO_CACHE.has(key)) {
    const val = MEDIA_INFO_CACHE.get(key);
    MEDIA_INFO_CACHE.delete(key);
    MEDIA_INFO_CACHE.set(key, val);
    return val;
  }
  let info = null;
  try {
    info = probeMp4Uncached(filePath);
  } catch {
    info = null;
  }
  if (MEDIA_INFO_CACHE.size >= MEDIA_INFO_CACHE_MAX) {
    const oldest = MEDIA_INFO_CACHE.keys().next().value;
    if (oldest !== undefined) MEDIA_INFO_CACHE.delete(oldest);
  }
  MEDIA_INFO_CACHE.set(key, info);
  return info;
}

// ── Image Dimension Probe (PNG / JPEG / GIF / WebP / BMP) ──────────────────

export function probeImageSize(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  let fd = -1;
  try {
    fd = openSync(filePath, 'r');
    const fileSize = fstatSync(fd).size;
    if (fileSize < 10) return null;
    const len = Math.min(fileSize, 65536);
    const buf = Buffer.allocUnsafe(len);
    const got = readSync(fd, buf, 0, len, 0);
    if (got < 10) return null;

    // PNG: 89 50 4E 47 0D 0A 1A 0A ... IHDR w(4) h(4)
    if (
      got >= 24
      && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
      && buf.toString('latin1', 12, 16) === 'IHDR'
    ) {
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      return width > 0 && height > 0 ? { width, height } : null;
    }

    // GIF: GIF87a / GIF89a
    if (got >= 10 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
      const width = buf.readUInt16LE(6);
      const height = buf.readUInt16LE(8);
      return width > 0 && height > 0 ? { width, height } : null;
    }

    // BMP: BM
    if (got >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) {
      const width = Math.abs(buf.readInt32LE(18));
      const height = Math.abs(buf.readInt32LE(22));
      return width > 0 && height > 0 ? { width, height } : null;
    }

    // WebP: RIFF....WEBP
    if (
      got >= 30
      && buf.toString('latin1', 0, 4) === 'RIFF'
      && buf.toString('latin1', 8, 12) === 'WEBP'
    ) {
      const chunk = buf.toString('latin1', 12, 16);
      if (chunk === 'VP8X' && got >= 30) {
        const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === 'VP8 ' && got >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
        const width = buf.readUInt16LE(26) & 0x3fff;
        const height = buf.readUInt16LE(28) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === 'VP8L' && got >= 25 && buf[20] === 0x2f) {
        const b = buf.readUInt32LE(21);
        const width = (b & 0x3fff) + 1;
        const height = ((b >>> 14) & 0x3fff) + 1;
        return width > 0 && height > 0 ? { width, height } : null;
      }
    }

    // JPEG: FF D8
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2;
      while (off + 4 <= got) {
        if (buf[off] !== 0xff) break;
        while (off < got && buf[off] === 0xff) off += 1;
        if (off >= got) break;
        const marker = buf[off++];
        if (marker === 0xd9 || marker === 0xda) break;
        if (off + 2 > got) break;
        const segLen = buf.readUInt16BE(off);
        if (segLen < 2) break;
        if (
          (marker >= 0xc0 && marker <= 0xc3)
          || (marker >= 0xc5 && marker <= 0xc7)
          || (marker >= 0xc9 && marker <= 0xcb)
          || (marker >= 0xcd && marker <= 0xcf)
        ) {
          if (off + 7 <= got) {
            const height = buf.readUInt16BE(off + 3);
            const width = buf.readUInt16BE(off + 5);
            return width > 0 && height > 0 ? { width, height } : null;
          }
          break;
        }
        off += segLen;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

// ── PKG Container Reader & LZ4 Decompression ───────────────────────────────

const MAX_DECOMPRESSED_BYTES = 256 * 1024 * 1024;
const MAX_PKG_ENTRY_BYTES = 512 * 1024 * 1024;
const PKG_ENTRY_FLAG_LZ4 = 1;
const textDecoder = new TextDecoder('utf-8');

class PkgReader {
  constructor(data, label = 'pkg') {
    this.data = data;
    this.label = label;
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.pos = 0;
  }
  get remaining() {
    return this.view.byteLength - this.pos;
  }
  need(n) {
    if (n < 0 || this.pos + n > this.view.byteLength) {
      throw new Error(`${this.label}: unexpected end of data`);
    }
  }
  i32() {
    this.need(4);
    const v = this.view.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }
  u32() {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  u64() {
    const lo = this.u32();
    const hi = this.u32();
    return hi * 0x100000000 + lo;
  }
  bytes(n) {
    this.need(n);
    const out = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  sizedString(maxLength) {
    const length = this.i32();
    if (length < 0 || length > maxLength) {
      throw new Error(`${this.label}: invalid string length ${length}`);
    }
    return textDecoder.decode(this.bytes(length));
  }
}

function lz4DecompressBlock(src, dstSize) {
  if (dstSize < 0 || dstSize > MAX_DECOMPRESSED_BYTES) {
    throw new Error(`lz4: decompressed size out of bounds (${dstSize})`);
  }
  const dst = new Uint8Array(dstSize);
  let ip = 0;
  let op = 0;
  while (ip < src.length) {
    const token = src[ip++];
    let literalLength = token >> 4;
    if (literalLength === 15) {
      let s;
      do {
        if (ip >= src.length) throw new Error('lz4: truncated literal length');
        s = src[ip++];
        literalLength += s;
      } while (s === 255);
    }
    if (ip + literalLength > src.length || op + literalLength > dstSize) {
      throw new Error('lz4: literal run out of bounds');
    }
    dst.set(src.subarray(ip, ip + literalLength), op);
    ip += literalLength;
    op += literalLength;
    if (ip >= src.length) break;
    if (ip + 2 > src.length) throw new Error('lz4: truncated match offset');
    const offset = src[ip] | (src[ip + 1] << 8);
    ip += 2;
    if (offset === 0 || offset > op) throw new Error(`lz4: invalid match offset ${offset}`);
    let matchLength = token & 0x0f;
    if (matchLength === 15) {
      let s;
      do {
        if (ip >= src.length) throw new Error('lz4: truncated match length');
        s = src[ip++];
        matchLength += s;
      } while (s === 255);
    }
    matchLength += 4;
    if (op + matchLength > dstSize) throw new Error('lz4: match run out of bounds');
    for (let i = 0; i < matchLength; i++) {
      dst[op] = dst[op - offset];
      op += 1;
    }
  }
  if (op !== dstSize) {
    throw new Error(`lz4: decompressed size mismatch (got ${op}, expected ${dstSize})`);
  }
  return dst;
}

function probeCompressedEntry(data, abs, length) {
  if (length < 8) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const originalSize = view.getUint32(abs, true) + view.getUint32(abs + 4, true) * 0x100000000;
  if (originalSize <= length || originalSize > 0x7fffffff) return null;
  let pos = abs + 8;
  let total = 0;
  while (total < originalSize) {
    if (pos + 8 > abs + length) return null;
    const uncomp = view.getInt32(pos, true);
    const comp = view.getInt32(pos + 4, true);
    if (uncomp <= 0 || comp <= 0 || pos + 8 + comp > abs + length) return null;
    total += uncomp;
    pos += 8 + comp;
  }
  return total === originalSize && pos === abs + length ? originalSize : null;
}

async function probeCompressedEntryAt(readAt, abs, length) {
  if (length < 8) return null;
  const head = await readAt(abs, 8);
  if (head.byteLength < 8) throw new Error('pkg: unexpected end of data');
  const headView = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const originalSize = headView.getUint32(0, true) + headView.getUint32(4, true) * 0x100000000;
  if (originalSize <= length || originalSize > 0x7fffffff) return null;
  let pos = abs + 8;
  let total = 0;
  while (total < originalSize) {
    if (pos + 8 > abs + length) return null;
    const hdr = await readAt(pos, 8);
    if (hdr.byteLength < 8) throw new Error('pkg: unexpected end of data');
    const hdrView = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
    const uncomp = hdrView.getInt32(0, true);
    const comp = hdrView.getInt32(4, true);
    if (uncomp <= 0 || comp <= 0 || pos + 8 + comp > abs + length) return null;
    total += uncomp;
    pos += 8 + comp;
  }
  return total === originalSize && pos === abs + length ? originalSize : null;
}

function parsePkgIndexHead(head) {
  const r = new PkgReader(head, 'pkg');
  const magic = r.sizedString(32);
  if (!/^PKGV\d{4}$/.test(magic)) {
    throw new Error(`pkg: bad magic '${magic}'`);
  }
  const count = r.i32();
  if (count < 0 || count > 0x100000) {
    throw new Error(`pkg: invalid entry count ${count}`);
  }
  const index = [];
  for (let i = 0; i < count; i++) {
    index.push({ path: r.sizedString(1024), offset: r.u32(), length: r.u32() });
  }
  return { index, dataStart: r.pos };
}

export function parsePkg(data) {
  const { index, dataStart } = parsePkgIndexHead(data);
  return index.map(({ path, offset, length }) => {
    const abs = dataStart + offset;
    if (abs + length > data.byteLength) {
      throw new Error(`pkg: entry '${path}' out of bounds`);
    }
    const originalSize = probeCompressedEntry(data, abs, length);
    return originalSize === null
      ? { path, offset: abs, compressedSize: length, size: length, flags: 0 }
      : { path, offset: abs, compressedSize: length, size: originalSize, flags: PKG_ENTRY_FLAG_LZ4 };
  });
}

export async function parsePkgHead(readAt, fileSize) {
  const size = Number(fileSize) || 0;
  const attempts = [64 * 1024, 1024 * 1024, 8 * 1024 * 1024];
  if (attempts[attempts.length - 1] < size) attempts.push(size);
  let lastErr = null;
  for (const want of attempts) {
    const take = Math.min(want, size);
    let head;
    try {
      head = await readAt(0, take);
    } catch (e) {
      lastErr = e;
      continue;
    }
    let index;
    let dataStart;
    try {
      ({ index, dataStart } = parsePkgIndexHead(head));
    } catch (e) {
      if (e && typeof e.message === 'string' && e.message.endsWith('unexpected end of data')) {
        lastErr = e;
        continue;
      }
      throw e;
    }
    const entries = [];
    for (const { path, offset, length } of index) {
      const abs = dataStart + offset;
      if (abs + length > size) throw new Error(`pkg: entry '${path}' out of bounds`);
      const originalSize = await probeCompressedEntryAt(readAt, abs, length);
      entries.push(
        originalSize === null
          ? { path, offset: abs, compressedSize: length, size: length, flags: 0 }
          : { path, offset: abs, compressedSize: length, size: originalSize, flags: PKG_ENTRY_FLAG_LZ4 },
      );
    }
    return entries;
  }
  throw lastErr || new Error('pkg: unexpected end of data');
}

function decompressLz4Entry(compressed, entry) {
  if (entry.size > MAX_PKG_ENTRY_BYTES) {
    throw new Error(`pkg: entry '${entry.path}' too large (${entry.size} bytes)`);
  }
  const r = new PkgReader(compressed, 'pkg');
  const originalSize = r.u64();
  if (originalSize !== entry.size) throw new Error(`pkg: entry '${entry.path}' size mismatch`);
  const out = new Uint8Array(entry.size);
  let written = 0;
  while (written < entry.size) {
    const uncomp = r.i32();
    const comp = r.i32();
    if (uncomp <= 0 || comp <= 0 || written + uncomp > entry.size) {
      throw new Error(`pkg: corrupt compressed entry '${entry.path}'`);
    }
    out.set(lz4DecompressBlock(r.bytes(comp), uncomp), written);
    written += uncomp;
  }
  if (r.remaining !== 0) throw new Error(`pkg: corrupt compressed entry '${entry.path}'`);
  return out;
}

export function readPkgEntry(data, entry) {
  const abs = entry.offset;
  if (abs < 0 || abs + entry.compressedSize > data.byteLength) {
    throw new Error(`pkg: entry '${entry.path}' out of bounds`);
  }
  if ((entry.flags & PKG_ENTRY_FLAG_LZ4) === 0) {
    return data.slice(abs, abs + entry.compressedSize);
  }
  return decompressLz4Entry(data.subarray(abs, abs + entry.compressedSize), entry);
}

export async function readPkgEntryAt(readAt, fileSize, entry) {
  const abs = entry.offset;
  if (abs < 0 || abs + entry.compressedSize > Number(fileSize)) {
    throw new Error(`pkg: entry '${entry.path}' out of bounds`);
  }
  if ((entry.flags & PKG_ENTRY_FLAG_LZ4) === 0) {
    return readAt(abs, entry.compressedSize);
  }
  const compressed = await readAt(abs, entry.compressedSize);
  if (compressed.byteLength < entry.compressedSize) throw new Error('pkg: unexpected end of data');
  return decompressLz4Entry(compressed, entry);
}

export async function readPkgEntryHeadAt(readAt, fileSize, entry, n) {
  const want = Math.max(0, Math.min(Number(n) || 0, entry.size));
  if (want === 0) return new Uint8Array(0);
  if ((entry.flags & PKG_ENTRY_FLAG_LZ4) === 0) {
    const abs = entry.offset;
    if (abs < 0 || abs + want > Number(fileSize)) throw new Error(`pkg: entry '${entry.path}' out of bounds`);
    const head = await readAt(abs, want);
    if (head.byteLength < want) throw new Error('pkg: unexpected end of data');
    return head;
  }
  const full = await readPkgEntryAt(readAt, fileSize, entry);
  return full.subarray(0, want);
}

// ── Embedded MP4 Detection & Extraction in Scene .pkg / Loose Directories ──

const SCENE_VIDEO_PREFIX_BYTES = 204;

function isLikelyMaskOrHelper(path) {
  const lower = path.toLowerCase();
  return (
    lower.includes('/masks/') || lower.includes('_mask') || lower.includes('mask')
    || lower.includes('flow') || lower.includes('wave') || lower.includes('noise')
    || lower.includes('lut') || lower.includes('distort') || lower.includes('warp')
    || lower.includes('glow') || lower.includes('neon') || lower.includes('overlay')
    || lower.includes('normal') || lower.includes('particle') || lower.includes('audio')
    || lower.includes('lightmap') || lower.includes('watermark') || lower.includes('logo')
    || lower.includes('qrcode') || lower.includes('sponsor') || lower.includes('font')
  );
}

function scoreTexCandidate(path) {
  const lower = path.toLowerCase();
  if (isLikelyMaskOrHelper(path)) return -100;
  let score = 0;
  if (lower.includes('白天') || lower.includes('day') || lower.includes('main') || lower.includes('background') || lower.includes('wallpaper')) {
    score += 50;
  }
  if (lower.includes('清晨') || lower.includes('morning') || lower.includes('黄昏') || lower.includes('dusk')) {
    score += 20;
  }
  if (lower.includes('昼夜变化') || lower.includes('transition')) {
    score -= 30;
  }
  return score;
}

function findFtypOffset(bytes, logicalLength) {
  const limit = Math.min(200, bytes.length - 4);
  for (let i = 4; i <= limit && i + 4 <= logicalLength; i++) {
    if (bytes[i] === 0x66 && bytes[i + 1] === 0x74 && bytes[i + 2] === 0x79 && bytes[i + 3] === 0x70) {
      return i - 4;
    }
  }
  return -1;
}

function makeFileReadAt(fh) {
  return async (pos, len) => {
    if (!(len > 0)) return new Uint8Array(0);
    if (pos < 0) throw new Error('pkg: unexpected end of data');
    const buf = Buffer.allocUnsafe(len);
    const { bytesRead } = await fh.read(buf, 0, len, pos);
    if (bytesRead < len) throw new Error('pkg: unexpected end of data');
    return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
  };
}

/**
 * Fast detection of embedded MP4 video inside a Wallpaper Engine `scene.pkg`
 * (reads only PKG header + 204-byte prefixes of `.tex` entries).
 */
export async function findEmbeddedMp4InPkg(pkgPath) {
  if (!pkgPath || !existsSync(pkgPath)) return { found: false };
  const fh = await open(pkgPath, 'r');
  try {
    const size = (await fh.stat()).size;
    if (size < 16) return { found: false };
    const readAt = makeFileReadAt(fh);
    const entries = await parsePkgHead(readAt, size);
    const hits = [];
    for (const entry of entries) {
      const lower = entry.path.toLowerCase();
      if (!lower.endsWith('.tex') && !lower.endsWith('.mp4')) continue;
      let head;
      try {
        head = await readPkgEntryHeadAt(readAt, size, entry, SCENE_VIDEO_PREFIX_BYTES);
      } catch {
        continue;
      }
      const ftypOffset = findFtypOffset(head, entry.size);
      if (ftypOffset >= 0) {
        hits.push({
          entryPath: entry.path,
          ftypOffset,
          size: entry.size - ftypOffset,
          score: scoreTexCandidate(entry.path),
        });
      }
    }
    if (!hits.length) return { found: false };
    hits.sort((a, b) => b.score - a.score || b.size - a.size);
    return { found: true, ...hits[0] };
  } catch {
    return { found: false };
  } finally {
    await fh.close();
  }
}

/**
 * Extract the best embedded MP4 bytes from a `scene.pkg` file.
 */
export async function extractEmbeddedMp4FromPkg(pkgPath) {
  if (!pkgPath || !existsSync(pkgPath)) return null;
  const fh = await open(pkgPath, 'r');
  try {
    const size = (await fh.stat()).size;
    if (size < 16) return null;
    const readAt = makeFileReadAt(fh);
    const entries = await parsePkgHead(readAt, size);
    const hits = [];
    for (const entry of entries) {
      const lower = entry.path.toLowerCase();
      if (!lower.endsWith('.tex') && !lower.endsWith('.mp4')) continue;
      let head;
      try {
        head = await readPkgEntryHeadAt(readAt, size, entry, SCENE_VIDEO_PREFIX_BYTES);
      } catch {
        continue;
      }
      const ftypOffset = findFtypOffset(head, entry.size);
      if (ftypOffset >= 0) {
        hits.push({
          entry,
          ftypOffset,
          score: scoreTexCandidate(entry.path),
        });
      }
    }
    if (!hits.length) return null;
    hits.sort((a, b) => b.score - a.score || b.entry.size - a.entry.size);
    const best = hits[0];
    const full = await readPkgEntryAt(readAt, size, best.entry);
    return full.subarray(best.ftypOffset);
  } catch {
    return null;
  } finally {
    await fh.close();
  }
}

/**
 * Detect embedded MP4 inside a loose scene directory (`.tex` or `.mp4` files).
 */
export function findEmbeddedMp4InDir(dirPath) {
  if (!dirPath || !existsSync(dirPath)) return { found: false };
  const normDir = resolve(dirPath);
  let realDir;
  try {
    realDir = realpathSync.native(normDir);
  } catch {
    return { found: false };
  }

  const hits = [];
  const walk = (sub, depth) => {
    if (depth > 4) return;
    let names;
    try {
      names = readdirSync(sub ? join(normDir, sub) : normDir);
    } catch {
      return;
    }
    for (const name of names) {
      const rel = sub ? `${sub}/${name}` : name;
      const abs = resolve(normDir, rel);
      if (!abs.startsWith(normDir + sep)) continue;
      let lst;
      try {
        lst = lstatSync(abs);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) continue;
      if (lst.isDirectory()) {
        walk(rel, depth + 1);
      } else if (lst.isFile() && /\.(tex|mp4)$/i.test(name)) {
        try {
          const real = realpathSync.native(abs);
          if (!real.startsWith(realDir + sep)) continue;
          const fd = openSync(real, 'r');
          try {
            const take = Math.min(lst.size, SCENE_VIDEO_PREFIX_BYTES);
            const buf = Buffer.allocUnsafe(take);
            const got = readSync(fd, buf, 0, take, 0);
            const ftypOffset = findFtypOffset(buf.subarray(0, got), lst.size);
            if (ftypOffset >= 0) {
              hits.push({
                entryPath: rel,
                filePath: real,
                ftypOffset,
                size: lst.size - ftypOffset,
                score: scoreTexCandidate(rel),
              });
            }
          } finally {
            closeSync(fd);
          }
        } catch {
          /* skip unreadable */
        }
      }
    }
  };
  walk('', 0);
  if (!hits.length) return { found: false };
  hits.sort((a, b) => b.score - a.score || b.size - a.size);
  return { found: true, ...hits[0] };
}

export function extractEmbeddedMp4FromDir(dirPath) {
  const hit = findEmbeddedMp4InDir(dirPath);
  if (!hit.found || !hit.filePath) return null;
  try {
    const raw = readFileSync(hit.filePath);
    return new Uint8Array(raw.buffer, raw.byteOffset + hit.ftypOffset, raw.byteLength - hit.ftypOffset);
  } catch {
    return null;
  }
}

// ── Virtual MP4 Faststart Layout (zero-copy Range serving for tail-moov MP4s) ──

const VFS_EXTS = new Set(['mp4', 'm4v', 'mov']);
const VFS_MAX_MOOV = 8 * 1024 * 1024;
const VFS_BAIL_MARKERS = ['moof', 'mvex', 'traf', 'tfhd', 'tfdt', 'trun', 'saio', 'senc', 'mfra', 'tfra']
  .map((t) => Buffer.from(t, 'latin1'));
const VFS_CACHE = new Map();
const VFS_CACHE_MAX = 24;

function vfsBoxAt(buf, off, limit) {
  if (off + 8 > limit) return null;
  const size32 = buf.readUInt32BE(off);
  const type = buf.toString('latin1', off + 4, off + 8);
  let size = size32;
  let header = 8;
  if (size32 === 1) {
    if (off + 16 > limit) return null;
    size = Number(buf.readBigUInt64BE(off + 8));
    header = 16;
  } else if (size32 === 0) {
    size = limit - off;
  }
  if (!Number.isSafeInteger(size) || size < header || off + size > limit) return null;
  return { start: off, size, header, type, end: off + size };
}

function vfsListBoxes(buf, start, end) {
  const out = [];
  let off = start;
  while (off < end) {
    const b = vfsBoxAt(buf, off, end);
    if (!b) return null;
    out.push(b);
    off = b.end;
  }
  return off === end ? out : null;
}

function vfsChild(buf, parent, type) {
  const kids = vfsListBoxes(buf, parent.start + parent.header, parent.end);
  return kids ? kids.find((b) => b.type === type) || null : null;
}

export function analyzeMp4VirtualFaststart(abs) {
  const ext = extname(abs || '').replace(/^\./, '').toLowerCase();
  if (!VFS_EXTS.has(ext)) return { kind: 'none' };
  let st;
  try {
    st = statSync(abs);
    if (!st.isFile() || st.size < 16) return { kind: 'none' };
  } catch {
    return { kind: 'none' };
  }
  const key = `${abs}|${st.size}|${Math.round(st.mtimeMs)}`;
  if (VFS_CACHE.has(key)) return VFS_CACHE.get(key);

  let fd = -1;
  try {
    fd = openSync(abs, 'r');
    const head = Buffer.alloc(16);
    const boxes = [];
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, head, 0, 16, off);
      if (n < 8) return { kind: 'none' };
      const size32 = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      let size = size32;
      let header = 8;
      if (size32 === 1) {
        if (n < 16) return { kind: 'none' };
        size = Number(head.readBigUInt64BE(8));
        header = 16;
      } else if (size32 === 0) {
        size = st.size - off;
      }
      if (!Number.isSafeInteger(size) || size < header || off + size > st.size) return { kind: 'none' };
      boxes.push({ start: off, size, end: off + size, type });
      off += size;
      if (boxes.length > 64) return { kind: 'none' };
    }
    if (off !== st.size) return { kind: 'none' };
    const moov = boxes.find((b) => b.type === 'moov');
    const mdats = boxes.filter((b) => b.type === 'mdat');
    if (!moov || mdats.length !== 1) return { kind: 'none' };
    const mdat = mdats[0];
    if (moov.start < mdat.start) {
      const res = { kind: 'plain' };
      VFS_CACHE.set(key, res);
      return res;
    }
    if (moov.size > VFS_MAX_MOOV) return { kind: 'none' };
    const moovBuf = Buffer.alloc(moov.size);
    if (readSync(fd, moovBuf, 0, moov.size, moov.start) !== moov.size) return { kind: 'none' };
    for (const marker of VFS_BAIL_MARKERS) {
      if (moovBuf.includes(marker)) return { kind: 'none' };
    }
    const moovBox = vfsBoxAt(moovBuf, 0, moovBuf.length);
    if (!moovBox || moovBox.type !== 'moov') return { kind: 'none' };
    const topKids = vfsListBoxes(moovBuf, moovBox.start + moovBox.header, moovBox.end);
    if (!topKids) return { kind: 'none' };
    const tables = [];
    for (const trak of topKids.filter((b) => b.type === 'trak')) {
      const mdia = vfsChild(moovBuf, trak, 'mdia');
      const minf = mdia ? vfsChild(moovBuf, mdia, 'minf') : null;
      const stbl = minf ? vfsChild(moovBuf, minf, 'stbl') : null;
      if (!stbl) return { kind: 'none' };
      const stblKids = vfsListBoxes(moovBuf, stbl.start + stbl.header, stbl.end);
      if (!stblKids) return { kind: 'none' };
      for (const box of stblKids) {
        if (box.type !== 'stco' && box.type !== 'co64') continue;
        const wide = box.type === 'co64';
        if (box.size < box.header + 8) return { kind: 'none' };
        const count = moovBuf.readUInt32BE(box.start + 12);
        const entriesStart = box.start + 16;
        if (entriesStart + count * (wide ? 8 : 4) > box.end) return { kind: 'none' };
        tables.push({ wide, count, entriesStart });
      }
    }
    if (!tables.length) return { kind: 'none' };
    const patchedBuf = Buffer.from(moovBuf);
    const delta = moov.size;
    for (const t of tables) {
      const step = t.wide ? 8 : 4;
      for (let i = 0; i < t.count; i++) {
        const at = t.entriesStart + i * step;
        const old = t.wide ? Number(patchedBuf.readBigUInt64BE(at)) : patchedBuf.readUInt32BE(at);
        if (!(old >= mdat.start && old < mdat.end)) return { kind: 'none' };
        const next = old + delta;
        if (t.wide) {
          if (!Number.isSafeInteger(next)) return { kind: 'none' };
          patchedBuf.writeBigUInt64BE(BigInt(next), at);
        } else {
          if (next > 0xffffffff) return { kind: 'none' };
          patchedBuf.writeUInt32BE(next, at);
        }
      }
    }
    const segments = [];
    let v = 0;
    for (const b of boxes) {
      if (b === moov) continue;
      if (b === mdat) {
        segments.push({ vStart: v, len: moov.size, srcStart: -1, buf: patchedBuf });
        v += moov.size;
      }
      segments.push({ vStart: v, len: b.size, srcStart: b.start, buf: null });
      v += b.size;
    }
    if (v !== st.size) return { kind: 'none' };
    const res = { kind: 'virtual', size: st.size, segments };
    if (VFS_CACHE.size >= VFS_CACHE_MAX) {
      const oldest = VFS_CACHE.keys().next().value;
      if (oldest !== undefined) VFS_CACHE.delete(oldest);
    }
    VFS_CACHE.set(key, res);
    return res;
  } catch {
    return { kind: 'none' };
  } finally {
    if (fd >= 0) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}
