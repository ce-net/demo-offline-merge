// db.replica in TypeScript: the same rules, encoding and hash as crates/db-replica (Rust), byte for byte.
//
// Every change is an op in an append-only log, stamped with a hybrid logical clock. The state is a pure function of
// the set of ops: field-level last-writer-wins by hybrid clock, and delete beats edit. Rows are a ce-db typed record
// (`defineRecord` from @ce-net/db); a local edit is checked against it before it enters the log.
import { canonical, decodeObj, defineRecord, encode, encodeFields, field, schemaEntry, DbError } from '@ce-net/db/web';
import { sha256Hex } from './sha256.js';

export const Part = defineRecord({
  app: 'offline-merge',
  collection: 'parts',
  version: 1,
  type: 'Part',
  fields: {
    id: field.string().key().max(8),
    name: field.string().max(40),
    qty: field.u32(),
    bin: field.string().max(6),
  },
});

export type Obj = Record<string, unknown>;

export interface Hlc {
  w: number;
  c: number;
  n: string;
}

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export function cmpHlc(a: Hlc, b: Hlc): number {
  return a.w - b.w || a.c - b.c || cmpStr(a.n, b.n);
}
export const label = (h: Hlc) => `${h.w}.${h.c}.${h.n}`;

export class Clock {
  w = 0;
  c = 0;
  constructor(readonly node: string) {}
  tick(pt: number): Hlc {
    if (pt > this.w) {
      this.w = pt;
      this.c = 0;
    } else this.c += 1;
    return { w: this.w, c: this.c, n: this.node };
  }
  recv(m: Hlc, pt: number): void {
    const w = Math.max(this.w, m.w, pt);
    let c: number;
    if (w === this.w && w === m.w) c = Math.max(this.c, m.c) + 1;
    else if (w === this.w) c = this.c + 1;
    else if (w === m.w) c = m.c + 1;
    else c = 0;
    this.w = w;
    this.c = c;
  }
}

export interface Op {
  by: string;
  seq: number;
  hlc: Hlc;
  key: string;
  kind: 'set' | 'delete';
  fields?: Obj;
}

export const opLine = (o: Op) => canonical(o);

export interface State {
  live: Map<string, string>; // key -> canonical row text
  gone: string[];
}

export function hashInput(s: State): string {
  let t = '';
  for (const k of [...s.live.keys()].sort(cmpStr)) t += `${k}\t${s.live.get(k)}\n`;
  for (const k of [...s.gone].sort(cmpStr)) t += `-\t${k}\n`;
  return t;
}
export const stateHash = (s: State) => sha256Hex(hashInput(s));
export function rowOf(s: State, key: string): Obj | undefined {
  const t = s.live.get(key);
  return t === undefined ? undefined : (JSON.parse(t) as Obj);
}
export function stateJson(s: State): { rows: Obj[]; gone: string[]; hash: string } {
  return { rows: [...s.live.keys()].sort(cmpStr).map((k) => JSON.parse(s.live.get(k)!) as Obj), gone: [...s.gone].sort(cmpStr), hash: stateHash(s) };
}

/** The merge rules: a pure function of the ops, order does not matter. */
export function merge(ops: Iterable<Op>): State {
  const deleted = new Set<string>();
  const fields = new Map<string, Map<string, [Hlc, unknown]>>();
  for (const op of ops) {
    if (op.kind === 'delete') {
      deleted.add(op.key);
      continue;
    }
    let row = fields.get(op.key);
    if (!row) fields.set(op.key, (row = new Map()));
    for (const [name, v] of Object.entries(op.fields ?? {})) {
      const cur = row.get(name);
      if (cur && cmpHlc(cur[0], op.hlc) >= 0) continue;
      row.set(name, [op.hlc, v]);
    }
  }
  const live = new Map<string, string>();
  for (const [k, row] of fields) {
    if (deleted.has(k)) continue;
    const o: Obj = {};
    for (const [n, [, v]] of row) o[n] = v;
    o.id = k;
    try {
      const d = decodeObj(Part.meta, o);
      live.set(k, encode(Part.meta, d.value as object));
    } catch {
      // a row whose insert has not arrived yet is not shown
    }
  }
  return { live, gone: [...deleted].sort(cmpStr) };
}

export type Edit = { set: string; fields: Obj } | { delete: string };
const FIELDS = ['name', 'qty', 'bin'];

export class Replica {
  clock: Clock;
  log: Op[] = [];
  seen: Record<string, number> = {};
  /** The scripted physical clock (scenarios); undefined reads Date.now(). */
  wall: number | undefined;
  constructor(readonly name: string) {
    this.clock = new Clock(name);
  }
  private pt(): number {
    return this.wall ?? Date.now();
  }
  state(): State {
    return merge(this.log);
  }
  vv(): Record<string, number> {
    return { ...this.seen };
  }

  /** A local edit, checked against the Part record and the merge state. Throws a message like ce-db's. */
  local(e: Edit): Op {
    const st = this.state();
    let key: string;
    let op: Pick<Op, 'kind' | 'fields'>;
    if ('delete' in e) {
      key = e.delete;
      if (st.gone.includes(key)) throw new Error(`not found: ${key} is already deleted`);
      if (!st.live.has(key)) throw new Error(`not found: ${key}`);
      op = { kind: 'delete' };
    } else {
      key = e.set;
      if (st.gone.includes(key)) throw new Error(`not found: ${key} was deleted`);
      for (const k of Object.keys(e.fields)) if (!FIELDS.includes(k)) throw new Error(`invalid ${k}: not a field of parts`);
      if (Object.keys(e.fields).length === 0) throw new Error('invalid fields: nothing to write');
      const cand: Obj = { ...(rowOf(st, key) ?? {}), ...e.fields, id: key };
      delete cand._v;
      let enc: Obj;
      try {
        const d = decodeObj(Part.meta, cand);
        enc = encodeFields(Part.meta, d.value as Obj);
      } catch (err) {
        throw new Error(err instanceof DbError ? err.message : String(err));
      }
      const norm: Obj = {};
      for (const k of Object.keys(e.fields)) norm[k] = enc[k];
      op = { kind: 'set', fields: norm };
    }
    const hlc = this.clock.tick(this.pt());
    const seq = (this.seen[this.name] ?? 0) + 1;
    const full: Op = { by: this.name, seq, hlc, key, ...op };
    this.seen[this.name] = seq;
    this.log.push(full);
    return full;
  }

  missing(vv: Record<string, number>): Op[] {
    return this.log.filter((o) => o.seq > (vv[o.by] ?? 0));
  }

  receive(ops: Op[]): number {
    const sorted = [...ops].sort((a, b) => cmpStr(a.by, b.by) || a.seq - b.seq);
    const pt = this.pt();
    let n = 0;
    for (const op of sorted) {
      if (op.seq !== (this.seen[op.by] ?? 0) + 1) continue;
      this.clock.recv(op.hlc, pt);
      this.seen[op.by] = op.seq;
      this.log.push(op);
      n++;
    }
    return n;
  }
}

/** The schema entry the record registers (equal to the Rust `#[derive(Record)]` one). */
export const schemaText = () => canonical(schemaEntry(Part.meta));
