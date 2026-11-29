// Antigravity's private wire format is versioned by our parser. Decode only usage
// metadata; unknown fields are skipped without recursively parsing prompt bodies.
type Field = { number: number; value: bigint | Buffer };
const MAX_METADATA_BYTES = 32 * 1024 * 1024;
function varint(data: Buffer, cursor: { offset: number }): bigint {
  let value = 0n;
  for (let shift = 0; shift < 70; shift += 7) {
    if (cursor.offset >= data.length) throw new Error('Truncated protobuf varint');
    const byte = data[cursor.offset++];
    if (shift === 63 && (byte & 127) > 1) throw new Error('Protobuf integer overflow');
    value |= BigInt(byte & 127) << BigInt(shift);
    if (byte < 128) return value;
  }
  throw new Error('Protobuf integer overflow');
}
function fields(data: Buffer): Field[] {
  if (data.length > MAX_METADATA_BYTES) throw new Error('Antigravity metadata exceeds size limit');
  const result: Field[] = []; const cursor = { offset: 0 };
  while (cursor.offset < data.length) {
    const tag = varint(data, cursor); const number = Number(tag >> 3n); const wire = Number(tag & 7n);
    if (!Number.isSafeInteger(number) || number <= 0 || number > 536870911) throw new Error('Invalid protobuf field');
    if (wire === 0) result.push({ number, value: varint(data, cursor) });
    else {
      const length = wire === 1 ? 8 : wire === 5 ? 4 : wire === 2 ? Number(varint(data, cursor)) : -1;
      if (!Number.isSafeInteger(length) || length < 0 || length > data.length - cursor.offset) throw new Error('Invalid protobuf length or wire type');
      if (wire === 2) result.push({ number, value: data.subarray(cursor.offset, cursor.offset + length) });
      cursor.offset += length;
    }
  }
  return result;
}
function bytes(list: Field[], number: number): Buffer | undefined {
  const value = [...list].reverse().find(field => field.number === number && Buffer.isBuffer(field.value))?.value;
  return Buffer.isBuffer(value) ? value : undefined;
}
function text(list: Field[], number: number): string | undefined {
  const value = bytes(list, number)?.toString('utf8').trim(); return value || undefined;
}
function count(list: Field[], number: number): number {
  const value = [...list].reverse().find(field => field.number === number && typeof field.value === 'bigint')?.value;
  if (typeof value !== 'bigint') return 0;
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Unsafe Antigravity token counter');
  return Number(value);
}
function timestamp(data: Buffer | undefined): string | undefined {
  if (!data) return undefined;
  const list = fields(data); const seconds = count(list, 1); const nanos = count(list, 2);
  if (!seconds) return undefined;
  if (nanos >= 1_000_000_000) throw new Error('Invalid Antigravity timestamp');
  const date = new Date(seconds * 1000 + Math.floor(nanos / 1_000_000));
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid Antigravity timestamp');
  return date.toISOString();
}
export interface AntigravityUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  modelId?: number;
  identities: string[];
  mirrorIdentities: string[];
}
function usage(data: Buffer): AntigravityUsage | undefined {
  const list = fields(data);
  if (!list.some(field => [2, 3, 4, 5, 9, 10].includes(field.number) && typeof field.value === 'bigint')) return undefined;
  const inputTokens = count(list, 2); const outputTokens = Math.max(count(list, 3), count(list, 9) + count(list, 10));
  const cacheWriteTokens = count(list, 4); const cacheReadTokens = count(list, 5);
  const totalTokens = inputTokens + outputTokens + cacheWriteTokens + cacheReadTokens;
  if (!Number.isSafeInteger(totalTokens)) throw new Error('Unsafe Antigravity total');
  const responseIdentities = [11, 12].flatMap(number => { const value = text(list, number); return value ? [`${number}:${value}`] : []; });
  const message = text(list, 7);
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens, modelId: count(list, 1) || undefined,
    // A logical message may span multiple paid retry attempts. Response IDs take
    // precedence so sharing a message ID cannot collapse independent attempts.
    identities: responseIdentities.length ? responseIdentities : message ? [`7:${message}`] : [],
    mirrorIdentities: [...(message ? [`7:${message}`] : []), ...responseIdentities] };
}
export function usageSignature(value: AntigravityUsage): string {
  return [value.modelId ?? '', value.inputTokens, value.outputTokens, value.cacheReadTokens, value.cacheWriteTokens].join(':');
}
function attempts(list: Field[], primaryNumber: number, retryNumber: number): AntigravityUsage[] {
  const primaryBytes = bytes(list, primaryNumber); const primary = primaryBytes ? usage(primaryBytes) : undefined;
  const retries = list.filter(field => field.number === retryNumber && Buffer.isBuffer(field.value)).flatMap(field => {
    const data = bytes(fields(field.value as Buffer), 2); const value = data ? usage(data) : undefined; return value ? [value] : [];
  });
  if (primary) {
    const mirror = retries.findIndex(retry => usageSignature(primary) === usageSignature(retry)
      && retry.mirrorIdentities.every(id => primary.mirrorIdentities.includes(id)));
    if (mirror >= 0) retries.splice(mirror, 1);
  }
  return [...(primary ? [primary] : []), ...retries];
}
export interface AntigravityMetadata {
  usages: AntigravityUsage[];
  model?: string;
  timestamp?: string;
  stepIndices: number[];
  generationId?: string;
}
export function parseAntigravityMetadata(hex: string, kind: 'generation' | 'step'): AntigravityMetadata {
  if (hex.length > MAX_METADATA_BYTES * 2 || hex.length % 2 || !/^[a-f\d]*$/i.test(hex)) throw new Error('Invalid Antigravity metadata bytes');
  const root = fields(Buffer.from(hex, 'hex'));
  if (kind === 'step') {
    const info = bytes(root, 24); const model = info ? fields(info) : [];
    return { usages: attempts(root, 9, 28), model: text(model, 12) ?? text(model, 8), timestamp: timestamp(bytes(root, 8) ?? bytes(root, 1)), stepIndices: [] };
  }
  const chatBytes = bytes(root, 1); if (!chatBytes) throw new Error('Unsupported Antigravity generation schema');
  const chat = fields(chatBytes); const generationInfo = bytes(chat, 9);
  const stepIndices: number[] = [];
  for (const field of root.filter(field => field.number === 2)) {
    if (typeof field.value === 'bigint') {
      if (field.value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Unsafe Antigravity step index'); stepIndices.push(Number(field.value));
    } else {
      const cursor = { offset: 0 };
      while (cursor.offset < field.value.length) {
        const value = varint(field.value, cursor); if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Unsafe Antigravity step index'); stepIndices.push(Number(value));
      }
    }
  }
  return { usages: attempts(chat, 4, 17), model: text(chat, 19) ?? text(chat, 21),
    timestamp: generationInfo ? timestamp(bytes(fields(generationInfo), 4)) : undefined, stepIndices, generationId: text(root, 4) };
}
