import assert from 'node:assert/strict';
import test from 'node:test';
import { createPipe } from './transport.mjs';

test('an explicitly owned whole chunk retains buffer identity and can be transferred', async () => {
  const pipe = createPipe({ transferOwnership: true });
  const ready = pipe.read(8);
  const bytes = Uint8Array.of(1, 2, 3);
  const accepted = pipe.write(bytes);
  const delivered = await ready;
  assert.equal(delivered, bytes);
  const transferred = structuredClone(delivered, { transfer: [delivered.buffer] });
  assert.deepEqual([...transferred], [1, 2, 3]);
  assert.equal(bytes.byteLength, 0);
  await accepted;

  const next = Uint8Array.of(4);
  const nextAccepted = pipe.write(next);
  assert.equal(await pipe.read(1), next);
  await nextAccepted;
  pipe.close();
  assert.equal(await pipe.read(1), null);
});

test('default, non-owning, and shared chunks keep copy semantics', async () => {
  const array = Uint8Array.of(0, 1, 2, 3);
  const sharedView = new Uint8Array(new SharedArrayBuffer(3));
  sharedView.set([1, 2, 3]);
  for (const [pipe, source] of [
    [createPipe(), array],
    [createPipe({ transferOwnership: true }), array.subarray(1)],
    [createPipe({ transferOwnership: true }), array.subarray(0, 3)],
    [createPipe({ transferOwnership: true }), sharedView],
  ]) {
    const written = pipe.write(source);
    const received = await pipe.read(8);
    assert.notEqual(received.buffer, source.buffer);
    const values = structuredClone(received, { transfer: [received.buffer] });
    assert.deepEqual([...values], [...source]);
    await written;
  }
});

test('a split chunk keeps unread bytes available and acknowledges the last byte', async () => {
  const pipe = createPipe({ transferOwnership: true });
  const bytes = Uint8Array.of(1, 2, 3, 4);
  let accepted = false;
  const written = pipe.write(bytes).then(() => { accepted = true; });
  for (const [capacity, expected] of [[1, [1]], [2, [2, 3]], [1, [4]]]) {
    assert.equal(accepted, false);
    const part = await pipe.read(capacity);
    assert.notEqual(part.buffer, bytes.buffer);
    const received = structuredClone(part, { transfer: [part.buffer] });
    assert.deepEqual([...received], expected);
  }
  await written;
  assert.equal(accepted, true);
  assert.deepEqual([...bytes], [1, 2, 3, 4]);
});

test('failure rejects a waiting reader or an outstanding write and preserves the cause', async () => {
  const error = new Error('cancelled');
  const reading = createPipe({ transferOwnership: true });
  const read = reading.read(4);
  reading.fail(error);
  await assert.rejects(read, cause => cause === error);

  const writing = createPipe({ transferOwnership: true });
  const write = writing.write(Uint8Array.of(1, 2));
  await writing.read(1);
  writing.fail(error);
  await assert.rejects(write, cause => cause === error);
  await assert.rejects(writing.read(1), cause => cause === error);
});
