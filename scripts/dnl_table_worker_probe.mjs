export const dnlTableFixtures = Object.freeze({
  tableHex: 'ffd8fff80009020701c9d4dfeaffd9',
  externalHex: 'ffd8fff7000b020000000401011100ffda0008010107000000a780ffdc00040001ffd9',
  localHex: 'ffd8fff7000b020000000401011100fff800090207010a141e28ffda0008010107000000a780ffdc00040001ffd9',
  // MoonJLS encoded [0, 3, 1, 2, 1, 1, 0, 3] once; the pinned wire is decoded with table ID 7.
  workerHex: 'ffd8fff7000b020000000401011100ffda0008010107000000a7a7b0ffdc00040002ffd9',
});

// This function also runs inside a Chrome page through Playwright, so all its runtime dependencies are local.
export async function verifyDnlTableWorker({ backend, clientUrl, chunk, tableHex, workerHex }) {
  const { startWorker } = await import(clientUrl);
  const bytes = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));
  const wire = bytes(workerHex);
  const tableStream = bytes(tableHex);
  const eoi = wire.length - 2;
  const expected = [[201, 234, 212, 223], [212, 212, 201, 234]];
  const jobs = [];
  const check = (condition, message) => {
    if (!condition) throw new Error(`${backend}, ${chunk} B: ${message}`);
  };
  const gate = () => {
    let open;
    const promise = new Promise((resolve) => { open = resolve; });
    return { promise, open };
  };
  const firstRow = gate();
  const heldAck = gate();
  const releasedAck = gate();
  const waitForMessageTurn = () => new Promise((resolve) => setTimeout(resolve, 20));

  const start = (callbacks) => {
    const source = { offset: 0, reads: 0 };
    const job = startWorker({
      mode: 'decode', backend, tableStream, inputChunkSize: chunk, maxBatchBytes: 16,
      read(size) {
        source.reads++;
        const offset = source.offset;
        if (offset === wire.length) return null;
        // Separate EOI so a held first row also tests the provisional delivery boundary.
        source.offset = Math.min(offset + size, offset < eoi ? eoi : wire.length);
        return wire.slice(offset, source.offset);
      },
      ...callbacks,
    });
    job.result.catch(() => {});
    jobs.push(job);
    return { job, source };
  };
  const rowPayload = (event) => {
    const row = event.row ?? event.samples;
    const index = event.index ?? event.startIndex;
    check(row instanceof Uint16Array && row.length === 4, 'expected one four-sample scalar row');
    check(event.width === 4 && event.height === 2 && event.mappingSelector === 7, 'resolved row metadata differs');
    const samples = [...row];
    check(samples.join() === expected[index]?.join(), `row ${index} has unexpected mapped samples`);
    const payloadBytes = row.buffer.byteLength;
    check(event.stats.outputQueueBytes === payloadBytes, `row ${index} queue differs from transferred payload`);
    return { type: event.type, index, samples, payloadBytes, queueBytes: event.stats.outputQueueBytes, peakBytes: event.stats.outputPeakBytes };
  };
  const run = async () => {
    const old = { row: null, lateEvents: 0, lateAcks: 0 };
    const cancelled = start({
      async onEvent(event) {
        if (old.row) old.lateEvents++;
        if (event.type === 'row' && !old.row) {
          old.row = rowPayload(event);
          firstRow.open();
          await heldAck.promise;
          releasedAck.open();
        }
      },
      onAck() { if (old.row) old.lateAcks++; },
    });
    const cancellation = cancelled.job.result.then(
      () => ({ status: 'done' }),
      (error) => ({ status: 'rejected', code: error.code, message: error.message }),
    );
    await Promise.race([firstRow.promise, cancellation.then((result) => {
      throw new Error(`Worker finished before first row: ${JSON.stringify(result)}`);
    })]);
    const heldReads = cancelled.source.reads;
    check(cancelled.source.offset === eoi && old.row.index === 0, 'first row must precede EOI');
    check(old.row.peakBytes === old.row.payloadBytes, 'first row peak differs from its payload');
    cancelled.job.pause();
    await waitForMessageTurn();
    check(cancelled.source.reads === heldReads, 'source advanced during a paused row ACK');
    cancelled.job.cancel();

    const rows = [];
    const acknowledgements = [];
    const restarted = start({
      onEvent(event) {
        if (event.type === 'row' || event.type === 'rows') rows.push(rowPayload(event));
      },
      onAck(event) {
        if (event.type === 'row' || event.type === 'rows') acknowledgements.push(event.index ?? event.startIndex);
      },
    });
    const cancelledResult = await cancellation;
    check(cancelledResult.code === 'Cancelled', `expected Cancelled, received ${JSON.stringify(cancelledResult)}`);
    heldAck.open();
    await releasedAck.promise;
    const done = await restarted.job.result;
    check(cancelled.source.reads === heldReads && old.lateEvents === 0 && old.lateAcks === 0, 'cancelled Worker produced a late read, event or ACK');
    check(done.type === 'done' && done.backend === backend, 'restarted Worker did not finish on the selected backend');
    check(rows.length === 2 && rows[0].type === 'row' && rows[1].type === 'rows', 'restarted Worker lost the standalone or batched row');
    check(acknowledgements.join() === '0,1', 'restarted Worker did not ACK both rows in order');
    check(done.frameInfo.height === 2 && done.scans[0].completed && done.scans[0].mappingSelectors[0] === 7, 'completed scan metadata differs');
    check(done.structure.eoiOffset === eoi && done.structure.markers.some(marker => marker.code === 0xdc && marker.offset === eoi - 6), 'DNL or EOI marker metadata differs');
    check(done.stats.inputConsumed === wire.length && done.stats.outputProduced === 8 && done.stats.rows === 2, 'terminal counts differ');
    check(done.stats.outputQueueBytes === 0, 'restarted Worker left bytes in its terminal queue');
    const expectedPeak = rows[1].payloadBytes + rows[0].payloadBytes;
    check(rows[1].peakBytes === expectedPeak && done.stats.outputPeakBytes === expectedPeak, 'peak must include the batch and its source row');
    check(tableStream.join() === bytes(tableHex).join(), 'Worker changed the reusable C.4 wire bytes');

    const sinkError = new Error('intentional DNL/C.4 sink failure');
    let failedRows = 0;
    let failedAcks = 0;
    const failed = start({
      onEvent(event) {
        if (event.type !== 'row') return;
        rowPayload(event);
        failedRows++;
        throw sinkError;
      },
      onAck(event) { if (event.type === 'row') failedAcks++; },
    });
    const cause = await failed.job.result.then(() => null, (error) => error);
    check(cause === sinkError && failedRows === 1 && failedAcks === 0 && failed.source.offset === eoi, 'sink failure did not stop the first provisional row');
    return {
      status: 'passed', backend, chunk, tableTransport: 'C.4 bytes loaded in each Worker',
      cancelled: { status: cancelledResult.code, reads: heldReads, firstRow: old.row, lateEvents: old.lateEvents, lateAcks: old.lateAcks },
      restarted: { rows, acknowledgements, inputConsumed: done.stats.inputConsumed, queueBytes: done.stats.outputQueueBytes, peakBytes: done.stats.outputPeakBytes },
      sinkFailure: { message: cause.message, rows: failedRows, acknowledgements: failedAcks },
    };
  };

  let timeout;
  const deadline = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error(`${backend}, ${chunk} B: DNL/C.4 Worker probe timed out`)), 10_000);
  });
  try {
    return await Promise.race([run(), deadline]);
  } finally {
    clearTimeout(timeout);
    for (const job of jobs) job.cancel();
    heldAck.open();
  }
}
