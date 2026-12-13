// Independent oracle for Java's positive Murmur2 hash on a UTF-8 UUID.
// UUIDs are 36 bytes, so there is no trailing partial four-byte block.
function partition(orderId: string) {
  const bytes = Buffer.from(orderId);
  const m = 0x5bd1e995;
  let hash = 0x9747b28c ^ bytes.length;
  for (let i = 0; i < bytes.length; i += 4) {
    const k = Math.imul(bytes.readUInt32LE(i), m);
    hash = Math.imul(hash, m) ^ Math.imul(k ^ (k >>> 24), m);
  }
  hash = Math.imul(hash ^ (hash >>> 13), m);
  return ((hash ^ (hash >>> 15)) & 0x7fffffff) % 3;
}

export function keysForPartition(count: number, target: number) {
  const keys: string[] = [];
  for (let n = 1; n <= 10000 && keys.length < count; n++) {
    const id = '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
    if (partition(id) === target) keys.push(id);
  }
  if (keys.length !== count) throw new Error('Not enough test keys for partition ' + target);
  return keys;
}
