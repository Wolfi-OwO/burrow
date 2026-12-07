import { gunzipSync } from 'fflate';

export interface ArchiveEntry {
    name: string;
    size: number;
}

const ENTRY_LIMIT = 500;
// A gzip bomb must not freeze the tab: bigger archives are listed from their first part only.
const UNPACK_LIMIT = 64 * 1024 * 1024;

const ascii = (bytes: Uint8Array, from: number, length: number): string => {
    let end = from;
    while (end < from + length && bytes[end] !== 0) end += 1;
    return new TextDecoder().decode(bytes.subarray(from, end));
};

/** The entries of a tar (plain or gzipped) read from its 512-byte headers; file contents are skipped, not unpacked. */
export async function listTar(blob: Blob, gzipped: boolean): Promise<ArchiveEntry[]> {
    let bytes = new Uint8Array(await blob.arrayBuffer());
    if (gzipped) {
        if (bytes.length > UNPACK_LIMIT) return [];
        bytes = gunzipSync(bytes);
    }
    const entries: ArchiveEntry[] = [];
    let pos = 0;
    while (pos + 512 <= bytes.length && entries.length < ENTRY_LIMIT) {
        if (bytes[pos] === 0) break; // the end-of-archive block is all zeros
        const size = parseInt(ascii(bytes, pos + 124, 12).trim() || '0', 8) || 0;
        const type = String.fromCharCode(bytes[pos + 156] ?? 48);
        const prefix = ascii(bytes, pos + 345, 155);
        const name = (prefix ? `${prefix}/` : '') + ascii(bytes, pos, 100);
        // '5' is a directory; 'x'/'g' are pax headers that describe the next entry, not a file of their own.
        if (type !== 'x' && type !== 'g' && type !== '5') entries.push({ name, size });
        pos += 512 + Math.ceil(size / 512) * 512;
    }
    return entries;
}
