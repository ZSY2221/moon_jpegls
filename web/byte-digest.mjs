import { sha256 } from './vendor/noble-hashes/sha2.js';
import { bytesToHex } from './vendor/noble-hashes/utils.js';

export function createByteDigest() {
  const state = sha256.create();
  let bytes = 0;
  return {
    get bytes() { return bytes; },
    update(data) {
      state.update(data);
      bytes += data.byteLength;
    },
    finish() { return { bytes, sha256: bytesToHex(state.digest()) }; },
  };
}

export async function hashBlobInWindows(blob) {
  const digest = createByteDigest();
  for (let start = 0; start < blob.size; start += 65536) {
    const end = Math.min(start + 65536, blob.size);
    const window = new Uint8Array(await blob.slice(start, end).arrayBuffer());
    if (window.byteLength !== end - start) throw new Error('Input file changed while hashing');
    digest.update(window);
  }
  return digest.finish().sha256;
}
