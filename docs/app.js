var __defProp = Object.defineProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

// node_modules/@ce-net/db/dist/src/core.js
var MAX_VALUE = 2e3;
var DbError = class extends Error {
  constructor(info) {
    super(describe(info));
    __publicField(this, "info");
    this.info = info;
    this.name = "DbError";
  }
  get kind() {
    return this.info.kind;
  }
};
function describe(i) {
  switch (i.kind) {
    case "NotFound":
      return `not found: ${i.key}`;
    case "Conflict":
      return `conflict: the store holds version ${i.heldVersion}`;
    case "Invalid":
      return `invalid ${i.field}: ${i.why}`;
    case "Refused":
      return `refused: the grant lacks ${i.need}`;
    case "TooLarge":
      return `too large: ${i.bytes} bytes, the limit is ${i.limit}`;
    case "Throttled":
      return `throttled: retry after ${i.retryAfterMs} ms`;
    case "SchemaMissing":
      return `schema missing: ${i.app}/${i.coll} is not registered and this grant cannot register it (${right(i.app, null, "admin")})`;
    case "SchemaBehind":
      return `schema behind: ${i.app}/${i.coll} is registered at version ${i.registered}, this program has ${i.compiled}`;
    case "Unavailable":
      return `unavailable: ${i.tried.join("; ")}`;
    case "NeedsServerIndex":
      return `needs a server index: ${i.rows} rows, the mirror holds at most ${i.limit}`;
    case "Store":
      return `store: ${i.message}`;
  }
}
function right(app, coll, verb) {
  const n = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return coll === null ? `state.${n(app)}.${verb}` : `state.${n(app)}.${n(coll)}.${verb}`;
}
var CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function isUlid(s) {
  return s.length === 26 && s[0] <= "7" && [...s].every((c) => CROCKFORD.includes(c));
}
function cmpCodePoints(a, b) {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d !== 0)
      return d;
  }
  return x.length - y.length;
}
function canonical(v) {
  if (v === null || typeof v !== "object") {
    if (typeof v === "number") {
      if (!Number.isFinite(v))
        throw new DbError({ kind: "Invalid", field: "value", why: "not a finite number" });
      return Object.is(v, -0) ? "0" : JSON.stringify(v).replace("e+", "e");
    }
    if (typeof v === "bigint")
      return v.toString();
    return JSON.stringify(v);
  }
  if (Array.isArray(v))
    return `[${v.map(canonical).join(",")}]`;
  const o = v;
  const keys = Object.keys(o).filter((k) => o[k] !== void 0).sort(cmpCodePoints);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}
function utf8Len(s) {
  return new TextEncoder().encode(s).length;
}
var SMALL = {
  u8: [0, 255],
  u16: [0, 65535],
  u32: [0, 4294967295],
  i8: [-128, 127],
  i16: [-32768, 32767],
  i32: [-2147483648, 2147483647]
};
var BIG = {
  u64: [0n, (1n << 64n) - 1n],
  i64: [-(1n << 63n), (1n << 63n) - 1n]
};
function bad(field2, why2) {
  throw new DbError({ kind: "Invalid", field: field2, why: why2 });
}
function encodeField(ty, v, field2) {
  if (ty.kind === "option")
    return v === void 0 || v === null ? void 0 : encodeField(ty.of, v, field2);
  if (v === void 0 || v === null)
    bad(field2, "missing");
  switch (ty.kind) {
    case "string":
      return typeof v === "string" ? v : bad(field2, "expected a string");
    case "bool":
      return typeof v === "boolean" ? v : bad(field2, "expected a boolean");
    case "f64":
      return typeof v === "number" && Number.isFinite(v) ? v : bad(field2, "expected a finite number");
    case "millis":
      return typeof v === "number" && Number.isSafeInteger(v) ? v : bad(field2, "expected integer unix ms");
    case "id":
      return typeof v === "string" && isUlid(v) ? v : bad(field2, `not a ULID: ${String(v)}`);
    case "hex": {
      if (!(v instanceof Uint8Array))
        bad(field2, "expected a Uint8Array");
      return [...v].map((b) => b.toString(16).padStart(2, "0")).join("");
    }
    case "list":
      return Array.isArray(v) ? v.map((x, i) => encodeField(ty.of, x, `${field2}[${i}]`) ?? null) : bad(field2, "expected a list");
    case "u64":
    case "i64": {
      const b = typeof v === "bigint" ? v : typeof v === "number" && Number.isSafeInteger(v) ? BigInt(v) : bad(field2, "expected a bigint");
      const [lo, hi] = BIG[ty.kind];
      if (b < lo || b > hi)
        bad(field2, `out of range of ${ty.kind}`);
      return b.toString();
    }
    default: {
      const [lo, hi] = SMALL[ty.kind];
      if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi)
        bad(field2, `expected an integer in ${ty.kind}`);
      return v;
    }
  }
}
function decodeField(ty, j, field2) {
  if (ty.kind === "option")
    return j === void 0 || j === null ? void 0 : decodeField(ty.of, j, field2);
  if (j === void 0 || j === null)
    bad(field2, "missing");
  switch (ty.kind) {
    case "string":
      return typeof j === "string" ? j : bad(field2, "expected a string");
    case "bool":
      return typeof j === "boolean" ? j : bad(field2, "expected a bool");
    case "f64":
      return typeof j === "number" ? j : bad(field2, "expected a number");
    case "millis":
      return typeof j === "number" && Number.isInteger(j) ? j : bad(field2, "expected integer unix ms");
    case "id":
      return typeof j === "string" && isUlid(j) ? j : bad(field2, `not a ULID: ${String(j)}`);
    case "hex": {
      if (typeof j !== "string" || !/^([0-9a-f]{2})*$/.test(j))
        bad(field2, "expected lowercase hex");
      const s = j;
      const out = new Uint8Array(s.length / 2);
      for (let i = 0; i < out.length; i++)
        out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
      return out;
    }
    case "list":
      return Array.isArray(j) ? j.map((x, i) => decodeField(ty.of, x, `${field2}[${i}]`)) : bad(field2, "expected a list");
    case "u64":
    case "i64": {
      if (typeof j !== "string" || !/^-?\d+$/.test(j))
        bad(field2, `expected a decimal string (${ty.kind} is a string on the wire)`);
      return BigInt(j);
    }
    default: {
      const [lo, hi] = SMALL[ty.kind];
      if (typeof j !== "number" || !Number.isInteger(j) || j < lo || j > hi)
        bad(field2, `expected an integer in ${ty.kind}`);
      return j;
    }
  }
}
function boundLen(v) {
  if (typeof v === "string")
    return utf8Len(v);
  if (Array.isArray(v) || v instanceof Uint8Array)
    return v.length;
  return null;
}
function encodeFields(meta, rec) {
  const o = {};
  for (const f of meta.fields) {
    const j = encodeField(f.ty, rec[f.name], f.name);
    if (f.max !== null) {
      const n = boundLen(rec[f.name]);
      if (n !== null && n > f.max)
        bad(f.name, `${n} long, the limit is ${f.max}`);
    }
    if (j !== void 0)
      o[f.name] = j;
  }
  return o;
}
function encode(meta, rec, extra = {}) {
  const o = { ...extra, ...encodeFields(meta, rec), _v: meta.version };
  const s = canonical(o);
  const n = utf8Len(s);
  if (n > MAX_VALUE)
    throw new DbError({ kind: "TooLarge", bytes: n, limit: MAX_VALUE });
  return s;
}
function decodeObj(meta, o) {
  const value = {};
  for (const f of meta.fields) {
    const j = o[f.name];
    if ((j === void 0 || j === null) && f.default !== null && f.default !== void 0)
      value[f.name] = decodeField(f.ty, f.default, f.name);
    else {
      const v = decodeField(f.ty, j, f.name);
      if (v !== void 0)
        value[f.name] = v;
    }
  }
  const known = new Set(meta.fields.map((f) => f.name));
  const extra = {};
  for (const [k, v] of Object.entries(o))
    if (k !== "_v" && !known.has(k))
      extra[k] = v;
  return { value, extra, writerVersion: typeof o._v === "number" ? o._v : 1 };
}

// node_modules/@ce-net/db/dist/src/wire/web/StateStore.js
var MAX_PAYLOAD = 16 << 20;
var WireError = class extends Error {
};
var DecodeError = class extends WireError {
};
var te = new TextEncoder();
var td = new TextDecoder("utf-8", { fatal: true });
function uint(bits) {
  const mx = 2 ** bits - 1;
  return {
    enc(w, v) {
      if (!Number.isInteger(v) || v < 0 || v > mx)
        throw new RangeError(`u${bits} out of range: ${v}`);
      w.varint(v);
    },
    dec(r) {
      const v = r.varint();
      if (v > mx)
        throw new DecodeError(`u${bits} overflow`);
      return v;
    }
  };
}
function sint(bits) {
  const lo = -(2 ** (bits - 1)), hi = 2 ** (bits - 1) - 1;
  return {
    enc(w, v) {
      if (!Number.isInteger(v) || v < lo || v > hi)
        throw new RangeError(`i${bits} out of range: ${v}`);
      w.varint(v >= 0 ? v * 2 : -v * 2 - 1);
    },
    dec(r) {
      const z = r.varint();
      const v = z % 2 === 0 ? z / 2 : -(z + 1) / 2;
      if (v < lo || v > hi)
        throw new DecodeError(`i${bits} overflow`);
      return v;
    }
  };
}
function ubig(bits) {
  const mx = (1n << BigInt(bits)) - 1n;
  return {
    enc(w, v) {
      if (typeof v !== "bigint" || v < 0n || v > mx)
        throw new RangeError(`u${bits} out of range: ${v}`);
      w.varint(v);
    },
    dec(r) {
      const v = r.varbig();
      if (v > mx)
        throw new DecodeError(`u${bits} overflow`);
      return v;
    }
  };
}
function sbig(bits) {
  const b = BigInt(bits);
  const lo = -(1n << b - 1n), hi = (1n << b - 1n) - 1n;
  return {
    enc(w, v) {
      if (typeof v !== "bigint" || v < lo || v > hi)
        throw new RangeError(`i${bits} out of range: ${v}`);
      w.varint(v << 1n ^ v >> b - 1n);
    },
    dec(r) {
      const z = r.varbig();
      const v = z >> 1n ^ -(z & 1n);
      if (v < lo || v > hi)
        throw new DecodeError(`i${bits} overflow`);
      return v;
    }
  };
}
var u16 = uint(16);
var u32 = uint(32);
var i16 = sint(16);
var i32 = sint(32);
var u64 = ubig(64);
var u128 = ubig(128);
var i64 = sbig(64);
var i128 = sbig(128);
var bool = {
  enc: (w, v) => w.byte(v ? 1 : 0),
  dec(r) {
    const c = r.byte();
    if (c > 1)
      throw new DecodeError("bad bool");
    return c === 1;
  }
};
var str = {
  enc(w, v) {
    const d = te.encode(v);
    w.varint(d.length);
    w.bytes(d);
  },
  dec(r) {
    try {
      return td.decode(r.take(r.varint()));
    } catch (e) {
      if (e instanceof WireError)
        throw e;
      throw new DecodeError(String(e));
    }
  }
};
function vec(c) {
  return {
    enc(w, v) {
      w.varint(v.length);
      for (const x of v)
        c.enc(w, x);
    },
    dec(r) {
      const n = r.varint();
      if (n > MAX_PAYLOAD)
        throw new DecodeError("vec too long");
      const o = [];
      for (let i = 0; i < n; i++)
        o.push(c.dec(r));
      return o;
    }
  };
}
function opt(c) {
  return {
    enc(w, v) {
      if (v === null || v === void 0)
        w.byte(0);
      else {
        w.byte(1);
        c.enc(w, v);
      }
    },
    dec(r) {
      const t = r.byte();
      if (t === 0)
        return null;
      if (t === 1)
        return c.dec(r);
      throw new DecodeError("bad option tag");
    }
  };
}
var TABLE = {};
function ref(name) {
  return { enc: (w, v) => TABLE[name].enc(w, v), dec: (r) => TABLE[name].dec(r) };
}
function struct(fields) {
  return {
    enc(w, v) {
      for (const [k, c] of fields)
        c.enc(w, v[k]);
    },
    dec(r) {
      const o = {};
      for (const [k, c] of fields)
        o[k] = c.dec(r);
      return o;
    }
  };
}
var PKCS8_ED25519 = Uint8Array.from([48, 46, 2, 1, 0, 48, 5, 6, 3, 43, 101, 112, 4, 34, 4, 32]);
TABLE["Coll"] = struct([["app", str], ["coll", str]]);
TABLE["Doc"] = struct([["key", str], ["value", str], ["seq", u64], ["version", u64], ["deleted", bool]]);
TABLE["GetReq"] = struct([["at", ref("Coll")], ["key", str], ["cap", str]]);
TABLE["PutReq"] = struct([["at", ref("Coll")], ["key", str], ["value", str], ["if_version", opt(u64)], ["insert_only", bool], ["cap", str]]);
TABLE["PatchReq"] = struct([["at", ref("Coll")], ["key", str], ["fields", str], ["cap", str]]);
TABLE["DeleteReq"] = struct([["at", ref("Coll")], ["key", str], ["cap", str]]);
TABLE["ListReq"] = struct([["at", ref("Coll")], ["prefix", str], ["since", u64], ["limit", u32], ["include_deleted", bool], ["cap", str]]);
TABLE["Page"] = struct([["docs", vec(ref("Doc"))], ["next", opt(u64)]]);
TABLE["WatchReq"] = struct([["at", ref("Coll")], ["since", u64], ["cap", str]]);
TABLE["SchemaReq"] = struct([["app", str], ["cap", str]]);
TABLE["SchemaPutReq"] = struct([["app", str], ["schema", str], ["cap", str]]);
TABLE["PeerPull"] = struct([["peer", str], ["seq", u64], ["last_ok_pull_at", u64], ["age_ms", u64]]);
TABLE["ReplStatus"] = struct([["node", str], ["peers", vec(ref("PeerPull"))]]);
TABLE["StoreHealth"] = struct([["backend", str], ["records", u64], ["head_seq", u64], ["audit_rows", u64], ["schema_hash", u64]]);

// node_modules/@ce-net/db/dist/src/define.js
var Field = class _Field {
  constructor(spec) {
    __publicField(this, "spec");
    this.spec = spec;
  }
  with(p) {
    return new _Field({ ...this.spec, ...p });
  }
  /** The row's key (exactly one field). An `id` key is made (a ULID) when an insert leaves it out. */
  key() {
    return this.with({ key: true });
  }
  /** An equality index: `by<Field>(v)`. */
  index() {
    return this.with({ index: "eq" });
  }
  /** A range index: `by<Field>({ gte, lt, ... })`, ascending or `.desc()`. */
  ordered() {
    return this.with({ index: "ordered" });
  }
  /** At most `n` characters (strings) or items (lists). */
  max(n) {
    return this.with({ max: n });
  }
  /** The schema version that added the field (default 1). */
  since(v) {
    return this.with({ since: v });
  }
  doc(text) {
    return this.with({ doc: text });
  }
  /** Never indexed; kept out of logs. */
  secret() {
    return this.with({ secret: true });
  }
  /** May be absent: `T | undefined`, written as no key. */
  optional() {
    return this.with({ ty: { kind: "option", of: this.spec.ty } });
  }
};
var mk = (ty) => new Field({ ty, key: false, index: null, max: null, since: 1, default: null, secret: false, doc: "" });
var field = {
  string: () => mk({ kind: "string" }),
  bool: () => mk({ kind: "bool" }),
  u8: () => mk({ kind: "u8" }),
  u16: () => mk({ kind: "u16" }),
  u32: () => mk({ kind: "u32" }),
  i8: () => mk({ kind: "i8" }),
  i16: () => mk({ kind: "i16" }),
  i32: () => mk({ kind: "i32" }),
  /** Decimal string on the wire, `bigint` here. */
  u64: () => mk({ kind: "u64" }),
  i64: () => mk({ kind: "i64" }),
  f64: () => mk({ kind: "f64" }),
  /** A 26-character ULID. */
  id: () => mk({ kind: "id" }),
  /** Milliseconds since the epoch. */
  millis: () => mk({ kind: "millis" }),
  /** Bytes, lowercase hex on the wire. */
  hex: () => mk({ kind: "hex" }),
  list: (of) => mk({ kind: "list", of: of.spec.ty })
};
var NAME = /^[A-Za-z0-9._-]{1,64}$/;
function defineRecord(d) {
  for (const n of [d.app, d.collection])
    if (!NAME.test(n))
      throw new Error(`defineRecord: '${n}' is not a name ([A-Za-z0-9._-]{1,64})`);
  const fields = Object.entries(d.fields).map(([name, f]) => ({ name, ...f.spec }));
  const keys = fields.filter((f) => f.key);
  if (keys.length !== 1)
    throw new Error(`defineRecord ${d.app}/${d.collection}: exactly one field is .key(), found ${keys.length}`);
  for (const f of fields)
    if (f.secret && f.index)
      throw new Error(`defineRecord: a secret field is never indexed (${f.name})`);
  const meta = {
    type: d.type ?? d.collection.charAt(0).toUpperCase() + d.collection.slice(1),
    app: d.app,
    collection: d.collection,
    version: d.version,
    consistency: "lww",
    key: keys[0].name,
    doc: d.doc ?? "",
    hash_keys: false,
    per_person: false,
    replicas: [],
    mirror_limit: d.mirrorLimit ?? 5e3,
    max_value: MAX_VALUE,
    fields
  };
  return {
    meta,
    of(db) {
      const c = db.collection(meta);
      const by = {};
      for (const f of fields) {
        if (!f.index)
          continue;
        const m = `by${f.name.charAt(0).toUpperCase()}${f.name.slice(1)}`;
        by[m] = f.index === "ordered" ? (r) => c.indexRange(f.name, r) : (v) => c.indexEq(f.name, v);
      }
      return Object.assign(c, by);
    }
  };
}

// src/sha256.ts
var K = new Uint32Array([
  1116352408,
  1899447441,
  3049323471,
  3921009573,
  961987163,
  1508970993,
  2453635748,
  2870763221,
  3624381080,
  310598401,
  607225278,
  1426881987,
  1925078388,
  2162078206,
  2614888103,
  3248222580,
  3835390401,
  4022224774,
  264347078,
  604807628,
  770255983,
  1249150122,
  1555081692,
  1996064986,
  2554220882,
  2821834349,
  2952996808,
  3210313671,
  3336571891,
  3584528711,
  113926993,
  338241895,
  666307205,
  773529912,
  1294757372,
  1396182291,
  1695183700,
  1986661051,
  2177026350,
  2456956037,
  2730485921,
  2820302411,
  3259730800,
  3345764771,
  3516065817,
  3600352804,
  4094571909,
  275423344,
  430227734,
  506948616,
  659060556,
  883997877,
  958139571,
  1322822218,
  1537002063,
  1747873779,
  1955562222,
  2024104815,
  2227730452,
  2361852424,
  2428436474,
  2756734187,
  3204031479,
  3329325298
]);
function sha256Hex(text) {
  const msg = new TextEncoder().encode(text);
  const len = msg.length;
  const total = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(msg);
  buf[len] = 128;
  const bits = len * 8;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, Math.floor(bits / 4294967296));
  dv.setUint32(total - 4, bits >>> 0);
  const h = new Uint32Array([1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225]);
  const w = new Uint32Array(64);
  const rotr = (x, n) => x >>> n | x << 32 - n;
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ w[i - 15] >>> 3;
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ w[i - 2] >>> 10;
      w[i] = w[i - 16] + s0 + w[i - 7] + s1 >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = e & f ^ ~e & g;
      const t1 = hh + S1 + ch + K[i] + w[i] >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = a & b ^ a & c ^ b & c;
      const t2 = S0 + maj >>> 0;
      hh = g;
      g = f;
      f = e;
      e = d + t1 >>> 0;
      d = c;
      c = b;
      b = a;
      a = t1 + t2 >>> 0;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}

// src/replica.ts
var Part = defineRecord({
  app: "offline-merge",
  collection: "parts",
  version: 1,
  type: "Part",
  fields: {
    id: field.string().key().max(8),
    name: field.string().max(40),
    qty: field.u32(),
    bin: field.string().max(6)
  }
});
var cmpStr = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function cmpHlc(a, b) {
  return a.w - b.w || a.c - b.c || cmpStr(a.n, b.n);
}
var label = (h) => `${h.w}.${h.c}.${h.n}`;
var Clock = class {
  constructor(node) {
    this.node = node;
    __publicField(this, "w", 0);
    __publicField(this, "c", 0);
  }
  tick(pt) {
    if (pt > this.w) {
      this.w = pt;
      this.c = 0;
    } else this.c += 1;
    return { w: this.w, c: this.c, n: this.node };
  }
  recv(m, pt) {
    const w = Math.max(this.w, m.w, pt);
    let c;
    if (w === this.w && w === m.w) c = Math.max(this.c, m.c) + 1;
    else if (w === this.w) c = this.c + 1;
    else if (w === m.w) c = m.c + 1;
    else c = 0;
    this.w = w;
    this.c = c;
  }
};
function hashInput(s) {
  let t = "";
  for (const k of [...s.live.keys()].sort(cmpStr)) t += `${k}	${s.live.get(k)}
`;
  for (const k of [...s.gone].sort(cmpStr)) t += `-	${k}
`;
  return t;
}
var stateHash = (s) => sha256Hex(hashInput(s));
function rowOf(s, key) {
  const t = s.live.get(key);
  return t === void 0 ? void 0 : JSON.parse(t);
}
function merge(ops) {
  const deleted = /* @__PURE__ */ new Set();
  const fields = /* @__PURE__ */ new Map();
  for (const op of ops) {
    if (op.kind === "delete") {
      deleted.add(op.key);
      continue;
    }
    let row = fields.get(op.key);
    if (!row) fields.set(op.key, row = /* @__PURE__ */ new Map());
    for (const [name, v] of Object.entries(op.fields ?? {})) {
      const cur = row.get(name);
      if (cur && cmpHlc(cur[0], op.hlc) >= 0) continue;
      row.set(name, [op.hlc, v]);
    }
  }
  const live = /* @__PURE__ */ new Map();
  for (const [k, row] of fields) {
    if (deleted.has(k)) continue;
    const o = {};
    for (const [n, [, v]] of row) o[n] = v;
    o.id = k;
    try {
      const d = decodeObj(Part.meta, o);
      live.set(k, encode(Part.meta, d.value));
    } catch {
    }
  }
  return { live, gone: [...deleted].sort(cmpStr) };
}
var FIELDS = ["name", "qty", "bin"];
var Replica = class {
  constructor(name) {
    this.name = name;
    __publicField(this, "clock");
    __publicField(this, "log", []);
    __publicField(this, "seen", {});
    /** The scripted physical clock (scenarios); undefined reads Date.now(). */
    __publicField(this, "wall");
    this.clock = new Clock(name);
  }
  pt() {
    return this.wall ?? Date.now();
  }
  state() {
    return merge(this.log);
  }
  vv() {
    return { ...this.seen };
  }
  /** A local edit, checked against the Part record and the merge state. Throws a message like ce-db's. */
  local(e) {
    const st = this.state();
    let key;
    let op;
    if ("delete" in e) {
      key = e.delete;
      if (st.gone.includes(key)) throw new Error(`not found: ${key} is already deleted`);
      if (!st.live.has(key)) throw new Error(`not found: ${key}`);
      op = { kind: "delete" };
    } else {
      key = e.set;
      if (st.gone.includes(key)) throw new Error(`not found: ${key} was deleted`);
      for (const k of Object.keys(e.fields)) if (!FIELDS.includes(k)) throw new Error(`invalid ${k}: not a field of parts`);
      if (Object.keys(e.fields).length === 0) throw new Error("invalid fields: nothing to write");
      const cand = { ...rowOf(st, key) ?? {}, ...e.fields, id: key };
      delete cand._v;
      let enc;
      try {
        const d = decodeObj(Part.meta, cand);
        enc = encodeFields(Part.meta, d.value);
      } catch (err2) {
        throw new Error(err2 instanceof DbError ? err2.message : String(err2));
      }
      const norm = {};
      for (const k of Object.keys(e.fields)) norm[k] = enc[k];
      op = { kind: "set", fields: norm };
    }
    const hlc = this.clock.tick(this.pt());
    const seq = (this.seen[this.name] ?? 0) + 1;
    const full = { by: this.name, seq, hlc, key, ...op };
    this.seen[this.name] = seq;
    this.log.push(full);
    return full;
  }
  missing(vv) {
    return this.log.filter((o) => o.seq > (vv[o.by] ?? 0));
  }
  receive(ops) {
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
};

// src/diff.ts
var cmpStr2 = (a, b) => a < b ? -1 : a > b ? 1 : 0;
var sortedSet = (xs) => [...new Set(xs)].sort(cmpStr2);
function why(win, lose) {
  if (win.w !== lose.w) return "later hybrid clock";
  if (win.c !== lose.c) return "same millisecond, higher counter";
  return "same clock reading, node name breaks the tie";
}
function resolve(a, b) {
  const ka = new Set(a.map((o) => o.key));
  const both = sortedSet(b.map((o) => o.key).filter((k) => ka.has(k)));
  const out = [];
  for (const k of both) {
    const oa = a.filter((o) => o.key === k);
    const ob = b.filter((o) => o.key === k);
    const all = [...oa, ...ob];
    const dels = all.filter((o) => o.kind === "delete");
    if (dels.length) {
      const deleters = sortedSet(dels.map((o) => o.by));
      out.push({
        key: k,
        field: null,
        rule: deleters.length > 1 ? "both deleted it" : "delete beats edit",
        winner: { by: deleters.join("+"), value: "deleted", hlc: label(dels[0].hlc) },
        lost: all.filter((o) => !deleters.includes(o.by) && o.kind === "set").map((o) => ({ by: o.by, hlc: label(o.hlc), fields: o.fields }))
      });
      continue;
    }
    const fieldsOf = (ops) => ops.flatMap((o) => Object.keys(o.fields ?? {}));
    const fa = fieldsOf(oa);
    const fb = fieldsOf(ob);
    for (const f of sortedSet([...fa, ...fb])) {
      const last = (ops) => ops.filter((o) => o.fields && f in o.fields).reduce((m, o) => !m || cmpHlc(o.hlc, m.hlc) >= 0 ? o : m, void 0);
      const x = last(oa);
      const y = last(ob);
      if (x && y) {
        const [w, l] = cmpHlc(x.hlc, y.hlc) > 0 ? [x, y] : [y, x];
        out.push({
          key: k,
          field: f,
          rule: why(w.hlc, l.hlc),
          winner: { by: w.by, value: w.fields[f], hlc: label(w.hlc) },
          lost: [{ by: l.by, value: l.fields[f], hlc: label(l.hlc) }]
        });
      } else {
        const o = x ?? y;
        out.push({ key: k, field: f, rule: "only one side wrote this field: both edits kept", winner: { by: o.by, value: o.fields[f], hlc: label(o.hlc) }, lost: [] });
      }
    }
  }
  return out;
}

// ../scenarios/partition-1.json
var partition_1_default = {
  clock: {
    laptop: 1e3,
    phone: 1e3
  },
  conformance: "db-conformance M1",
  expect: {
    gone: [
      "p7"
    ],
    hash: "2891c5de7869e5f598e0d782899e872088e715056a86efd101c04d14696ecf83",
    log_len: {
      laptop: 16,
      phone: 16
    },
    plugs: [
      {
        changed: {
          laptop: {
            added: [],
            changed: {
              p12: {
                name: "M6 bolt, zinc plated"
              }
            },
            removed: []
          },
          phone: {
            added: [],
            changed: {
              p12: {
                qty: 40
              }
            },
            removed: [
              "p7"
            ]
          }
        },
        resolutions: [
          {
            field: "name",
            key: "p12",
            lost: [],
            rule: "only one side wrote this field: both edits kept",
            winner: {
              by: "phone",
              hlc: "2003.0.phone",
              value: "M6 bolt, zinc plated"
            }
          },
          {
            field: "qty",
            key: "p12",
            lost: [],
            rule: "only one side wrote this field: both edits kept",
            winner: {
              by: "laptop",
              hlc: "2000.0.laptop",
              value: 40
            }
          },
          {
            field: null,
            key: "p7",
            lost: [
              {
                by: "phone",
                fields: {
                  qty: 9
                },
                hlc: "2020.0.phone"
              }
            ],
            rule: "delete beats edit",
            winner: {
              by: "laptop",
              hlc: "2010.0.laptop",
              value: "deleted"
            }
          }
        ]
      }
    ],
    refused: [],
    rows: [
      {
        _v: 1,
        bin: "A1",
        id: "p1",
        name: "M3 socket screw",
        qty: 200
      },
      {
        _v: 1,
        bin: "A3",
        id: "p10",
        name: "T-nut M5",
        qty: 120
      },
      {
        _v: 1,
        bin: "D2",
        id: "p11",
        name: "Shaft, 8 mm",
        qty: 5
      },
      {
        _v: 1,
        bin: "A4",
        id: "p12",
        name: "M6 bolt, zinc plated",
        qty: 40
      },
      {
        _v: 1,
        bin: "A1",
        id: "p2",
        name: "M3 hex nut",
        qty: 340
      },
      {
        _v: 1,
        bin: "A2",
        id: "p3",
        name: "M4 washer",
        qty: 150
      },
      {
        _v: 1,
        bin: "B1",
        id: "p4",
        name: "608 bearing",
        qty: 24
      },
      {
        _v: 1,
        bin: "B2",
        id: "p5",
        name: "GT2 belt, 1 m",
        qty: 6
      },
      {
        _v: 1,
        bin: "B2",
        id: "p6",
        name: "20T pulley",
        qty: 12
      },
      {
        _v: 1,
        bin: "C2",
        id: "p8",
        name: "Limit switch",
        qty: 10
      },
      {
        _v: 1,
        bin: "D1",
        id: "p9",
        name: "2020 extrusion, 500 mm",
        qty: 8
      }
    ]
  },
  id: "partition-1",
  replicas: [
    "laptop",
    "phone"
  ],
  steps: [
    {
      at: 1e3,
      on: "laptop",
      seed: [
        {
          bin: "A1",
          id: "p1",
          name: "M3 socket screw",
          qty: 200
        },
        {
          bin: "A1",
          id: "p2",
          name: "M3 hex nut",
          qty: 340
        },
        {
          bin: "A2",
          id: "p3",
          name: "M4 washer",
          qty: 150
        },
        {
          bin: "B1",
          id: "p4",
          name: "608 bearing",
          qty: 24
        },
        {
          bin: "B2",
          id: "p5",
          name: "GT2 belt, 1 m",
          qty: 6
        },
        {
          bin: "B2",
          id: "p6",
          name: "20T pulley",
          qty: 12
        },
        {
          bin: "C1",
          id: "p7",
          name: "NEMA 17 motor",
          qty: 4
        },
        {
          bin: "C2",
          id: "p8",
          name: "Limit switch",
          qty: 10
        },
        {
          bin: "D1",
          id: "p9",
          name: "2020 extrusion, 500 mm",
          qty: 8
        },
        {
          bin: "A3",
          id: "p10",
          name: "T-nut M5",
          qty: 120
        },
        {
          bin: "D2",
          id: "p11",
          name: "Shaft, 8 mm",
          qty: 5
        },
        {
          bin: "A4",
          id: "p12",
          name: "M6 bolt",
          qty: 60
        }
      ]
    },
    {
      do: "cut"
    },
    {
      at: 2e3,
      fields: {
        qty: 40
      },
      on: "laptop",
      set: "p12"
    },
    {
      at: 2003,
      fields: {
        name: "M6 bolt, zinc plated"
      },
      on: "phone",
      set: "p12"
    },
    {
      at: 2010,
      delete: "p7",
      on: "laptop"
    },
    {
      at: 2020,
      fields: {
        qty: 9
      },
      on: "phone",
      set: "p7"
    },
    {
      do: "plug"
    }
  ],
  story: "A laptop and a phone share the parts list. The cable is pulled. The laptop changes the quantity of part 12 and the phone renames it; the laptop deletes part 7 and the phone edits it. The cable goes back in.",
  title: "The story: quantity against rename on part 12, delete against edit on part 7"
};

// ../scenarios/partition-2.json
var partition_2_default = {
  clock: {
    laptop: 1e3,
    phone: 1e3
  },
  conformance: "db-conformance M2",
  expect: {
    gone: [],
    hash: "68153f90ba85ed2ea7001862c0683375d770963261ab7d98cf226ac1a2f41ac1",
    log_len: {
      laptop: 17,
      phone: 17
    },
    plugs: [
      {
        changed: {
          laptop: {
            added: [],
            changed: {
              p3: {
                qty: 90
              }
            },
            removed: []
          },
          phone: {
            added: [],
            changed: {
              p3: {
                bin: "A9"
              },
              p4: {
                qty: 22
              }
            },
            removed: []
          }
        },
        resolutions: [
          {
            field: "bin",
            key: "p3",
            lost: [],
            rule: "only one side wrote this field: both edits kept",
            winner: {
              by: "laptop",
              hlc: "3500.0.laptop",
              value: "A9"
            }
          },
          {
            field: "qty",
            key: "p3",
            lost: [
              {
                by: "laptop",
                hlc: "3000.0.laptop",
                value: 140
              }
            ],
            rule: "later hybrid clock",
            winner: {
              by: "phone",
              hlc: "3400.0.phone",
              value: 90
            }
          },
          {
            field: "qty",
            key: "p4",
            lost: [
              {
                by: "phone",
                hlc: "3100.0.phone",
                value: 20
              }
            ],
            rule: "later hybrid clock",
            winner: {
              by: "laptop",
              hlc: "3200.0.laptop",
              value: 22
            }
          }
        ]
      }
    ],
    refused: [],
    rows: [
      {
        _v: 1,
        bin: "A1",
        id: "p1",
        name: "M3 socket screw",
        qty: 200
      },
      {
        _v: 1,
        bin: "A3",
        id: "p10",
        name: "T-nut M5",
        qty: 120
      },
      {
        _v: 1,
        bin: "D2",
        id: "p11",
        name: "Shaft, 8 mm",
        qty: 5
      },
      {
        _v: 1,
        bin: "A4",
        id: "p12",
        name: "M6 bolt",
        qty: 60
      },
      {
        _v: 1,
        bin: "A1",
        id: "p2",
        name: "M3 hex nut",
        qty: 340
      },
      {
        _v: 1,
        bin: "A9",
        id: "p3",
        name: "M4 washer",
        qty: 90
      },
      {
        _v: 1,
        bin: "B1",
        id: "p4",
        name: "608 bearing",
        qty: 22
      },
      {
        _v: 1,
        bin: "B2",
        id: "p5",
        name: "GT2 belt, 1 m",
        qty: 6
      },
      {
        _v: 1,
        bin: "B2",
        id: "p6",
        name: "20T pulley",
        qty: 12
      },
      {
        _v: 1,
        bin: "C1",
        id: "p7",
        name: "NEMA 17 motor",
        qty: 4
      },
      {
        _v: 1,
        bin: "C2",
        id: "p8",
        name: "Limit switch",
        qty: 10
      },
      {
        _v: 1,
        bin: "D1",
        id: "p9",
        name: "2020 extrusion, 500 mm",
        qty: 8
      }
    ]
  },
  id: "partition-2",
  replicas: [
    "laptop",
    "phone"
  ],
  steps: [
    {
      at: 1e3,
      on: "laptop",
      seed: [
        {
          bin: "A1",
          id: "p1",
          name: "M3 socket screw",
          qty: 200
        },
        {
          bin: "A1",
          id: "p2",
          name: "M3 hex nut",
          qty: 340
        },
        {
          bin: "A2",
          id: "p3",
          name: "M4 washer",
          qty: 150
        },
        {
          bin: "B1",
          id: "p4",
          name: "608 bearing",
          qty: 24
        },
        {
          bin: "B2",
          id: "p5",
          name: "GT2 belt, 1 m",
          qty: 6
        },
        {
          bin: "B2",
          id: "p6",
          name: "20T pulley",
          qty: 12
        },
        {
          bin: "C1",
          id: "p7",
          name: "NEMA 17 motor",
          qty: 4
        },
        {
          bin: "C2",
          id: "p8",
          name: "Limit switch",
          qty: 10
        },
        {
          bin: "D1",
          id: "p9",
          name: "2020 extrusion, 500 mm",
          qty: 8
        },
        {
          bin: "A3",
          id: "p10",
          name: "T-nut M5",
          qty: 120
        },
        {
          bin: "D2",
          id: "p11",
          name: "Shaft, 8 mm",
          qty: 5
        },
        {
          bin: "A4",
          id: "p12",
          name: "M6 bolt",
          qty: 60
        }
      ]
    },
    {
      do: "cut"
    },
    {
      at: 3e3,
      fields: {
        qty: 140
      },
      on: "laptop",
      set: "p3"
    },
    {
      at: 3100,
      fields: {
        qty: 20
      },
      on: "phone",
      set: "p4"
    },
    {
      at: 3200,
      fields: {
        qty: 22
      },
      on: "laptop",
      set: "p4"
    },
    {
      at: 3400,
      fields: {
        qty: 90
      },
      on: "phone",
      set: "p3"
    },
    {
      at: 3500,
      fields: {
        bin: "A9"
      },
      on: "laptop",
      set: "p3"
    },
    {
      do: "plug"
    }
  ],
  story: "Both sides change the quantity of part 3 and of part 4 while apart; the laptop also moves part 3 to another bin. Each field is decided on its own: part 3 takes the phone's quantity and the laptop's bin.",
  title: "The same field on both sides: the later hybrid clock wins, field by field"
};

// ../scenarios/partition-3.json
var partition_3_default = {
  clock: {
    laptop: 1e3,
    phone: 1e3
  },
  conformance: "db-conformance M3",
  expect: {
    gone: [],
    hash: "5b92fef13c51bd6bde73e73c61d04a8a7fc7053dceb2f014d6600d574275b24f",
    log_len: {
      laptop: 16,
      phone: 16
    },
    plugs: [
      {
        changed: {
          laptop: {
            added: [],
            changed: {
              p5: {
                qty: 5
              },
              p6: {
                qty: 11
              }
            },
            removed: []
          },
          phone: {
            added: [],
            changed: {},
            removed: []
          }
        },
        resolutions: [
          {
            field: "qty",
            key: "p6",
            lost: [
              {
                by: "laptop",
                hlc: "10000.1.laptop",
                value: 13
              }
            ],
            rule: "same millisecond, higher counter",
            winner: {
              by: "phone",
              hlc: "10000.3.phone",
              value: 11
            }
          }
        ]
      }
    ],
    refused: [],
    rows: [
      {
        _v: 1,
        bin: "A1",
        id: "p1",
        name: "M3 socket screw",
        qty: 200
      },
      {
        _v: 1,
        bin: "A3",
        id: "p10",
        name: "T-nut M5",
        qty: 120
      },
      {
        _v: 1,
        bin: "D2",
        id: "p11",
        name: "Shaft, 8 mm",
        qty: 5
      },
      {
        _v: 1,
        bin: "A4",
        id: "p12",
        name: "M6 bolt",
        qty: 60
      },
      {
        _v: 1,
        bin: "A1",
        id: "p2",
        name: "M3 hex nut",
        qty: 340
      },
      {
        _v: 1,
        bin: "A2",
        id: "p3",
        name: "M4 washer",
        qty: 150
      },
      {
        _v: 1,
        bin: "B1",
        id: "p4",
        name: "608 bearing",
        qty: 24
      },
      {
        _v: 1,
        bin: "B2",
        id: "p5",
        name: "GT2 belt, 1 m",
        qty: 5
      },
      {
        _v: 1,
        bin: "B2",
        id: "p6",
        name: "20T pulley",
        qty: 11
      },
      {
        _v: 1,
        bin: "C1",
        id: "p7",
        name: "NEMA 17 motor",
        qty: 4
      },
      {
        _v: 1,
        bin: "C2",
        id: "p8",
        name: "Limit switch",
        qty: 10
      },
      {
        _v: 1,
        bin: "D1",
        id: "p9",
        name: "2020 extrusion, 500 mm",
        qty: 8
      }
    ]
  },
  id: "partition-3",
  replicas: [
    "laptop",
    "phone"
  ],
  steps: [
    {
      at: 1e3,
      on: "laptop",
      seed: [
        {
          bin: "A1",
          id: "p1",
          name: "M3 socket screw",
          qty: 200
        },
        {
          bin: "A1",
          id: "p2",
          name: "M3 hex nut",
          qty: 340
        },
        {
          bin: "A2",
          id: "p3",
          name: "M4 washer",
          qty: 150
        },
        {
          bin: "B1",
          id: "p4",
          name: "608 bearing",
          qty: 24
        },
        {
          bin: "B2",
          id: "p5",
          name: "GT2 belt, 1 m",
          qty: 6
        },
        {
          bin: "B2",
          id: "p6",
          name: "20T pulley",
          qty: 12
        },
        {
          bin: "C1",
          id: "p7",
          name: "NEMA 17 motor",
          qty: 4
        },
        {
          bin: "C2",
          id: "p8",
          name: "Limit switch",
          qty: 10
        },
        {
          bin: "D1",
          id: "p9",
          name: "2020 extrusion, 500 mm",
          qty: 8
        },
        {
          bin: "A3",
          id: "p10",
          name: "T-nut M5",
          qty: 120
        },
        {
          bin: "D2",
          id: "p11",
          name: "Shaft, 8 mm",
          qty: 5
        },
        {
          bin: "A4",
          id: "p12",
          name: "M6 bolt",
          qty: 60
        }
      ]
    },
    {
      at: 8e3,
      do: "clock",
      note: "two seconds behind the laptop",
      on: "phone"
    },
    {
      at: 1e4,
      fields: {
        qty: 7
      },
      on: "laptop",
      set: "p5"
    },
    {
      do: "cut"
    },
    {
      at: 8100,
      fields: {
        qty: 5
      },
      on: "phone",
      set: "p5"
    },
    {
      at: 8150,
      fields: {
        qty: 11
      },
      on: "phone",
      set: "p6"
    },
    {
      at: 1e4,
      fields: {
        qty: 13
      },
      on: "laptop",
      set: "p6"
    },
    {
      do: "plug"
    }
  ],
  story: "The phone's wall clock reads two seconds behind the laptop's. It sees the laptop's write to part 5, then, offline, writes part 5 again. A plain wall clock would let the laptop's older write win; the hybrid clock carries the laptop's time into the phone, so the phone's later edit wins. On part 6 both write in the same millisecond of hybrid time and the counter decides.",
  title: "A phone whose clock is two seconds slow: the hybrid clock keeps cause before effect"
};

// ../scenarios/partition-4.json
var partition_4_default = {
  clock: {
    laptop: 1e3,
    phone: 1e3
  },
  conformance: "db-conformance M4",
  expect: {
    gone: [
      "p10",
      "p9"
    ],
    hash: "bff13b80f1699d89e8d2cba97ce4fa6f0d0cf57598123b76df0edb66b8a0ea29",
    log_len: {
      laptop: 19,
      phone: 19
    },
    plugs: [
      {
        changed: {
          laptop: {
            added: [],
            changed: {
              p8: {
                name: "Limit switch, NC"
              }
            },
            removed: []
          },
          phone: {
            added: [],
            changed: {},
            removed: [
              "p10"
            ]
          }
        },
        resolutions: [
          {
            field: null,
            key: "p10",
            lost: [
              {
                by: "phone",
                fields: {
                  qty: 100
                },
                hlc: "20040.0.phone"
              },
              {
                by: "phone",
                fields: {
                  bin: "A5"
                },
                hlc: "20050.0.phone"
              }
            ],
            rule: "delete beats edit",
            winner: {
              by: "laptop",
              hlc: "20030.0.laptop",
              value: "deleted"
            }
          },
          {
            field: "name",
            key: "p8",
            lost: [
              {
                by: "laptop",
                hlc: "20000.0.laptop",
                value: "Limit switch, roller"
              }
            ],
            rule: "same clock reading, node name breaks the tie",
            winner: {
              by: "phone",
              hlc: "20000.0.phone",
              value: "Limit switch, NC"
            }
          },
          {
            field: null,
            key: "p9",
            lost: [],
            rule: "both deleted it",
            winner: {
              by: "laptop+phone",
              hlc: "20010.0.laptop",
              value: "deleted"
            }
          }
        ]
      }
    ],
    refused: [],
    rows: [
      {
        _v: 1,
        bin: "A1",
        id: "p1",
        name: "M3 socket screw",
        qty: 200
      },
      {
        _v: 1,
        bin: "D2",
        id: "p11",
        name: "Shaft, 8 mm",
        qty: 5
      },
      {
        _v: 1,
        bin: "A4",
        id: "p12",
        name: "M6 bolt",
        qty: 60
      },
      {
        _v: 1,
        bin: "A1",
        id: "p2",
        name: "M3 hex nut",
        qty: 340
      },
      {
        _v: 1,
        bin: "A2",
        id: "p3",
        name: "M4 washer",
        qty: 150
      },
      {
        _v: 1,
        bin: "B1",
        id: "p4",
        name: "608 bearing",
        qty: 24
      },
      {
        _v: 1,
        bin: "B2",
        id: "p5",
        name: "GT2 belt, 1 m",
        qty: 6
      },
      {
        _v: 1,
        bin: "B2",
        id: "p6",
        name: "20T pulley",
        qty: 12
      },
      {
        _v: 1,
        bin: "C1",
        id: "p7",
        name: "NEMA 17 motor",
        qty: 4
      },
      {
        _v: 1,
        bin: "C2",
        id: "p8",
        name: "Limit switch, NC",
        qty: 10
      }
    ]
  },
  id: "partition-4",
  replicas: [
    "laptop",
    "phone"
  ],
  steps: [
    {
      at: 1e3,
      on: "laptop",
      seed: [
        {
          bin: "A1",
          id: "p1",
          name: "M3 socket screw",
          qty: 200
        },
        {
          bin: "A1",
          id: "p2",
          name: "M3 hex nut",
          qty: 340
        },
        {
          bin: "A2",
          id: "p3",
          name: "M4 washer",
          qty: 150
        },
        {
          bin: "B1",
          id: "p4",
          name: "608 bearing",
          qty: 24
        },
        {
          bin: "B2",
          id: "p5",
          name: "GT2 belt, 1 m",
          qty: 6
        },
        {
          bin: "B2",
          id: "p6",
          name: "20T pulley",
          qty: 12
        },
        {
          bin: "C1",
          id: "p7",
          name: "NEMA 17 motor",
          qty: 4
        },
        {
          bin: "C2",
          id: "p8",
          name: "Limit switch",
          qty: 10
        },
        {
          bin: "D1",
          id: "p9",
          name: "2020 extrusion, 500 mm",
          qty: 8
        },
        {
          bin: "A3",
          id: "p10",
          name: "T-nut M5",
          qty: 120
        },
        {
          bin: "D2",
          id: "p11",
          name: "Shaft, 8 mm",
          qty: 5
        },
        {
          bin: "A4",
          id: "p12",
          name: "M6 bolt",
          qty: 60
        }
      ]
    },
    {
      do: "cut"
    },
    {
      at: 2e4,
      fields: {
        name: "Limit switch, roller"
      },
      on: "laptop",
      set: "p8"
    },
    {
      at: 2e4,
      fields: {
        name: "Limit switch, NC"
      },
      on: "phone",
      set: "p8"
    },
    {
      at: 20010,
      delete: "p9",
      on: "laptop"
    },
    {
      at: 20020,
      delete: "p9",
      on: "phone"
    },
    {
      at: 20030,
      delete: "p10",
      on: "laptop"
    },
    {
      at: 20040,
      fields: {
        qty: 100
      },
      on: "phone",
      set: "p10"
    },
    {
      at: 20050,
      fields: {
        bin: "A5"
      },
      on: "phone",
      set: "p10"
    },
    {
      do: "plug"
    }
  ],
  story: "Both sides rename part 8 at the same millisecond with the same counter: the node name breaks the tie, the same way on both. Both delete part 9. The laptop deletes part 10 while the phone edits it twice; both edits are lost to the delete.",
  title: "Same instant on both sides, both delete, delete against two edits"
};

// ../scenarios/partition-5.json
var partition_5_default = {
  clock: {
    laptop: 1e3,
    phone: 1e3
  },
  conformance: "db-conformance M5",
  expect: {
    gone: [
      "p14"
    ],
    hash: "71950bdf8db301d993a3f1bf55b0d752131a8453dc388303143521ca4a6bddab",
    log_len: {
      laptop: 17,
      phone: 17
    },
    plugs: [
      {
        changed: {
          laptop: {
            added: [
              "p14"
            ],
            changed: {},
            removed: []
          },
          phone: {
            added: [
              "p13"
            ],
            changed: {},
            removed: []
          }
        },
        resolutions: []
      },
      {
        changed: {
          laptop: {
            added: [],
            changed: {
              p13: {
                qty: 3
              }
            },
            removed: []
          },
          phone: {
            added: [],
            changed: {},
            removed: [
              "p14"
            ]
          }
        },
        resolutions: [
          {
            field: null,
            key: "p14",
            lost: [
              {
                by: "phone",
                fields: {
                  name: "Cable chain, 1.5 m"
                },
                hlc: "31020.0.phone"
              }
            ],
            rule: "delete beats edit",
            winner: {
              by: "laptop",
              hlc: "31010.0.laptop",
              value: "deleted"
            }
          }
        ]
      }
    ],
    refused: [
      {
        at: 30020,
        err: "invalid qty: expected an integer in u32",
        on: "phone",
        request: "set p1 qty=-3"
      },
      {
        at: 30030,
        err: "invalid name: 44 long, the limit is 40",
        on: "laptop",
        request: 'set p2 name="M3 hex nut, nylon insert, stainless steel A2"'
      },
      {
        at: 32e3,
        err: "not found: p14 was deleted",
        on: "phone",
        request: "set p14 qty=2"
      },
      {
        at: 32010,
        err: "not found: p14 was deleted",
        on: "laptop",
        request: 'set p14 bin="E2"'
      }
    ],
    rows: [
      {
        _v: 1,
        bin: "A1",
        id: "p1",
        name: "M3 socket screw",
        qty: 200
      },
      {
        _v: 1,
        bin: "A3",
        id: "p10",
        name: "T-nut M5",
        qty: 120
      },
      {
        _v: 1,
        bin: "D2",
        id: "p11",
        name: "Shaft, 8 mm",
        qty: 5
      },
      {
        _v: 1,
        bin: "A4",
        id: "p12",
        name: "M6 bolt",
        qty: 60
      },
      {
        _v: 1,
        bin: "B3",
        id: "p13",
        name: "Belt tensioner",
        qty: 3
      },
      {
        _v: 1,
        bin: "A1",
        id: "p2",
        name: "M3 hex nut",
        qty: 340
      },
      {
        _v: 1,
        bin: "A2",
        id: "p3",
        name: "M4 washer",
        qty: 150
      },
      {
        _v: 1,
        bin: "B1",
        id: "p4",
        name: "608 bearing",
        qty: 24
      },
      {
        _v: 1,
        bin: "B2",
        id: "p5",
        name: "GT2 belt, 1 m",
        qty: 6
      },
      {
        _v: 1,
        bin: "B2",
        id: "p6",
        name: "20T pulley",
        qty: 12
      },
      {
        _v: 1,
        bin: "C1",
        id: "p7",
        name: "NEMA 17 motor",
        qty: 4
      },
      {
        _v: 1,
        bin: "C2",
        id: "p8",
        name: "Limit switch",
        qty: 10
      },
      {
        _v: 1,
        bin: "D1",
        id: "p9",
        name: "2020 extrusion, 500 mm",
        qty: 8
      }
    ]
  },
  id: "partition-5",
  replicas: [
    "laptop",
    "phone"
  ],
  steps: [
    {
      at: 1e3,
      on: "laptop",
      seed: [
        {
          bin: "A1",
          id: "p1",
          name: "M3 socket screw",
          qty: 200
        },
        {
          bin: "A1",
          id: "p2",
          name: "M3 hex nut",
          qty: 340
        },
        {
          bin: "A2",
          id: "p3",
          name: "M4 washer",
          qty: 150
        },
        {
          bin: "B1",
          id: "p4",
          name: "608 bearing",
          qty: 24
        },
        {
          bin: "B2",
          id: "p5",
          name: "GT2 belt, 1 m",
          qty: 6
        },
        {
          bin: "B2",
          id: "p6",
          name: "20T pulley",
          qty: 12
        },
        {
          bin: "C1",
          id: "p7",
          name: "NEMA 17 motor",
          qty: 4
        },
        {
          bin: "C2",
          id: "p8",
          name: "Limit switch",
          qty: 10
        },
        {
          bin: "D1",
          id: "p9",
          name: "2020 extrusion, 500 mm",
          qty: 8
        },
        {
          bin: "A3",
          id: "p10",
          name: "T-nut M5",
          qty: 120
        },
        {
          bin: "D2",
          id: "p11",
          name: "Shaft, 8 mm",
          qty: 5
        },
        {
          bin: "A4",
          id: "p12",
          name: "M6 bolt",
          qty: 60
        }
      ]
    },
    {
      do: "cut"
    },
    {
      at: 3e4,
      fields: {
        bin: "B3",
        name: "Belt tensioner",
        qty: 2
      },
      on: "laptop",
      set: "p13"
    },
    {
      at: 30010,
      fields: {
        bin: "E1",
        name: "Cable chain, 1 m",
        qty: 1
      },
      on: "phone",
      set: "p14"
    },
    {
      at: 30020,
      fields: {
        qty: -3
      },
      on: "phone",
      set: "p1"
    },
    {
      at: 30030,
      fields: {
        name: "M3 hex nut, nylon insert, stainless steel A2"
      },
      on: "laptop",
      set: "p2"
    },
    {
      do: "plug"
    },
    {
      do: "cut"
    },
    {
      at: 31e3,
      fields: {
        qty: 3
      },
      on: "phone",
      set: "p13"
    },
    {
      at: 31010,
      delete: "p14",
      on: "laptop"
    },
    {
      at: 31020,
      fields: {
        name: "Cable chain, 1.5 m"
      },
      on: "phone",
      set: "p14"
    },
    {
      do: "plug"
    },
    {
      at: 32e3,
      fields: {
        qty: 2
      },
      on: "phone",
      set: "p14"
    },
    {
      at: 32010,
      fields: {
        bin: "E2"
      },
      on: "laptop",
      set: "p14"
    }
  ],
  story: "Apart, each side adds a part of its own, and each tries an edit the Part record refuses (a negative quantity, a name over 40 characters); the refused edits never enter the op log. After a merge the cable is pulled again: the phone edits the laptop's new part, the laptop deletes the phone's new part while the phone renames it. After the second merge an edit of the deleted part is refused on both sides.",
  title: "Two partitions, new parts on each side, typed edits refused before they reach the log"
};

// ../proof/runs.json
var runs_default = {
  recorded: "2026-11-15",
  combos: {
    "rs+rs": [
      {
        converge_ms: [
          49
        ],
        hash: "2891c5de7869e5f598e0d782899e872088e715056a86efd101c04d14696ecf83",
        id: "partition-1",
        pass: true
      },
      {
        converge_ms: [
          111
        ],
        hash: "68153f90ba85ed2ea7001862c0683375d770963261ab7d98cf226ac1a2f41ac1",
        id: "partition-2",
        pass: true
      },
      {
        converge_ms: [
          38
        ],
        hash: "5b92fef13c51bd6bde73e73c61d04a8a7fc7053dceb2f014d6600d574275b24f",
        id: "partition-3",
        pass: true
      },
      {
        converge_ms: [
          51
        ],
        hash: "bff13b80f1699d89e8d2cba97ce4fa6f0d0cf57598123b76df0edb66b8a0ea29",
        id: "partition-4",
        pass: true
      },
      {
        converge_ms: [
          28,
          19
        ],
        hash: "71950bdf8db301d993a3f1bf55b0d752131a8453dc388303143521ca4a6bddab",
        id: "partition-5",
        pass: true
      }
    ],
    "rs+ts": [
      {
        converge_ms: [
          267
        ],
        hash: "2891c5de7869e5f598e0d782899e872088e715056a86efd101c04d14696ecf83",
        id: "partition-1",
        pass: true
      },
      {
        converge_ms: [
          670
        ],
        hash: "68153f90ba85ed2ea7001862c0683375d770963261ab7d98cf226ac1a2f41ac1",
        id: "partition-2",
        pass: true
      },
      {
        converge_ms: [
          142
        ],
        hash: "5b92fef13c51bd6bde73e73c61d04a8a7fc7053dceb2f014d6600d574275b24f",
        id: "partition-3",
        pass: true
      },
      {
        converge_ms: [
          261
        ],
        hash: "bff13b80f1699d89e8d2cba97ce4fa6f0d0cf57598123b76df0edb66b8a0ea29",
        id: "partition-4",
        pass: true
      },
      {
        converge_ms: [
          32,
          410
        ],
        hash: "71950bdf8db301d993a3f1bf55b0d752131a8453dc388303143521ca4a6bddab",
        id: "partition-5",
        pass: true
      }
    ],
    "ts+ts": [
      {
        converge_ms: [
          71
        ],
        hash: "2891c5de7869e5f598e0d782899e872088e715056a86efd101c04d14696ecf83",
        id: "partition-1",
        pass: true
      },
      {
        converge_ms: [
          41
        ],
        hash: "68153f90ba85ed2ea7001862c0683375d770963261ab7d98cf226ac1a2f41ac1",
        id: "partition-2",
        pass: true
      },
      {
        converge_ms: [
          391
        ],
        hash: "5b92fef13c51bd6bde73e73c61d04a8a7fc7053dceb2f014d6600d574275b24f",
        id: "partition-3",
        pass: true
      },
      {
        converge_ms: [
          76
        ],
        hash: "bff13b80f1699d89e8d2cba97ce4fa6f0d0cf57598123b76df0edb66b8a0ea29",
        id: "partition-4",
        pass: true
      },
      {
        converge_ms: [
          294,
          60
        ],
        hash: "71950bdf8db301d993a3f1bf55b0d752131a8453dc388303143521ca4a6bddab",
        id: "partition-5",
        pass: true
      }
    ]
  }
};

// src/page.ts
var $ = (id) => document.getElementById(id);
var esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
var L;
var P;
var plugged = true;
var dropped = 0;
var cutAt = [{}, {}];
var plugT = 0;
var flash = /* @__PURE__ */ new Set();
function reset() {
  L = new Replica("laptop");
  P = new Replica("phone");
  plugged = true;
  dropped = 0;
  for (const row of partition_1_default.steps[0].seed) {
    const { id, ...f } = row;
    L.local({ set: id, fields: f });
  }
  P.receive(L.missing(P.vv()));
  $("res").innerHTML = '<li class="none">Nothing to resolve yet. Pull the cable, edit the same part on both sides, plug it in.</li>';
  $("conv").textContent = "-";
  $("convsub").textContent = "plug the cable back in to see it";
  render();
}
function deliver(from, to) {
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
  $("drop").textContent = String(dropped);
}, 100);
function same() {
  return stateHash(L.state()) === stateHash(P.state());
}
function afterSync() {
  if (plugT && same() && JSON.stringify(L.vv()) === JSON.stringify(P.vv())) {
    const ms = Math.round(performance.now() - plugT);
    plugT = 0;
    $("conv").innerHTML = `${ms}<small> ms</small>`;
    $("convsub").textContent = "from plug-in to equal hashes";
  }
  renderStats();
}
function setCable(on) {
  if (on === plugged) return;
  if (!on) {
    cutAt = [L.vv(), P.vv()];
    plugged = false;
  } else {
    const since = (r, vv) => r.log.filter((o) => o.by === r.name && o.seq > (vv[r.name] ?? 0));
    showResolutions(resolve(since(L, cutAt[0]), since(P, cutAt[1])));
    plugged = true;
    plugT = performance.now();
  }
  render();
}
function val(v) {
  return typeof v === "string" ? `"${esc(v)}"` : esc(JSON.stringify(v));
}
function showResolutions(res) {
  if (!res.length) {
    $("res").innerHTML = '<li class="none">No conflicts: the two sides did not touch the same part while apart.</li>';
    return;
  }
  $("res").innerHTML = res.map((r) => {
    const lost = r.lost.map((l) => `<s>${esc(l.by)} ${l.fields ? Object.entries(l.fields).map(([k, v]) => `${esc(k)}=${val(v)}`).join(" ") : val(l.value)}</s>`).join(", ");
    const win = r.winner.value === "deleted" ? `<b>${esc(r.winner.by)}: deleted</b>` : `<b>${esc(r.winner.by)}: ${val(r.winner.value)}</b>`;
    return `<li><span>${esc(r.key)}</span><span>${esc(r.field ?? "row")}</span><span>${win}${lost ? " over " + lost : ""}</span><span class="rule">${esc(r.rule)} \xB7 hlc ${esc(r.winner.hlc)}</span></li>`;
  }).join("");
}
function renderDev(r) {
  const st = r.state();
  const keys = [...st.live.keys()].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const rows = keys.map((k) => {
    const o = rowOf(st, k);
    const f = flash.has(`${r.name}:${k}`) ? ' class="flash"' : "";
    const inp = (n, cls) => `<td class="${cls}"><input data-r="${r.name}" data-k="${k}" data-f="${n}" value="${esc(String(o[n]))}" aria-label="${k} ${n}"${n === "qty" ? ' inputmode="numeric"' : ""}></td>`;
    return `<tr${f}><td class="k">${k}</td>${inp("name", "n")}${inp("qty", "q")}${inp("bin", "bn")}<td class="x"><button data-del="${k}" data-r="${r.name}" aria-label="Delete ${k}">\xD7</button></td></tr>`;
  }).join("");
  const h = stateHash(st);
  const el = $(r.name);
  const focused = document.activeElement;
  const keep = focused && el.contains(focused) && focused.dataset.f ? { k: focused.dataset.k, f: focused.dataset.f, v: focused.value, s: focused.selectionStart } : null;
  el.innerHTML = `<header><div class="label"><i class="${plugged ? "g" : "r"}"></i>${r.name === "laptop" ? "Laptop" : "Phone"}</div>
    <span class="hash${same() ? " eq" : ""}" title="${h}">${h.slice(0, 12)} \xB7 ${r.log.length} ops</span></header>
    <table><thead><tr><th>Id</th><th>Name</th><th>Qty</th><th>Bin</th><th></th></tr></thead><tbody>${rows}</tbody></table>
    <form class="add" data-r="${r.name}"><input name="name" placeholder="new part name" aria-label="New part name" maxlength="60"><button class="b" type="submit">Add</button></form>
    <div class="err" id="err-${r.name}"></div>`;
  if (keep) {
    const i = el.querySelector(`input[data-k="${keep.k}"][data-f="${keep.f}"]`);
    if (i) {
      i.value = keep.v;
      i.focus();
      if (keep.s !== null) i.setSelectionRange(keep.s, keep.s);
    }
  }
}
function renderStats() {
  const eq = same();
  $("eq").textContent = eq ? "equal" : "different";
  $("eqdot").className = eq ? "g" : "r";
  $("eqsub").textContent = `laptop ${stateHash(L.state()).slice(0, 12)} \xB7 phone ${stateHash(P.state()).slice(0, 12)}`;
  document.querySelectorAll(".hash").forEach((h) => h.classList.toggle("eq", eq));
}
function render() {
  renderDev(L);
  renderDev(P);
  $("wire").className = plugged ? "wire" : "wire cut";
  $("cst").className = plugged ? "st live" : "st cut";
  $("cst").textContent = plugged ? "Connected" : "Cable pulled";
  $("cinfo").textContent = plugged ? "syncing every 100 ms" : "edits stay on each side";
  $("cablebtn").textContent = plugged ? "Pull the cable" : "Plug it back in";
  renderStats();
}
function err(r, m) {
  $(`err-${r}`).textContent = m;
}
function edit(rn, e) {
  const r = rn === "laptop" ? L : P;
  try {
    r.local(e);
    render();
  } catch (x) {
    render();
    err(rn, x.message);
  }
}
document.addEventListener("change", (ev) => {
  const i = ev.target;
  if (!i.dataset.f || !i.dataset.r) return;
  const f = i.dataset.f;
  const v = f === "qty" ? i.value.trim() === "" || isNaN(Number(i.value)) ? i.value : Number(i.value) : i.value;
  edit(i.dataset.r, { set: i.dataset.k, fields: { [f]: v } });
});
document.addEventListener("keydown", (ev) => {
  const i = ev.target;
  if (ev.key === "Enter" && i.dataset?.f) i.blur();
});
document.addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-del]");
  if (b) edit(b.dataset.r, { delete: b.dataset.del });
});
document.addEventListener("submit", (ev) => {
  const f = ev.target;
  if (!f.dataset.r) return;
  ev.preventDefault();
  const name = f.elements.namedItem("name").value.trim();
  if (!name) return;
  const r = f.dataset.r === "laptop" ? L : P;
  const used = /* @__PURE__ */ new Set([...L.state().live.keys(), ...L.state().gone, ...P.state().live.keys(), ...P.state().gone]);
  let n = 13;
  while (used.has(`p${n}`) || used.has(`p${n + 1}`)) n += 2;
  const id = `p${r.name === "laptop" ? n : n + 1}`;
  edit(r.name, { set: id, fields: { name, qty: 1, bin: "NEW" } });
});
$("cablebtn").addEventListener("click", () => setCable(!plugged));
$("reset").addEventListener("click", () => reset());
$("story").addEventListener("click", async () => {
  const btn = $("story");
  btn.disabled = true;
  reset();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const steps = [
    [600, () => setCable(false)],
    [900, () => edit("laptop", { set: "p12", fields: { qty: 40 } })],
    [900, () => edit("phone", { set: "p12", fields: { name: "M6 bolt, zinc plated" } })],
    [900, () => edit("laptop", { delete: "p7" })],
    [900, () => edit("phone", { set: "p7", fields: { qty: 9 } })],
    [1200, () => setCable(true)]
  ];
  for (const [ms, f] of steps) {
    await wait(ms);
    f();
  }
  btn.disabled = false;
});
var R = runs_default;
var scs = [partition_1_default, partition_2_default, partition_3_default, partition_4_default, partition_5_default];
var cell = (combo, id, golden) => {
  const r = R.combos[combo]?.find((x) => x.id === id);
  if (!r) return "<td>-</td>";
  const ok = r.pass && r.hash === golden;
  return `<td class="${ok ? "ok" : ""}">${ok ? "equal" : "FAIL"} \xB7 ${r.converge_ms.join(", ")} ms</td>`;
};
document.querySelector("#proof tbody").innerHTML = scs.map((s) => `<tr><td>${s.id}<br><span class="hash">${esc(s.conformance.replace("db-conformance ", ""))}</span></td><td class="t">${esc(s.title)}</td><td><span class="hash" title="${s.expect.hash}">${s.expect.hash.slice(0, 16)}</span></td>${cell("rs+rs", s.id, s.expect.hash)}${cell("rs+ts", s.id, s.expect.hash)}${cell("ts+ts", s.id, s.expect.hash)}</tr>`).join("");
var tog = $("theme");
var setT = (t) => {
  if (t === "light") document.documentElement.dataset.theme = "light";
  else delete document.documentElement.dataset.theme;
  tog.textContent = t === "light" ? "Dark" : "Light";
};
setT(document.documentElement.dataset.theme === "light" ? "light" : "dark");
tog.addEventListener("click", () => {
  const t = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  setT(t);
  try {
    localStorage.setItem("ce-theme", t);
  } catch {
  }
});
reset();
if (location.hash === "#story") $("story").click();
