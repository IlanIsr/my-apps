/**
 * XLSX (ZIP) safety check before any spreadsheet parsing (D-019): the
 * archive's real decompressed size is measured by streaming inflation and
 * stopped as soon as a limit is passed — declared sizes are never trusted.
 * Rejects malformed archives, ZIP64, encryption, unknown compression, too
 * many entries and excessive expansion (zip bombs).
 */

import { Inflate } from "fflate";

export const ZIP_LIMITS = {
  entries: 300,
  /** Total decompressed bytes. */
  total: 40 * 1024 * 1024,
  /** Decompressed bytes per entry. */
  entry: 25 * 1024 * 1024,
  /** Decompressed / compressed, for entries over 1 MB decompressed. */
  ratio: 200,
} as const;

export type ZipProblem = "malformed" | "zip64" | "encrypted" | "method" | "entries" | "expanded" | "ratio";

export class ZipRejected extends Error {
  constructor(readonly problem: ZipProblem) {
    super(`zip-${problem}`);
  }
}

const u16 = (b: Uint8Array, o: number) => {
  if (o + 2 > b.length) throw new ZipRejected("malformed");
  return b[o]! | (b[o + 1]! << 8);
};
const u32 = (b: Uint8Array, o: number) => {
  if (o + 4 > b.length) throw new ZipRejected("malformed");
  return (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16)) + b[o + 3]! * 0x1000000;
};

/** Throws `ZipRejected` unless the archive is within the limits; returns the measured totals. */
export function checkZip(bytes: Uint8Array, limits: typeof ZIP_LIMITS = ZIP_LIMITS): { entries: number; total: number } {
  // end of central directory: the last signature within the 64 KB comment window
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipRejected("malformed");
  const count = u16(bytes, eocd + 10);
  const cdOffset = u32(bytes, eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new ZipRejected("zip64");
  if (count === 0) throw new ZipRejected("malformed");
  if (count > limits.entries) throw new ZipRejected("entries");
  let p = cdOffset;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (u32(bytes, p) !== 0x02014b50) throw new ZipRejected("malformed");
    const flags = u16(bytes, p + 8);
    const method = u16(bytes, p + 10);
    const csize = u32(bytes, p + 20);
    const usize = u32(bytes, p + 24);
    const nameLen = u16(bytes, p + 28);
    const extraLen = u16(bytes, p + 30);
    const commentLen = u16(bytes, p + 32);
    const local = u32(bytes, p + 42);
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) throw new ZipRejected("zip64");
    if (flags & 0x1) throw new ZipRejected("encrypted");
    if (method !== 0 && method !== 8) throw new ZipRejected("method");
    if (u32(bytes, local) !== 0x04034b50) throw new ZipRejected("malformed");
    const start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
    if (start + csize > bytes.length) throw new ZipRejected("malformed");
    const data = bytes.subarray(start, start + csize);
    let size = 0;
    if (method === 0) size = csize;
    else {
      const inflater = new Inflate((chunk) => {
        size += chunk.length;
        if (size > limits.entry) throw new ZipRejected("expanded");
        if (total + size > limits.total) throw new ZipRejected("expanded");
      });
      try {
        // fed in slices so a bomb is stopped early, not after allocating it all
        for (let o = 0; o < data.length; o += 64 * 1024) inflater.push(data.subarray(o, o + 64 * 1024), o + 64 * 1024 >= data.length);
        if (data.length === 0) inflater.push(new Uint8Array(0), true);
      } catch (e) {
        if (e instanceof ZipRejected) throw e;
        throw new ZipRejected("malformed");
      }
    }
    if (size > 1024 * 1024 && size / Math.max(1, csize) > limits.ratio) throw new ZipRejected("ratio");
    total += size;
    if (total > limits.total) throw new ZipRejected("expanded");
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries: count, total };
}
