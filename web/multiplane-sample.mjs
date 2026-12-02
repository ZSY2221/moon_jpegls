import { loadMultiplaneInputs, multiplanePlannerInput, openMultiplane } from './multiplane.mjs';

const geometry = Object.freeze({ width: 80, height: 54, bits: 12, maxval: 4095 });
const sensors = [
  { id: 11, name: 'Temperature', scale: '-0.25', offset: '275', unit: 'K', epsilon: '0.74999999999999' },
  { id: 4, name: 'Height', scale: '0.5', offset: '-100', unit: 'm', epsilon: '1.50' },
  { id: 19, name: 'Count', scale: '1.5', offset: '0', unit: 'count', epsilon: '0' },
];
const manual = Object.freeze([
  Object.freeze({ componentIds: Object.freeze([11, 4]), interleave: 2 }),
  Object.freeze({ componentIds: Object.freeze([19]), interleave: 0 }),
]);

export function makeMultiplaneSample() {
  const { width, height, maxval } = geometry;
  const entries = sensors.map(({ id, name, ...physical }, component) => {
    const raw = new Uint8Array(width * height * 2);
    const storage = new DataView(raw.buffer);
    for (let i = 0; i < width * height; i++) {
      const x = i % width;
      const y = Math.floor(i / width);
      const sample = (29 * x + 23 * y + 7 * ((x ^ (y + id)) & 31) + component * 1051) & maxval;
      storage.setUint16(2 * i, sample, true);
    }
    const file = new File([raw], `synthetic-component-${id}.u16le`, { type: 'application/octet-stream' });
    return { id, name, file, format: 'raw-u16le', physical: { ...physical, source: 'user_declared' } };
  });
  const file = new File(entries.map((entry) => entry.file), 'synthetic-sensor-planes.raw',
    { type: 'application/octet-stream' });
  file.moonjlsMeta = {
    multiBudgetSource: { entries, geometry, manual, provenance: 'synthetic / user_declared' },
    channelRoles: entries.map(({ id }) => `ID ${id}`), composite: false,
  };
  return file;
}

export async function openMultiplaneSample(file, core, signal) {
  const { entries, geometry, manual, provenance } = file.moonjlsMeta.multiBudgetSource;
  const snapshot = await loadMultiplaneInputs(entries, { ...geometry, signal, provenance });
  const plans = core.planRasterScans(multiplanePlannerInput(snapshot, manual));
  const plan = plans.find(({ scans }) => scans.length === manual.length && scans.every((scan, index) =>
    scan.interleave === manual[index].interleave && scan.componentIds.length === manual[index].componentIds.length &&
    scan.componentIds.every((id, component) => id === manual[index].componentIds[component])));
  return openMultiplane(snapshot, core, plan);
}
