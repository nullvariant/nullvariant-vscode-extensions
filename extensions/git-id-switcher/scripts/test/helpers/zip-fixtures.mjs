/**
 * Zip files written by hand for the tests of the VSIX scripts: entries with
 * given names and contents (stored or deflated), repeated names, extra
 * fields, and an archive comment, none of which a zip tool would write on request.
 */
import { crc32, deflateRawSync } from 'node:zlib';

const LOCAL_HEADER_SIZE = 30;
const CENTRAL_HEADER_SIZE = 46;
const END_RECORD_SIZE = 22;
const LOCAL_SIGNATURE = 0x04_03_4B_50;
const CENTRAL_SIGNATURE = 0x02_01_4B_50;
const END_SIGNATURE = 0x06_05_4B_50;
const VERSION_NEEDED = 20;
const METHOD_STORED = 0;
const METHOD_DEFLATED = 8;
const UNICODE_PATH_FIELD_ID = 0x70_75;

/** The Info-ZIP Unicode Path extra field (id 0x7075) naming an entry `unicodeName`. */
export function unicodePathField(headerName, unicodeName, headerNameCrc = crc32(Buffer.from(headerName))) {
  const body = Buffer.concat([Buffer.from([1]), Buffer.alloc(4), Buffer.from(unicodeName)]);
  body.writeUInt32LE(headerNameCrc, 1);
  const field = Buffer.alloc(4);
  field.writeUInt16LE(UNICODE_PATH_FIELD_ID, 0);
  field.writeUInt16LE(body.length, 2);
  return Buffer.concat([field, body]);
}

/**
 * A zip of entries, in order, duplicates kept. An entry is a name or
 * `{ name, data, extra, deflate }`; a name ending in `/` is a directory entry.
 * `comment` is the archive comment.
 */
export function buildZip(entries, { comment = Buffer.alloc(0) } = {}) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  for (const entry of entries) {
    const { name, data = Buffer.alloc(0), extra = Buffer.alloc(0), deflate = false } =
      typeof entry === 'string' ? { name: entry } : entry;
    const nameBytes = Buffer.from(name, 'utf8');
    const content = Buffer.from(data);
    const stored = deflate ? deflateRawSync(content) : content;
    const method = deflate ? METHOD_DEFLATED : METHOD_STORED;
    const checksum = crc32(content);

    const local = Buffer.alloc(LOCAL_HEADER_SIZE);
    local.writeUInt32LE(LOCAL_SIGNATURE, 0);
    local.writeUInt16LE(VERSION_NEEDED, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);

    const central = Buffer.alloc(CENTRAL_HEADER_SIZE);
    central.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    central.writeUInt16LE(VERSION_NEEDED, 4);
    central.writeUInt16LE(VERSION_NEEDED, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(localOffset, 42);

    localParts.push(local, nameBytes, stored);
    centralParts.push(central, nameBytes, extra);
    localOffset += local.length + nameBytes.length + stored.length;
  }
  const directory = Buffer.concat(centralParts);
  const end = Buffer.alloc(END_RECORD_SIZE);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(localOffset, 16);
  end.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...localParts, directory, end, comment]);
}
