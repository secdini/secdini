import { inflateRawSync } from 'node:zlib';

/**
 * Just enough of the zip format to pull one file out of an archive.
 *
 * A Python wheel is a zip, and the plate model is distributed inside one. Zip
 * is read from the end: the central directory lists what the archive holds and
 * where each entry starts, which beats scanning several megabytes hunting for
 * local headers.
 */
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const MAX_COMMENT = 0xffff;

export interface ZipEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  method: number;
  localHeaderOffset: number;
}

export function listZipEntries(archive: Buffer): ZipEntry[] {
  const limit = Math.min(archive.length, MAX_COMMENT + 22);
  let eocd = -1;
  for (let i = archive.length - 22; i >= archive.length - limit; i -= 1) {
    if (i >= 0 && archive.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip archive: no end-of-central-directory record');

  const entryCount = archive.readUInt16LE(eocd + 10);
  let offset = archive.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];

  for (let i = 0; i < entryCount; i += 1) {
    if (archive.readUInt32LE(offset) !== CENTRAL_SIGNATURE) break;
    const method = archive.readUInt16LE(offset + 10);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const uncompressedSize = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const localHeaderOffset = archive.readUInt32LE(offset + 42);
    const name = archive.toString('utf8', offset + 46, offset + 46 + nameLength);

    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function readZipEntry(archive: Buffer, entry: ZipEntry): Buffer {
  // The local header repeats the name and extra fields, and its extra field
  // length can differ from the central directory's, so it must be read here
  // rather than assumed.
  const nameLength = archive.readUInt16LE(entry.localHeaderOffset + 26);
  const extraLength = archive.readUInt16LE(entry.localHeaderOffset + 28);
  const start = entry.localHeaderOffset + 30 + nameLength + extraLength;
  const body = archive.subarray(start, start + entry.compressedSize);

  if (entry.method === 0) return Buffer.from(body);
  if (entry.method === 8) return inflateRawSync(body);
  throw new Error(`unsupported zip compression method ${entry.method} for ${entry.name}`);
}

export function extractFromZip(archive: Buffer, predicate: (name: string) => boolean): Buffer | null {
  const entry = listZipEntries(archive).find((candidate) => predicate(candidate.name));
  return entry ? readZipEntry(archive, entry) : null;
}
