// The scenario runner, in memory: the same steps and the same result object as `offline-merge scenario --memory`.
import { canonical } from '@ce-net/db/web';
import { resolve, rowDiffs } from './diff.js';
import { Replica, stateJson, stateHash, type Obj, type Op } from './replica.js';

export interface Step {
  do?: 'cut' | 'plug' | 'clock';
  on?: string;
  at?: number;
  note?: string;
  seed?: Obj[];
  set?: string;
  fields?: Obj;
  delete?: string;
}
export interface Scenario {
  id: string;
  title: string;
  story: string;
  conformance: string;
  replicas: [string, string];
  clock: Record<string, number>;
  steps: Step[];
  expect?: Obj;
}

function short(v: unknown): string {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Obj;
    return Object.keys(o).sort().map((k) => `${k}=${JSON.stringify(o[k])}`).join(' ');
  }
  return JSON.stringify(v);
}

function sync(x: Replica, y: Replica) {
  x.receive(y.missing(x.vv()));
  y.receive(x.missing(y.vv()));
}

export interface Line {
  at?: number;
  on?: string;
  text: string;
  kind: 'op' | 'refused' | 'cut' | 'plug' | 'resolution' | 'clock' | 'took';
}

export function run(sc: Scenario, onLine: (l: Line) => void = () => {}) {
  const [na, nb] = sc.replicas;
  const A = new Replica(na);
  const B = new Replica(nb);
  A.wall = sc.clock[na] ?? 0;
  B.wall = sc.clock[nb] ?? 0;
  const side = (n: string) => (n === na ? A : B);
  let plugged = true;
  let cutVv: [Record<string, number>, Record<string, number>] = [{}, {}];
  const plugs: Obj[] = [];
  const refused: Obj[] = [];
  for (const step of sc.steps) {
    if (step.do === 'clock') {
      side(step.on!).wall = step.at!;
      onLine({ at: step.at, on: step.on, kind: 'clock', text: `clock reads ${step.at} (${step.note ?? ''})` });
      continue;
    }
    if (step.do === 'cut') {
      plugged = false;
      cutVv = [A.vv(), B.vv()];
      onLine({ kind: 'cut', text: 'cable pulled out' });
      continue;
    }
    if (step.do === 'plug') {
      const before = [A.state(), B.state()];
      plugged = true;
      sync(A, B);
      const since = (r: Replica, vv: Record<string, number>) => r.log.filter((o) => o.by === r.name && o.seq > (vv[r.name] ?? 0));
      const res = resolve(since(A, cutVv[0]), since(B, cutVv[1]));
      const after = [A.state(), B.state()];
      onLine({ kind: 'plug', text: 'cable plugged in' });
      for (const r of res) onLine({ kind: 'resolution', text: JSON.stringify(r) });
      plugs.push({ resolutions: res, changed: { [na]: rowDiffs(before[0], after[0]), [nb]: rowDiffs(before[1], after[1]) } });
      continue;
    }
    const r = side(step.on!);
    r.wall = step.at!;
    const reqs: { what: string; edit: Parameters<Replica['local']>[0] }[] = [];
    if (step.seed) {
      for (const row of step.seed) {
        const { id, ...f } = row as Obj & { id: string };
        reqs.push({ what: `set ${id} ${short(f)}`, edit: { set: id, fields: f } });
      }
    } else if (step.set) reqs.push({ what: `set ${step.set} ${short(step.fields)}`, edit: { set: step.set, fields: step.fields ?? {} } });
    else if (step.delete) reqs.push({ what: `delete ${step.delete}`, edit: { delete: step.delete } });
    for (const q of reqs) {
      try {
        const op = r.local(q.edit);
        onLine({ at: step.at, on: step.on, kind: 'op', text: `${q.what}  hlc ${op.hlc.w}.${op.hlc.c}.${op.hlc.n}` });
      } catch (e) {
        const err = (e as Error).message;
        refused.push({ on: step.on, at: step.at, request: q.what, err });
        onLine({ at: step.at, on: step.on, kind: 'refused', text: `${q.what}  refused: ${err}` });
      }
    }
    if (plugged) sync(A, B);
  }
  const sa = stateJson(A.state());
  const sb = stateJson(B.state());
  return {
    result: {
      id: sc.id,
      hash: { [na]: sa.hash, [nb]: sb.hash },
      equal: sa.hash === sb.hash,
      rows: sa.rows,
      gone: sa.gone,
      plugs,
      refused,
      log_len: { [na]: A.log.length, [nb]: B.log.length },
    },
    logs: { [na]: A.log, [nb]: B.log } as Record<string, Op[]>,
    hashes: [stateHash(A.state()), stateHash(B.state())],
  };
}

/** Compare a run with the scenario's golden `expect`: the list of fields that differ. */
export function against(sc: Scenario, result: Obj): string[] {
  const e = sc.expect;
  if (!e) return ['no expect in the scenario file'];
  const bad: string[] = [];
  const h = result.hash as Record<string, string>;
  if (e.hash !== h[sc.replicas[0]] || e.hash !== h[sc.replicas[1]]) bad.push(`hash ${h[sc.replicas[0]]} / ${h[sc.replicas[1]]}, golden ${e.hash}`);
  for (const k of ['rows', 'gone', 'plugs', 'refused', 'log_len']) if (canonical(e[k]) !== canonical(result[k])) bad.push(`${k} differs from the golden file`);
  return bad;
}
