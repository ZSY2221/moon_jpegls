import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createByteDigest, hashBlobInWindows } from './byte-digest.mjs';

test('incremental SHA-256 matches published empty, abc, and million-a vectors', () => {
  for (const [input, sha256] of [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['a'.repeat(1_000_000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'],
  ]) {
    const bytes = Buffer.from(input);
    const digest = createByteDigest();
    for (let offset = 0; offset < bytes.length; offset += 4095) digest.update(bytes.subarray(offset, offset + 4095));
    assert.deepEqual(digest.finish(), { bytes: bytes.length, sha256 });
  }
});

test('padding and split boundaries match the independent Node implementation', async () => {
  for (const size of [55, 56, 63, 64, 65, 65536 + 17]) {
    const bytes = Buffer.from(Uint8Array.from({ length: size }, (_, i) => i % 253));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    for (const step of [1, 7, 55, 56, 63, 64, 65]) {
      const digest = createByteDigest();
      for (let offset = 0; offset < size; offset += step) digest.update(bytes.subarray(offset, offset + step));
      assert.deepEqual(digest.finish(), { bytes: size, sha256 });
    }
    const input = new Blob([bytes]);
    input.arrayBuffer = () => assert.fail('whole original requested');
    assert.equal(await hashBlobInWindows(input), sha256);
  }
});
