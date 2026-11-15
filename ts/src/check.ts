// node dist/src/check.js <scenario dir> [--logs <proof dir>]: run every scenario on the TypeScript replica in memory,
// compare with the golden files, and (with --logs) compare the op logs with the recorded ones byte for byte.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { run, against, type Scenario } from './scenario.js';
import { opLine, schemaText } from './replica.js';

const dir = process.argv[2] ?? '../scenarios';
const li = process.argv.indexOf('--logs');
const logs = li > 0 ? process.argv[li + 1] : undefined;
const si = process.argv.indexOf('--schema');
let fail = 0;
if (si > 0) {
  const rs = readFileSync(process.argv[si + 1], 'utf8').trim();
  const ok = rs === schemaText();
  console.log(`schema entry: rust ${ok ? '==' : '!='} typescript`);
  if (!ok) {
    console.log(`  rust ${rs}\n  ts   ${schemaText()}`);
    fail++;
  }
}
for (const f of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
  const sc = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Scenario;
  const { result, logs: l } = run(sc);
  const bad = against(sc, result);
  if (logs) {
    for (const n of sc.replicas) {
      const p = join(logs, sc.id, `${n}.ops.jsonl`);
      if (!existsSync(p)) bad.push(`${p} missing`);
      else if (readFileSync(p, 'utf8') !== l[n].map((o) => opLine(o) + '\n').join('')) bad.push(`${n} op log differs from ${p}`);
    }
  }
  const h = (result.hash as Record<string, string>)[sc.replicas[0]];
  console.log(`${sc.id}  ts ${h}  ${bad.length ? 'FAIL: ' + bad.join('; ') : 'PASS (golden hash, rows, resolutions, refusals' + (logs ? ', op logs' : '') + ')'}`);
  if (bad.length) fail++;
}
process.exit(fail ? 1 : 0);
