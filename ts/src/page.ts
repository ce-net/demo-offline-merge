// The page: two TypeScript replicas in the browser, a virtual cable between them, and the recorded runs.
import { resolve, type Resolution } from './diff.js';
import { Replica, rowOf, stateHash, type Obj, type Op } from './replica.js';
import s1 from '../../scenarios/partition-1.json';
import s2 from '../../scenarios/partition-2.json';
import s3 from '../../scenarios/partition-3.json';
import s4 from '../../scenarios/partition-4.json';
import s5 from '../../scenarios/partition-5.json';
import runs from '../../proof/runs.json';

const $ = (id: string) => document.getElementById(id)!;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

// ---------------------------------------------------------------- the two replicas and the cable

let L: Replica, P: Replica;
let plugged = true;
let dropped = 0;
let cutAt: [Record<string, number>, Record<string, number>] = [{}, {}];
let plugT = 0;
let flash = new Set<string>();

function reset() {
  L = new Replica('laptop');
  P = new Replica('phone');
  plugged = true;
  dropped = 0;
  for (const row of (s1 as { steps: { seed?: Obj[] }[] }).steps[0].seed!) {
    const { id, ...f } = row as Obj & { id: string };
    L.local({ set: id, fields: f });
  }
  P.receive(L.missing(P.vv()));
  $('res').innerHTML = '<li class="none">Nothing to resolve yet. Pull the cable, edit the same part on both sides, plug it in.</li>';
  $('conv').textContent = '-';
  $('convsub').textContent = 'plug the cable back in to see it';
  render();
}

// one sync message each way every 100 ms, 15 ms on the wire; a pulled cable drops them
function deliver(from: Replica, to: Replica) {
  const vv = to.vv();
  if (!plugged) {
    dropped++;
    return;
  }
  setTimeout(() => {
    if (!plugged) {
      dropped++;
      return;
    }
    const m = from.missing(vv);
    if (m.length) {
      setTimeout(() => {
        if (!plugged) {
          dropped++;
          return;
        }
        const before = to.log.length;
        to.receive(m);
        if (to.log.length !== before) {
          for (const o of m) flash.add(`${to.name}:${o.key}`);
          render();
          setTimeout(() => {
            flash.clear();
            render();
          }, 700);
        }
        afterSync();
      }, 15);
    }
  }, 15);
}
setInterval(() => {
  deliver(L, P);
  deliver(P, L);
  $('drop').textContent = String(dropped);
}, 100);

function same() {
  return stateHash(L.state()) === stateHash(P.state());
}

function afterSync() {
  if (plugT && same() && JSON.stringify(L.vv()) === JSON.stringify(P.vv())) {
    const ms = Math.round(performance.now() - plugT);
    plugT = 0;
    $('conv').innerHTML = `${ms}<small> ms</small>`;
    $('convsub').textContent = 'from plug-in to equal hashes';
  }
  renderStats();
}

function setCable(on: boolean) {
  if (on === plugged) return;
  if (!on) {
    cutAt = [L.vv(), P.vv()];
    plugged = false;
  } else {
    const since = (r: Replica, vv: Record<string, number>) => r.log.filter((o) => o.by === r.name && o.seq > (vv[r.name] ?? 0));
    showResolutions(resolve(since(L, cutAt[0]), since(P, cutAt[1])));
    plugged = true;
    plugT = performance.now();
  }
  render();
}

// ---------------------------------------------------------------- render

function val(v: unknown) {
  return typeof v === 'string' ? `"${esc(v)}"` : esc(JSON.stringify(v));
}

function showResolutions(res: Resolution[]) {
  if (!res.length) {
    $('res').innerHTML = '<li class="none">No conflicts: the two sides did not touch the same part while apart.</li>';
    return;
  }
  $('res').innerHTML = res
    .map((r) => {
      const lost = r.lost.map((l) => `<s>${esc(l.by)} ${l.fields ? Object.entries(l.fields).map(([k, v]) => `${esc(k)}=${val(v)}`).join(' ') : val(l.value)}</s>`).join(', ');
      const win = r.winner.value === 'deleted' ? `<b>${esc(r.winner.by)}: deleted</b>` : `<b>${esc(r.winner.by)}: ${val(r.winner.value)}</b>`;
      return `<li><span>${esc(r.key)}</span><span>${esc(r.field ?? 'row')}</span><span>${win}${lost ? ' over ' + lost : ''}</span><span class="rule">${esc(r.rule)} · hlc ${esc(r.winner.hlc)}</span></li>`;
    })
    .join('');
}

function renderDev(r: Replica) {
  const st = r.state();
  const keys = [...st.live.keys()].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const rows = keys
    .map((k) => {
      const o = rowOf(st, k)!;
      const f = flash.has(`${r.name}:${k}`) ? ' class="flash"' : '';
      const inp = (n: string, cls: string) => `<td class="${cls}"><input data-r="${r.name}" data-k="${k}" data-f="${n}" value="${esc(String(o[n]))}" aria-label="${k} ${n}"${n === 'qty' ? ' inputmode="numeric"' : ''}></td>`;
      return `<tr${f}><td class="k">${k}</td>${inp('name', 'n')}${inp('qty', 'q')}${inp('bin', 'bn')}<td class="x"><button data-del="${k}" data-r="${r.name}" aria-label="Delete ${k}">×</button></td></tr>`;
    })
    .join('');
  const h = stateHash(st);
  const el = $(r.name);
  const focused = document.activeElement as HTMLInputElement | null;
  const keep = focused && el.contains(focused) && focused.dataset.f ? { k: focused.dataset.k, f: focused.dataset.f, v: focused.value, s: focused.selectionStart } : null;
  el.innerHTML = `<header><div class="label"><i class="${plugged ? 'g' : 'r'}"></i>${r.name === 'laptop' ? 'Laptop' : 'Phone'}</div>
    <span class="hash${same() ? ' eq' : ''}" title="${h}">${h.slice(0, 12)} · ${r.log.length} ops</span></header>
    <table><thead><tr><th>Id</th><th>Name</th><th>Qty</th><th>Bin</th><th></th></tr></thead><tbody>${rows}</tbody></table>
    <form class="add" data-r="${r.name}"><input name="name" placeholder="new part name" aria-label="New part name" maxlength="60"><button class="b" type="submit">Add</button></form>
    <div class="err" id="err-${r.name}"></div>`;
  if (keep) {
    const i = el.querySelector<HTMLInputElement>(`input[data-k="${keep.k}"][data-f="${keep.f}"]`);
    if (i) {
      i.value = keep.v;
      i.focus();
      if (keep.s !== null) i.setSelectionRange(keep.s, keep.s);
    }
  }
}

function renderStats() {
  const eq = same();
  $('eq').textContent = eq ? 'equal' : 'different';
  $('eqdot').className = eq ? 'g' : 'r';
  $('eqsub').textContent = `laptop ${stateHash(L.state()).slice(0, 12)} · phone ${stateHash(P.state()).slice(0, 12)}`;
  document.querySelectorAll('.hash').forEach((h) => h.classList.toggle('eq', eq));
}

function render() {
  renderDev(L);
  renderDev(P);
  $('wire').className = plugged ? 'wire' : 'wire cut';
  $('cst').className = plugged ? 'st live' : 'st cut';
  $('cst').textContent = plugged ? 'Connected' : 'Cable pulled';
  $('cinfo').textContent = plugged ? 'syncing every 100 ms' : 'edits stay on each side';
  $('cablebtn').textContent = plugged ? 'Pull the cable' : 'Plug it back in';
  renderStats();
}

function err(r: string, m: string) {
  $(`err-${r}`).textContent = m;
}

function edit(rn: string, e: Parameters<Replica['local']>[0]) {
  const r = rn === 'laptop' ? L : P;
  try {
    r.local(e);
    render();
  } catch (x) {
    render();
    err(rn, (x as Error).message);
  }
}

document.addEventListener('change', (ev) => {
  const i = ev.target as HTMLInputElement;
  if (!i.dataset.f || !i.dataset.r) return;
  const f = i.dataset.f;
  const v: unknown = f === 'qty' ? (i.value.trim() === '' || isNaN(Number(i.value)) ? i.value : Number(i.value)) : i.value;
  edit(i.dataset.r, { set: i.dataset.k!, fields: { [f]: v } });
});
document.addEventListener('keydown', (ev) => {
  const i = ev.target as HTMLInputElement;
  if (ev.key === 'Enter' && i.dataset?.f) i.blur();
});
document.addEventListener('click', (ev) => {
  const b = (ev.target as HTMLElement).closest('button[data-del]') as HTMLButtonElement | null;
  if (b) edit(b.dataset.r!, { delete: b.dataset.del! });
});
document.addEventListener('submit', (ev) => {
  const f = ev.target as HTMLFormElement;
  if (!f.dataset.r) return;
  ev.preventDefault();
  const name = (f.elements.namedItem('name') as HTMLInputElement).value.trim();
  if (!name) return;
  const r = f.dataset.r === 'laptop' ? L : P;
  const used = new Set([...L.state().live.keys(), ...L.state().gone, ...P.state().live.keys(), ...P.state().gone]);
  let n = 13;
  while (used.has(`p${n}`) || used.has(`p${n + 1}`)) n += 2;
  const id = `p${r.name === 'laptop' ? n : n + 1}`;
  edit(r.name, { set: id, fields: { name, qty: 1, bin: 'NEW' } });
});

$('cablebtn').addEventListener('click', () => setCable(!plugged));
$('reset').addEventListener('click', () => reset());

// the story of partition-1, with this browser's clock
$('story').addEventListener('click', async () => {
  const btn = $('story') as HTMLButtonElement;
  btn.disabled = true;
  reset();
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const steps: [number, () => void][] = [
    [600, () => setCable(false)],
    [900, () => edit('laptop', { set: 'p12', fields: { qty: 40 } })],
    [900, () => edit('phone', { set: 'p12', fields: { name: 'M6 bolt, zinc plated' } })],
    [900, () => edit('laptop', { delete: 'p7' })],
    [900, () => edit('phone', { set: 'p7', fields: { qty: 9 } })],
    [1200, () => setCable(true)],
  ];
  for (const [ms, f] of steps) {
    await wait(ms);
    f();
  }
  btn.disabled = false;
});

// ---------------------------------------------------------------- the recorded runs

type Run = { id: string; hash: string; pass: boolean; converge_ms: number[] };
const R = runs as unknown as { recorded: string; combos: Record<string, Run[]> };
const scs = [s1, s2, s3, s4, s5] as unknown as { id: string; title: string; conformance: string; expect: { hash: string } }[];
const cell = (combo: string, id: string, golden: string) => {
  const r = R.combos[combo]?.find((x) => x.id === id);
  if (!r) return '<td>-</td>';
  const ok = r.pass && r.hash === golden;
  return `<td class="${ok ? 'ok' : ''}">${ok ? 'equal' : 'FAIL'} · ${r.converge_ms.join(', ')} ms</td>`;
};
document.querySelector('#proof tbody')!.innerHTML = scs
  .map((s) => `<tr><td>${s.id}<br><span class="hash">${esc(s.conformance.replace('db-conformance ', ''))}</span></td><td class="t">${esc(s.title)}</td><td><span class="hash" title="${s.expect.hash}">${s.expect.hash.slice(0, 16)}</span></td>${cell('rs+rs', s.id, s.expect.hash)}${cell('rs+ts', s.id, s.expect.hash)}${cell('ts+ts', s.id, s.expect.hash)}</tr>`)
  .join('');

// ---------------------------------------------------------------- theme

const tog = $('theme');
const setT = (t: string) => {
  if (t === 'light') document.documentElement.dataset.theme = 'light';
  else delete document.documentElement.dataset.theme;
  tog.textContent = t === 'light' ? 'Dark' : 'Light';
};
setT(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
tog.addEventListener('click', () => {
  const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  setT(t);
  try {
    localStorage.setItem('ce-theme', t);
  } catch {}
});

reset();
if (location.hash === '#story') $('story').click();
export type { Op };
