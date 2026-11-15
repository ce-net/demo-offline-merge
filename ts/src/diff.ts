// db.diff in TypeScript: the same report as crates/db-diff (Rust).
import { diff } from '@ce-net/db/web';
import { cmpHlc, label, rowOf, type Hlc, type Obj, type Op, type State } from './replica.js';

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortedSet = (xs: Iterable<string>) => [...new Set(xs)].sort(cmpStr);

function why(win: Hlc, lose: Hlc): string {
  if (win.w !== lose.w) return 'later hybrid clock';
  if (win.c !== lose.c) return 'same millisecond, higher counter';
  return 'same clock reading, node name breaks the tie';
}

export interface Resolution {
  key: string;
  field: string | null;
  rule: string;
  winner: { by: string; value: unknown; hlc: string };
  lost: { by: string; hlc: string; value?: unknown; fields?: Obj }[];
}

/** Keys both sides touched while apart (`a`, `b`: each side's own ops since the cut), by key then field. */
export function resolve(a: Op[], b: Op[]): Resolution[] {
  const ka = new Set(a.map((o) => o.key));
  const both = sortedSet(b.map((o) => o.key).filter((k) => ka.has(k)));
  const out: Resolution[] = [];
  for (const k of both) {
    const oa = a.filter((o) => o.key === k);
    const ob = b.filter((o) => o.key === k);
    const all = [...oa, ...ob];
    const dels = all.filter((o) => o.kind === 'delete');
    if (dels.length) {
      const deleters = sortedSet(dels.map((o) => o.by));
      out.push({
        key: k,
        field: null,
        rule: deleters.length > 1 ? 'both deleted it' : 'delete beats edit',
        winner: { by: deleters.join('+'), value: 'deleted', hlc: label(dels[0].hlc) },
        lost: all.filter((o) => !deleters.includes(o.by) && o.kind === 'set').map((o) => ({ by: o.by, hlc: label(o.hlc), fields: o.fields })),
      });
      continue;
    }
    const fieldsOf = (ops: Op[]) => ops.flatMap((o) => Object.keys(o.fields ?? {}));
    const fa = fieldsOf(oa);
    const fb = fieldsOf(ob);
    for (const f of sortedSet([...fa, ...fb])) {
      const last = (ops: Op[]) => ops.filter((o) => o.fields && f in o.fields).reduce<Op | undefined>((m, o) => (!m || cmpHlc(o.hlc, m.hlc) >= 0 ? o : m), undefined);
      const x = last(oa);
      const y = last(ob);
      if (x && y) {
        const [w, l] = cmpHlc(x.hlc, y.hlc) > 0 ? [x, y] : [y, x];
        out.push({
          key: k, field: f, rule: why(w.hlc, l.hlc),
          winner: { by: w.by, value: w.fields![f], hlc: label(w.hlc) },
          lost: [{ by: l.by, value: l.fields![f], hlc: label(l.hlc) }],
        });
      } else {
        const o = (x ?? y)!;
        out.push({ key: k, field: f, rule: 'only one side wrote this field: both edits kept', winner: { by: o.by, value: o.fields![f], hlc: label(o.hlc) }, lost: [] });
      }
    }
  }
  return out;
}

/** What changed in one replica's rows: added, removed, and per changed row ce-db's diff. */
export function rowDiffs(before: State, after: State): { added: string[]; removed: string[]; changed: Record<string, Obj> } {
  const changed: Record<string, Obj> = {};
  const added: string[] = [];
  const removed: string[] = [];
  for (const k of [...after.live.keys()].sort(cmpStr)) {
    const o = rowOf(before, k);
    const n = rowOf(after, k)!;
    if (!o) added.push(k);
    else {
      const d = diff(o, n);
      if (Object.keys(d).length) changed[k] = d;
    }
  }
  for (const k of [...before.live.keys()].sort(cmpStr)) if (!after.live.has(k)) removed.push(k);
  return { added, removed, changed };
}
