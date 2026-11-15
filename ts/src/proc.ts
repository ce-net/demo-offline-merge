// node dist/src/proc.js --name phone --cable 127.0.0.1:PORT: the TypeScript replica as a process, speaking the same
// cable and control protocol as `offline-merge replica` (one JSON object per line).
import { createServer, connect, type Socket } from 'node:net';
import { canonical } from '@ce-net/db/web';
import { Replica, stateJson, type Op } from './replica.js';

const arg = (n: string) => {
  const i = process.argv.indexOf(n);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const name = arg('--name')!;
const [host, port] = arg('--cable')!.split(':');
const r = new Replica(name);

function lines(s: Socket, on: (l: string) => void) {
  let buf = '';
  s.setEncoding('utf8');
  s.on('data', (d: string) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (l) on(l);
    }
  });
}
const send = (s: Socket, v: unknown) => s.write(canonical(v) + '\n');

const cable = connect({ host, port: Number(port), noDelay: true }, () => {
  send(cable, { t: 'hi', name });
  setInterval(() => send(cable, { t: 'vv', vv: r.vv() }), 30);
});
lines(cable, (l) => {
  let m: { t?: string; vv?: Record<string, number>; ops?: Op[] };
  try {
    m = JSON.parse(l);
  } catch {
    return;
  }
  if (m.t === 'vv' && m.vv) {
    const missing = r.missing(m.vv);
    if (missing.length) send(cable, { t: 'ops', ops: missing });
  } else if (m.t === 'ops' && m.ops) r.receive(m.ops);
});
cable.on('error', () => process.exit(1));

const ctl = createServer((s) => {
  s.setNoDelay(true);
  lines(s, (l) => {
    const q = JSON.parse(l) as { c: string; at?: number; key?: string; fields?: Record<string, unknown> };
    if (typeof q.at === 'number') r.wall = q.at;
    let a: unknown;
    try {
      switch (q.c) {
        case 'set':
          a = { ok: true, op: r.local({ set: q.key ?? '', fields: q.fields ?? {} }) };
          break;
        case 'delete':
          a = { ok: true, op: r.local({ delete: q.key ?? '' }) };
          break;
        case 'state':
          a = { ok: true, state: stateJson(r.state()), vv: r.vv(), log_len: r.log.length };
          break;
        case 'log':
          a = { ok: true, log: r.log };
          break;
        case 'quit':
          send(s, { ok: true });
          process.exit(0);
        default:
          a = { ok: false, err: 'unknown request' };
      }
    } catch (e) {
      a = { ok: false, err: (e as Error).message };
    }
    send(s, a);
  });
  s.on('close', () => process.exit(0));
});
ctl.listen(0, '127.0.0.1', () => {
  const ad = ctl.address() as { port: number };
  process.stdout.write(`CONTROL 127.0.0.1:${ad.port}\n`);
});
