import { inflateRawSync } from 'node:zlib';

const END = 0x06054b50;
const ENTRY = 0x02014b50;

function findEnd(buffer) {
  for (let at = buffer.length - 22; at >= Math.max(buffer.length - 65557, 0); at -= 1) if (buffer.readUInt32LE(at) === END) return at;
  throw new Error('不是完整的压缩包');
}

function* entries(buffer) {
  const end = findEnd(buffer);
  let at = buffer.readUInt32LE(end + 16);
  for (let count = buffer.readUInt16LE(end + 10); count > 0; count -= 1) {
    if (buffer.readUInt32LE(at) !== ENTRY) throw new Error('压缩包目录不对');
    const named = at + 46 + buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    yield { name: buffer.toString('utf8', at + 46, named), method: buffer.readUInt16LE(at + 10), data: buffer.subarray(start, start + buffer.readUInt32LE(at + 20)) };
    at = named + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
}

const inflate = ({ method, data }, limit) => (method === 8 ? inflateRawSync(data, { maxOutputLength: Math.max(limit, 1) }) : data);

// 文件头里写的大小可以造假，所以真的解一遍，超过上限就停。
export function assertInflatedSize(buffer, limit) {
  let left = limit;
  for (const entry of entries(buffer)) {
    left -= inflate(entry, left).length;
    if (left < 0) throw new Error('解压后太大');
  }
}

export function readEntry(buffer, name, limit) {
  for (const entry of entries(buffer)) if (entry.name === name) return inflate(entry, limit).toString('utf8');
  return null;
}
