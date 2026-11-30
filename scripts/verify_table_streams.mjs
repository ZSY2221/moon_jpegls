import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { decodeImage, loadCore, loadTableStream } from '../sdk/index.mjs';

const { values } = parseArgs({ options: {
  'native-exe': { type: 'string' }, 'native-wsl': { type: 'string' }, 'charls-probe': { type: 'string' },
} });
const bytes = s => Buffer.from(s, 'hex');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const envelope = (...segments) => Buffer.concat([bytes('ffd8'), ...segments, bytes('ffd9')]);
const presetNames = ['maxval','t1','t2','t3','reset'];
function segment(marker, body) {
  const header = Buffer.from([255, marker, 0, 0]);
  header.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([header, body]);
}
function lse1(fields) {
  const payload = Buffer.alloc(11);
  payload[0] = 1;
  fields.forEach((n, i) => payload.writeUInt16BE(n, 1 + i * 2));
  return segment(248, payload);
}
function lse(table, kind = 2) {
  return segment(248, Buffer.concat([Buffer.of(kind, table.id, table.entryBytes), table.entries]));
}
function fragments(table) {
  const capacity = Math.floor(65530 / table.entryBytes) * table.entryBytes;
  const out = [];
  for (let i = 0; i < table.entries.length; i += capacity) {
    out.push(lse({ ...table, entries: table.entries.subarray(i, i + capacity) }, i ? 3 : 2));
  }
  return out;
}
const simple = { id: 7, entryBytes: 1, entries: bytes('c9d4dfea') };
const replacement = { id: 7, entryBytes: 2, entries: bytes('271c1106') };
const annex = { id: 5, entryBytes: 3, entries: bytes('ffffffff000000ff000000ff') };
const large1 = { id: 7, entryBytes: 1, entries: Buffer.from(Array.from({ length: 65532 }, (_, i) => (i*11+201)&255)) };
const large3 = { id: 5, entryBytes: 3, entries: Buffer.from(Array.from({ length: 65538 }, (_, i) => (11*Math.floor(i/3)+37*(i%3)+201)&255)) };
const positive = [
  { name:'single table', definitions:[simple], charls:true, digest:'5dcfab9401aa8af07fe48a552751e276fe8a37219ce34bb0a8bd8ac47a6c16c5' },
  { name:'Annex H entries with raw LSE1', definitions:[annex], fields:[3,2,3,3,64], charls:true, digest:'dbe299d680c7097ee100783c9f57b69aa5191641a232d491e9f90abffa9edfbb' },
  { name:'Wt1 continuation', definitions:[large1], fields:[65531,18,67,276,64], charls:true, digest:'b4e9fbcdb8f621e917aa3a0cfc4a3b6e72d95c84242faac07985a5657011138d' },
  { name:'Wt3 aligned continuation', definitions:[large3], charls:true, digest:'814b26dbc38b61f57bb862ef760e454fe1a575ccfb715e5c3c9708163ede51ef' },
  { name:'unresolved zero preset', definitions:[simple], fields:[0,0,0,0,0], charls:true },
  { name:'replacement in one stream', definitions:[simple, annex, replacement], retained:[annex,replacement] },
  { name:'APP and COM payload', definitions:[annex], prelude:[segment(239, Buffer.alloc(0)), segment(254, bytes('ffd98001'))] },
  { name:'empty table stream', definitions:[] },
  { name:'preset-only envelope', definitions:[], fields:[3,2,3,3,64] },
  { name:'a full first segment can finish the table', definitions:[{ ...large1, entries:large1.entries.subarray(0,65530) }] },
];
for (const item of positive) {
  item.wire = envelope(...(item.prelude ?? []), ...(item.fields ? [lse1(item.fields)] : []), ...item.definitions.flatMap(fragments));
  if (item.digest) assert.equal(hash(item.wire), item.digest);
  item.retained ??= item.definitions;
  item.retained = [...item.retained].sort((a,b) => a.id-b.id);
}
const [head, tail] = fragments(large1);
const invalid = [
  ['TID zero', envelope(lse({ ...simple, id:0 })), 'InvalidData'],
  ['Wt zero', envelope(lse({ ...simple, entryBytes:0 })), 'InvalidData'],
  ['partial entry', envelope(lse({ ...replacement, entries:bytes('010203') })), 'InvalidData'],
  ['orphan continuation', envelope(tail), 'InvalidData'],
  ['short nonfinal segment', envelope(lse(simple), lse(simple,3)), 'InvalidData'],
  ['COM breaks adjacency', envelope(head, segment(254,Buffer.alloc(0)), tail), 'InvalidData'],
  ['different TID', envelope(head, lse({ ...simple, id:8 },3)), 'InvalidData'],
  ['frame marker', envelope(bytes('fff7')), 'InvalidData'],
  ['scan marker', envelope(bytes('ffda')), 'InvalidData'],
  ['restart interval marker', envelope(bytes('ffdd00040000')), 'InvalidData'],
  ['oversize image dimensions LSE', envelope(bytes('fff80008040200010001')), 'UnsupportedFeature'],
  ['EOI truncation', positive[0].wire.subarray(0,-1), 'Truncated'],
  ['trailing byte', Buffer.concat([positive[0].wire, bytes('20')]), 'InvalidData'],
];

function rawPreset(fields) {
  return fields ? Object.fromEntries(presetNames.map((key,i) => [key, fields[i]])) : null;
}
function expectedInfo(item) {
  return item.retained.map(table => ({ id: table.id, entryBytes: table.entryBytes, entryCount: table.entries.length / table.entryBytes }));
}
const cores = await Promise.all(['js','wasm-gc'].map(backend => loadCore({backend})));
for (const core of cores) {
  for (const item of positive) for (const chunk of [1,7,4096]) {
    const ctx = loadTableStream(core, item.wire, { inputChunkSize:chunk });
    assert.deepEqual(ctx.tables,expectedInfo(item),item.name);
    assert.deepEqual(ctx.rawPreset,rawPreset(item.fields),item.name);
    assert.equal(ctx.retainedTableBytes,item.retained.reduce((sum,t)=>sum+t.entries.length,0));
    for (const table of item.retained) {
      const result = ctx.getTable(table.id);
      assert.deepEqual(Buffer.from(result.entries),table.entries);
      result.entries[0] ^= 255;
      assert.equal(ctx.getTable(table.id).entries[0],table.entries[0]);
    }
    assert.equal(ctx.getTable(0),undefined);
  }
  for (const [name,wire,code] of invalid) {
    assert.throws(() => loadTableStream(core,wire,{ inputChunkSize:7 }),{code},name);
  }
  const base = loadTableStream(core, positive[0].wire);
  const different = cores.find(candidate => candidate !== core);
  assert.throws(() => different.createTableLoader({base}),{code:'InvalidArgument'});
  const update = envelope(lse(replacement));
  const a = core.createTableLoader({base});
  const b = core.createTableLoader({base});
  assert.deepEqual(a.step(update),{status:'NeedInput',consumed:update.length});
  assert.equal(a.context,null);
  assert.equal(b.step(envelope()).status,'NeedInput');
  assert.equal(b.step(null).status,'Done');
  assert.equal(a.step(null).status,'Done');
  assert.deepEqual(Buffer.from(a.context.getTable(7).entries),replacement.entries);
  assert.deepEqual(Buffer.from(b.context.getTable(7).entries),simple.entries);
  assert.deepEqual(Buffer.from(base.getTable(7).entries),simple.entries);
  const late = core.createTableLoader({base});
  assert.equal(late.step(update).status,'NeedInput');
  assert.throws(() => late.step(bytes('00')),{code:'InvalidData'});
  assert.equal(late.context,null);
  const cancelled = core.createTableLoader({base});
  cancelled.step(update.subarray(0,-1));
  cancelled.cancel();
  assert.throws(() => cancelled.step(null),{code:'Cancelled'});
  assert.equal(cancelled.context,null);
  const budget = maxMetadataBytes => ({limits:{maxMetadataBytes}});
  assert.equal(loadTableStream(core,positive[0].wire,budget(11)).retainedTableBytes,4);
  assert.throws(() => loadTableStream(core,positive[0].wire,budget(10)),{code:'ResourceLimit'});
  const prior = loadTableStream(core,envelope(lse({...simple,entries:bytes('000102030405060708')})));
  assert.throws(() => loadTableStream(core,envelope(lse({...simple,id:8})),{...budget(11),base:prior}),{code:'ResourceLimit'});
  assert.equal(loadTableStream(core,update,{...budget(11),base:prior}).retainedTableBytes,4);
  await assert.rejects(decodeImage(core,positive[0].wire),{code:'InvalidData'});
}

const distro=values['native-wsl'];
const prefix=distro ? ['--distribution',distro,'--exec'] : [];
function nativePath(path) {
  if (!distro) return path;
  const result=spawnSync('wsl.exe',[...prefix,'wslpath','-a','-u',path],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  return result.stdout.trim();
}
function runner(binary) {
  const resolved=nativePath(resolve(binary));
  return (args, input) => {
    const child=spawnSync(distro?'wsl.exe':resolved,distro?[...prefix,resolved,...args.map(String)]:args.map(String),{input,timeout:60000});
    if(child.error) throw child.error;
    return child;
  };
}
const temp=mkdtempSync(join(tmpdir(),'moonjls-c4-'));
const files=new Set();
function materialize(name, data) {
  const path=join(temp,name);
  files.add(path);
  if(data) writeFileSync(path,data);
  return path;
}
let charlsCount=0;
try {
  if (values['native-exe']) {
    const native=runner(values['native-exe']);
    for (const [i,item] of positive.entries()) {
      for (const chunk of [1,7,4096]) {
        const info=native(['inspect-tables','-',chunk],item.wire);
        assert.equal(info.status,0,info.stderr.toString());
        const parsed=JSON.parse(info.stdout);
        assert.equal(parsed.format,'jpeg-ls-table-specification');
        assert.deepEqual(parsed.tables,expectedInfo(item));
        assert.deepEqual(parsed.rawPreset,rawPreset(item.fields));
      }
      for (const table of item.retained) {
        const extracted=native(['extract-table','-',table.id,'-',7],item.wire);
        assert.equal(extracted.status,0,extracted.stderr.toString());
        assert.deepEqual(extracted.stdout,table.entries);
      }
      if (item.prelude) continue;
      const flags=[];
      for (const [j,table] of item.definitions.entries()) {
        const path=materialize(`table-${i}-${j}.bin`,table.entries);
        flags.push('--table',`${table.id},${table.entryBytes},${nativePath(path)}`);
      }
      if(item.fields) flags.push('--preset',item.fields.join(','));
      const encoded=native(['encode-tables','-',...flags]);
      assert.equal(encoded.status,0,encoded.stderr.toString());
      assert.deepEqual(encoded.stdout,item.wire,item.name);
      item.candidate=encoded.stdout;
    }
    for (const [name,wire,code] of invalid) {
      const bad=native(['inspect-tables','-',7],wire);
      assert.equal(bad.status,1,name);
      assert.match(bad.stderr.toString(),new RegExp(code),name);
    }
  }
  if (values['charls-probe']) {
    const probe=runner(values['charls-probe']);
    for (const [i,item] of positive.entries()) {
      if(!item.charls) continue;
      assert.ok(item.candidate,'Live CharLS needs actual Native candidate bytes');
      const input=materialize(`candidate-${i}.jls`,item.candidate);
      const root=join(temp,`oracle-${i}`);
      for(const table of item.retained) files.add(`${root}.${table.id}.bin`);
      const result=probe([nativePath(input),nativePath(root)]);
      assert.equal(result.status,0,result.stderr.toString());
      assert.deepEqual(JSON.parse(result.stdout),{
        rawPreset:rawPreset(item.fields)??rawPreset([0,0,0,0,0]),tables:expectedInfo(item),
      });
      for(const table of item.retained) {
        assert.deepEqual(readFileSync(`${root}.${table.id}.bin`),table.entries);
      }
      charlsCount++;
    }
  }
} finally {
  for(const path of files) rmSync(path,{force:true});
  rmdirSync(temp);
}
console.log(JSON.stringify({
  status:'passed',backends:values['native-exe']?['js','wasm-gc','native']:['js','wasm-gc'],chunks:[1,7,4096],
  reference:{charls:'36255a43fb95179d6466f61df2f604ae0b6a3d4d',liveCandidates:charlsCount,hp:'reference_unsupported'},
  positive:positive.map(item=>({name:item.name,wireBytes:item.wire.length,wireSha256:hash(item.wire),
    rawPreset:rawPreset(item.fields),tables:item.retained.map(t=>({id:t.id,entryBytes:t.entryBytes,sha256:hash(t.entries)}))})),
  invalid:invalid.map(([name,wire,code])=>({name,wireSha256:hash(wire),code})),
}));
