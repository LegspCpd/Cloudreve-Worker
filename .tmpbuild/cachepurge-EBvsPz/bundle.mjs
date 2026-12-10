var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// node_modules/@neondatabase/serverless/index.mjs
function ka(r) {
  return 0;
}
function Xe(r) {
  let e = 1779033703, t = 3144134277, n = 1013904242, i = 2773480762, s = 1359893119, o = 2600822924, u = 528734635, c2 = 1541459225, l = 0, f2 = 0, m = [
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
  ], g = a((I, C2) => I >>> C2 | I << 32 - C2, "rrot"), w = new Uint32Array(64), S3 = new Uint8Array(64), k = a(() => {
    for (let R2 = 0, $ = 0; R2 < 16; R2++, $ += 4) w[R2] = S3[$] << 24 | S3[$ + 1] << 16 | S3[$ + 2] << 8 | S3[$ + 3];
    for (let R2 = 16; R2 < 64; R2++) {
      let $ = g(w[R2 - 15], 7) ^ g(w[R2 - 15], 18) ^ w[R2 - 15] >>> 3, Ee = g(
        w[R2 - 2],
        17
      ) ^ g(w[R2 - 2], 19) ^ w[R2 - 2] >>> 10;
      w[R2] = w[R2 - 16] + $ + w[R2 - 7] + Ee | 0;
    }
    let I = e, C2 = t, re = n, ne = i, j = s, oe = o, ae = u, me = c2;
    for (let R2 = 0; R2 < 64; R2++) {
      let $ = g(j, 6) ^ g(j, 11) ^ g(j, 25), Ee = j & oe ^ ~j & ae, ue = me + $ + Ee + m[R2] + w[R2] | 0, Te = g(I, 2) ^ g(
        I,
        13
      ) ^ g(I, 22), ce = I & C2 ^ I & re ^ C2 & re, G = Te + ce | 0;
      me = ae, ae = oe, oe = j, j = ne + ue | 0, ne = re, re = C2, C2 = I, I = ue + G | 0;
    }
    e = e + I | 0, t = t + C2 | 0, n = n + re | 0, i = i + ne | 0, s = s + j | 0, o = o + oe | 0, u = u + ae | 0, c2 = c2 + me | 0, f2 = 0;
  }, "process"), Q2 = a(
    (I) => {
      typeof I == "string" && (I = new TextEncoder().encode(I));
      for (let C2 = 0; C2 < I.length; C2++) S3[f2++] = I[C2], f2 === 64 && k();
      l += I.length;
    },
    "add"
  ), he = a(() => {
    if (S3[f2++] = 128, f2 == 64 && k(), f2 + 8 > 64) {
      for (; f2 < 64; ) S3[f2++] = 0;
      k();
    }
    for (; f2 < 58; ) S3[f2++] = 0;
    let I = l * 8;
    S3[f2++] = I / 1099511627776 & 255, S3[f2++] = I / 4294967296 & 255, S3[f2++] = I >>> 24, S3[f2++] = I >>> 16 & 255, S3[f2++] = I >>> 8 & 255, S3[f2++] = I & 255, k();
    let C2 = new Uint8Array(32);
    return C2[0] = e >>> 24, C2[1] = e >>> 16 & 255, C2[2] = e >>> 8 & 255, C2[3] = e & 255, C2[4] = t >>> 24, C2[5] = t >>> 16 & 255, C2[6] = t >>> 8 & 255, C2[7] = t & 255, C2[8] = n >>> 24, C2[9] = n >>> 16 & 255, C2[10] = n >>> 8 & 255, C2[11] = n & 255, C2[12] = i >>> 24, C2[13] = i >>> 16 & 255, C2[14] = i >>> 8 & 255, C2[15] = i & 255, C2[16] = s >>> 24, C2[17] = s >>> 16 & 255, C2[18] = s >>> 8 & 255, C2[19] = s & 255, C2[20] = o >>> 24, C2[21] = o >>> 16 & 255, C2[22] = o >>> 8 & 255, C2[23] = o & 255, C2[24] = u >>> 24, C2[25] = u >>> 16 & 255, C2[26] = u >>> 8 & 255, C2[27] = u & 255, C2[28] = c2 >>> 24, C2[29] = c2 >>> 16 & 255, C2[30] = c2 >>> 8 & 255, C2[31] = c2 & 255, C2;
  }, "digest");
  return r === void 0 ? { add: Q2, digest: he } : (Q2(r), he());
}
function Pu(r) {
  return crypto.getRandomValues(d.alloc(r));
}
function Ru(r) {
  if (r === "sha256") return { update: a(function(e) {
    return { digest: a(
      function() {
        return d.from(Xe(e));
      },
      "digest"
    ) };
  }, "update") };
  if (r === "md5") return { update: a(function(e) {
    return {
      digest: a(function() {
        return typeof e == "string" ? et.hashStr(e) : et.hashByteArray(e);
      }, "digest")
    };
  }, "update") };
  throw new Error(`Hash type '${r}' not supported`);
}
function Lu(r, e) {
  if (r !== "sha256") throw new Error(`Only sha256 is supported (requested: '${r}')`);
  return { update: a(function(t) {
    return { digest: a(
      function() {
        typeof e == "string" && (e = new TextEncoder().encode(e)), typeof t == "string" && (t = new TextEncoder().encode(
          t
        ));
        let n = e.length;
        if (n > 64) e = Xe(e);
        else if (n < 64) {
          let c2 = new Uint8Array(64);
          c2.set(e), e = c2;
        }
        let i = new Uint8Array(
          64
        ), s = new Uint8Array(64);
        for (let c2 = 0; c2 < 64; c2++) i[c2] = 54 ^ e[c2], s[c2] = 92 ^ e[c2];
        let o = new Uint8Array(t.length + 64);
        o.set(i, 0), o.set(t, 64);
        let u = new Uint8Array(96);
        return u.set(s, 0), u.set(Xe(o), 64), d.from(Xe(u));
      },
      "digest"
    ) };
  }, "update") };
}
function Xu(...r) {
  return r.join("/");
}
function ec(r, e) {
  e(new Error("No filesystem"));
}
function xc(r, e = false) {
  let { protocol: t } = new URL(r), n = "http:" + r.substring(
    t.length
  ), { username: i, password: s, host: o, hostname: u, port: c2, pathname: l, search: f2, searchParams: m, hash: g } = new URL(
    n
  );
  s = decodeURIComponent(s), i = decodeURIComponent(i), l = decodeURIComponent(l);
  let w = i + ":" + s, S3 = e ? Object.fromEntries(m.entries()) : f2;
  return {
    href: r,
    protocol: t,
    auth: w,
    username: i,
    password: s,
    host: o,
    hostname: u,
    port: c2,
    pathname: l,
    search: f2,
    query: S3,
    hash: g
  };
}
function dl({ socket: r, servername: e }) {
  return r.startTls(e), r;
}
function Aa(r, { alphabet: e, scratchArr: t } = {}) {
  if (!He) if (He = new Uint16Array(256), yt = new Uint16Array(256), ui) for (let S3 = 0; S3 < 256; S3++) He[S3] = pt[S3 & 15] << 8 | pt[S3 >>> 4], yt[S3] = dt[S3 & 15] << 8 | dt[S3 >>> 4];
  else for (let S3 = 0; S3 < 256; S3++) He[S3] = pt[S3 & 15] | pt[S3 >>> 4] << 8, yt[S3] = dt[S3 & 15] | dt[S3 >>> 4] << 8;
  r.byteOffset % 4 !== 0 && (r = new Uint8Array(r));
  let n = r.length, i = n >>> 1, s = n >>> 2, o = t || new Uint16Array(n), u = new Uint32Array(
    r.buffer,
    r.byteOffset,
    s
  ), c2 = new Uint32Array(o.buffer, o.byteOffset, i), l = e === "upper" ? yt : He, f2 = 0, m = 0, g;
  if (ui)
    for (; f2 < s; ) g = u[f2++], c2[m++] = l[g >>> 8 & 255] << 16 | l[g & 255], c2[m++] = l[g >>> 24] << 16 | l[g >>> 16 & 255];
  else for (; f2 < s; )
    g = u[f2++], c2[m++] = l[g >>> 24] << 16 | l[g >>> 16 & 255], c2[m++] = l[g >>> 8 & 255] << 16 | l[g & 255];
  for (f2 <<= 2; f2 < n; ) o[f2] = l[r[f2++]];
  return Sa.decode(o.subarray(0, n));
}
function Ca(r, e = {}) {
  let t = "", n = r.length, i = va >>> 1, s = Math.ceil(n / i), o = new Uint16Array(s > 1 ? i : n), u = xa(ba({}, e), { scratchArr: o });
  for (let c2 = 0; c2 < s; c2++) {
    let l = c2 * i, f2 = l + i;
    t += Aa(r.subarray(l, f2), u);
  }
  return t;
}
function li(r, e = {}) {
  return e.alphabet !== "upper" && typeof r.toHex == "function" ? r.toHex() : Ca(r, e);
}
function gt() {
  typeof window < "u" && typeof document < "u" && typeof console < "u" && typeof console.warn == "function" && console.warn(`          
        ************************************************************
        *                                                          *
        *  WARNING: Running SQL directly from the browser can have *
        *  security implications. Even if your database is         *
        *  protected by Row-Level Security (RLS), use it at your   *
        *  own risk. This approach is great for fast prototyping,  *
        *  but ensure proper safeguards are in place to prevent    *
        *  misuse or execution of expensive SQL queries by your    *
        *  end users.                                              *
        *                                                          *
        *  If you've assessed the risks, suppress this message     *
        *  using the disableWarningInBrowsers configuration        *
        *  parameter.                                              *
        *                                                          *
        ************************************************************`);
}
function hi(r, e) {
  let t, n;
  try {
    t = new URL(r).protocol, n = new URL("http:" + r.slice(t.length));
  } catch {
    throw new N(
      `Database connection string provided to neon() is not a valid URL (connection string: ${r})`
    );
  }
  let {
    username: i,
    hostname: s,
    pathname: o
  } = n;
  if (t !== "postgres:" && t !== "postgresql:" || e && (!i || !s || s === "-" || !o || o === "/")) throw new N(
    "Wrong URL scheme or missing user, host or database in connection parameters"
  );
  return n;
}
function _a(r) {
  return "postgresql:" + r.href.slice(r.protocol.length);
}
function pi(...r) {
  let e = {};
  for (let t of r) e = t.connectionString !== void 0 ? t : { ...e, ...t };
  return e;
}
async function di(r = "postgresql://-", e = {}, t = {}) {
  if (e.connectionString !== void 0 && (r = e.connectionString), typeof r == "function" && (r = await r()), typeof r != "string") throw new N("Connection string must be a string or a function resolving to one");
  if (e.user !== void 0 && e.username !== void 0) throw new N("Please specify one only of user and username");
  if (e.host !== void 0 && e.hostname !== void 0) throw new N("Please specify one only of host and hostname");
  let n = hi(r, false);
  await Promise.all(Ta.map(async (u) => {
    if (u === "connectionString") return;
    let c2 = e[u];
    if (typeof c2 == "function" && (c2 = await c2()), c2 === void 0) return;
    if (typeof c2 != "string" && !(u === "port" && typeof c2 == "number")) {
      let f2 = u === "port" ? " or a number" : "";
      throw new N(`Connection parameter "${u}" must be a string${f2} or a function resolving to one`);
    }
    let l = Ia[u] ?? u;
    n[l] = c2;
  }));
  let { searchParams: i } = n;
  for (let u in t) i.has(u) || i.append(u, t[u]);
  let s = _a(n), o = hi(s, true);
  return { resolvedConnectionString: s, resolvedURL: o };
}
function Wu(r) {
  return r instanceof d ? "\\x" + li(r) : r;
}
function ls(r) {
  return typeof r != "string" ? r : String.prototype.toWellFormed ? r.toWellFormed() : r.replace(
    /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDBFF]|[\uDC00-\uDFFF]/g,
    (e) => e.length === 2 ? e : "\uFFFD"
  );
}
function fs(r) {
  let { query: e, params: t } = r instanceof je ? r.toParameterizedQuery() : r;
  return { query: ls(e), params: t.map((n) => Wu(ls((0, ds.prepareValue)(n)))) };
}
function ys(r, e = {}) {
  typeof r != "string" && (e = r ?? {}, r = void 0);
  let {
    arrayMode: t,
    fullResults: n,
    fetchOptions: i,
    isolationLevel: s,
    readOnly: o,
    deferrable: u,
    authToken: c2,
    disableWarningInBrowsers: l
  } = e;
  function f2(g, ...w) {
    if (!(Array.isArray(g) && Array.isArray(g.raw) && Array.isArray(w))) throw new Error('This function can now be called only as a tagged-template function: sql`SELECT ${value}`, not sql("SELECT $1", [value], options). For a conventional function call with value placeholders ($1, $2, etc.), use sql.query("SELECT $1", [value], options).');
    return new xe(m, new je(g, w));
  }
  a(f2, "templateFn"), f2.query = (g, w, S3) => new xe(
    m,
    { query: g, params: w ?? [] },
    S3
  ), f2.unsafe = (g) => new $e(g), f2.transaction = async (g, w) => {
    if (typeof g == "function" && (g = g(f2)), !Array.isArray(g)) throw new Error(cs);
    g.forEach((Q2) => {
      if (!(Q2 instanceof xe)) throw new Error(cs);
    });
    let S3 = g.map((Q2) => Q2.queryData), k = g.map((Q2) => Q2.opts ?? {});
    return m(S3, k, w);
  };
  async function m(g, w, S3) {
    let {
      fetchEndpoint: k,
      fetchFunction: Q2
    } = de, he = Array.isArray(g) ? { queries: g.map((G) => fs(G)) } : fs(g), I = i ?? {}, C2 = t ?? false, re = n ?? false, ne = s, j = o, oe = u;
    S3 !== void 0 && (S3.fetchOptions !== void 0 && (I = { ...I, ...S3.fetchOptions }), S3.arrayMode !== void 0 && (C2 = S3.arrayMode), S3.fullResults !== void 0 && (re = S3.fullResults), S3.isolationLevel !== void 0 && (ne = S3.isolationLevel), S3.readOnly !== void 0 && (j = S3.readOnly), S3.deferrable !== void 0 && (oe = S3.deferrable)), w !== void 0 && !Array.isArray(
      w
    ) && w.fetchOptions !== void 0 && (I = { ...I, ...w.fetchOptions });
    let ae = c2;
    !Array.isArray(w) && w?.authToken !== void 0 && (ae = w.authToken);
    let me = pi(e, S3 ?? {}, Array.isArray(w) || !w ? {} : w), { resolvedConnectionString: R2, resolvedURL: $ } = await di(
      r,
      me,
      { application_name: vt }
    ), Ee = typeof k == "function" ? k($.hostname, $.port, { jwtAuth: ae !== void 0 }) : k, ue = {
      "Neon-Connection-String": R2,
      "Neon-Raw-Text-Output": "true",
      "Neon-Array-Mode": "true"
    }, Te = await Hu(ae);
    Te && (ue.Authorization = `Bearer ${Te}`), Array.isArray(g) && (ne !== void 0 && (ue["Neon-Batch-Isolation-Level"] = ne), j !== void 0 && (ue["Neon-Batch-Read-Only"] = String(j)), oe !== void 0 && (ue["Neon-Batch-Deferrable"] = String(
      oe
    ))), l || de.disableWarningInBrowsers || gt();
    let ce;
    try {
      ce = await (Q2 ?? fetch)(Ee, { method: "POST", body: JSON.stringify(he), headers: ue, ...I });
    } catch (G) {
      let q = new N(`Error connecting to database: ${G}`);
      throw q.sourceError = G, q;
    }
    if (ce.ok) {
      let G = await ce.json();
      if (Array.isArray(g)) {
        let q = G.results;
        if (!Array.isArray(q)) throw new N(
          "Neon internal error: unexpected result format"
        );
        return q.map((ge, J) => {
          let ie = w[J] ?? {}, Qt = ie.arrayMode ?? C2, Po = ie.fullResults ?? re;
          return hs(ge, { arrayMode: Qt, fullResults: Po, types: ie.types });
        });
      } else {
        let q = w ?? {}, ge = q.arrayMode ?? C2, J = q.fullResults ?? re;
        return hs(G, { arrayMode: ge, fullResults: J, types: q.types });
      }
    } else {
      let { status: G } = ce;
      if (G === 400) {
        let q = await ce.json(), ge = new N(q.message);
        for (let J of fi) ge[J] = q[J] ?? void 0;
        throw ge;
      } else {
        let q = await ce.text();
        throw new N(`Server error (HTTP status ${G}): ${q}`);
      }
    }
  }
  return a(
    m,
    "execute"
  ), f2;
}
function hs(r, { arrayMode: e, fullResults: t, types: n }) {
  let i = new ps.default(
    n
  ), s = r.fields.map((c2) => c2.name), o = r.fields.map((c2) => i.getTypeParser(c2.dataTypeID)), u = e === true ? r.rows.map((c2) => c2.map((l, f2) => l === null ? null : o[f2](l))) : r.rows.map((c2) => Object.fromEntries(c2.map((l, f2) => [s[f2], l === null ? null : o[f2](l)])));
  return t ? (r.viaNeonFetch = true, r.rowAsArray = e, r.rows = u, r._parsers = o, r._types = i, r) : u;
}
async function Hu(r) {
  if (typeof r == "string") return r;
  if (typeof r == "function") try {
    return await Promise.resolve(r());
  } catch (e) {
    let t = new N("Error getting auth token.");
    throw e instanceof Error && (t = new N(`Error getting auth token: ${e.message}`)), t;
  }
}
function jl(r) {
  return Object.entries(r).reduce((t, [n, i]) => (i != null && (t[n] = i), t), /* @__PURE__ */ Object.create(null));
}
function $l(r) {
  return Object.entries(r).reduce((t, [n, i]) => {
    if (n === "ssl") {
      let s = i;
      typeof s == "boolean" && (t[n] = s), typeof s == "object" && (t[n] = jl(s));
    } else if (i != null) if (n === "port") {
      if (i !== "") {
        let s = parseInt(i, 10);
        if (isNaN(s)) throw new Error(`Invalid ${n}: ${i}`);
        t[n] = s;
      }
    } else t[n] = i;
    return t;
  }, /* @__PURE__ */ Object.create(null));
}
function Gl(r) {
  return $l((0, Io.parse)(r));
}
var Ro, Ie, Lo, Bo, Fo, Mo, ko, a, K, T, se, Dn, we, O, E, Nn, Wn, si, b, x, v, d, y, h, ve, Ti, _i, Ci, A, de, Ge, tr, rr, Bi, Mi, Ui, qi, Ki, zi, es, rs, Je, _t, ss, M, et, os, lr, fr, tt, rt, nt, ju, it, xs, yr, mr, gr, wr, br, tc, xr, vs, Sr, vr, Ss, _s, Ps, Ls, Bs, bc, Fs, Ms, ks, Ir, Lt, Ws, Gs, ln, Ks, zs, Ys, eo, vn, to, ro, An, uo, ho, po, Pl, yo, mo, bo, Eo, Fn, ot, da, ya, ma, oi, ga, wa, ai, ba, xa, va, ui, Sa, Yt, pt, dt, Ea, ci, He, yt, Zt, xe, mt, je, Jt, $e, wt, N, fi, Ta, Ia, vt, ps, ds, cs, _o, Co, kn, ut, To, Hl, Un, ct, Io, export_DatabaseError, export_defaults, export_escapeIdentifier, export_escapeLiteral, export_types;
var init_serverless = __esm({
  "node_modules/@neondatabase/serverless/index.mjs"() {
    Ro = Object.create;
    Ie = Object.defineProperty;
    Lo = Object.getOwnPropertyDescriptor;
    Bo = Object.getOwnPropertyNames;
    Fo = Object.getPrototypeOf;
    Mo = Object.prototype.hasOwnProperty;
    ko = (r, e, t) => e in r ? Ie(r, e, { enumerable: true, configurable: true, writable: true, value: t }) : r[e] = t;
    a = (r, e) => Ie(r, "name", { value: e, configurable: true });
    K = (r, e, t) => () => {
      if (t) throw t[0];
      try {
        return r && (e = r(r = 0)), e;
      } catch (n) {
        throw t = [n], n;
      }
    };
    T = (r, e) => () => {
      try {
        return e || r((e = { exports: {} }).exports, e), e.exports;
      } catch (t) {
        throw e = 0, t;
      }
    };
    se = (r, e) => {
      for (var t in e) Ie(r, t, { get: e[t], enumerable: true });
    };
    Dn = (r, e, t, n) => {
      if (e && typeof e == "object" || typeof e == "function") for (let i of Bo(e)) !Mo.call(r, i) && i !== t && Ie(r, i, { get: () => e[i], enumerable: !(n = Lo(e, i)) || n.enumerable });
      return r;
    };
    we = (r, e, t) => (t = r != null ? Ro(Fo(r)) : {}, Dn(e || !r || !r.__esModule ? Ie(t, "default", { value: r, enumerable: true }) : t, r));
    O = (r) => Dn(Ie({}, "__esModule", { value: true }), r);
    E = (r, e, t) => ko(r, typeof e != "symbol" ? e + "" : e, t);
    Nn = T((lt) => {
      "use strict";
      h();
      lt.byteLength = Uo;
      lt.toByteArray = Qo;
      lt.fromByteArray = Wo;
      var le = [], X2 = [], Oo = typeof Uint8Array < "u" ? Uint8Array : Array, qt = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
      for (Ae = 0, Qn = qt.length; Ae < Qn; ++Ae) le[Ae] = qt[Ae], X2[qt.charCodeAt(Ae)] = Ae;
      var Ae, Qn;
      X2[45] = 62;
      X2[95] = 63;
      function qn(r) {
        var e = r.length;
        if (e % 4 > 0) throw new Error("Invalid string. Length must be a multiple of 4");
        var t = r.indexOf("=");
        t === -1 && (t = e);
        var n = t === e ? 0 : 4 - t % 4;
        return [t, n];
      }
      a(qn, "getLens");
      function Uo(r) {
        var e = qn(r), t = e[0], n = e[1];
        return (t + n) * 3 / 4 - n;
      }
      a(Uo, "byteLength");
      function Do(r, e, t) {
        return (e + t) * 3 / 4 - t;
      }
      a(Do, "_byteLength");
      function Qo(r) {
        var e, t = qn(r), n = t[0], i = t[1], s = new Oo(Do(r, n, i)), o = 0, u = i > 0 ? n - 4 : n, c2;
        for (c2 = 0; c2 < u; c2 += 4) e = X2[r.charCodeAt(c2)] << 18 | X2[r.charCodeAt(c2 + 1)] << 12 | X2[r.charCodeAt(c2 + 2)] << 6 | X2[r.charCodeAt(
          c2 + 3
        )], s[o++] = e >> 16 & 255, s[o++] = e >> 8 & 255, s[o++] = e & 255;
        return i === 2 && (e = X2[r.charCodeAt(c2)] << 2 | X2[r.charCodeAt(
          c2 + 1
        )] >> 4, s[o++] = e & 255), i === 1 && (e = X2[r.charCodeAt(c2)] << 10 | X2[r.charCodeAt(c2 + 1)] << 4 | X2[r.charCodeAt(c2 + 2)] >> 2, s[o++] = e >> 8 & 255, s[o++] = e & 255), s;
      }
      a(Qo, "toByteArray");
      function qo(r) {
        return le[r >> 18 & 63] + le[r >> 12 & 63] + le[r >> 6 & 63] + le[r & 63];
      }
      a(qo, "tripletToBase64");
      function No(r, e, t) {
        for (var n, i = [], s = e; s < t; s += 3) n = (r[s] << 16 & 16711680) + (r[s + 1] << 8 & 65280) + (r[s + 2] & 255), i.push(qo(n));
        return i.join("");
      }
      a(No, "encodeChunk");
      function Wo(r) {
        for (var e, t = r.length, n = t % 3, i = [], s = 16383, o = 0, u = t - n; o < u; o += s) i.push(No(r, o, o + s > u ? u : o + s));
        return n === 1 ? (e = r[t - 1], i.push(le[e >> 2] + le[e << 4 & 63] + "==")) : n === 2 && (e = (r[t - 2] << 8) + r[t - 1], i.push(le[e >> 10] + le[e >> 4 & 63] + le[e << 2 & 63] + "=")), i.join("");
      }
      a(Wo, "fromByteArray");
    });
    Wn = T((Nt) => {
      h();
      Nt.read = function(r, e, t, n, i) {
        var s, o, u = i * 8 - n - 1, c2 = (1 << u) - 1, l = c2 >> 1, f2 = -7, m = t ? i - 1 : 0, g = t ? -1 : 1, w = r[e + m];
        for (m += g, s = w & (1 << -f2) - 1, w >>= -f2, f2 += u; f2 > 0; s = s * 256 + r[e + m], m += g, f2 -= 8) ;
        for (o = s & (1 << -f2) - 1, s >>= -f2, f2 += n; f2 > 0; o = o * 256 + r[e + m], m += g, f2 -= 8) ;
        if (s === 0) s = 1 - l;
        else {
          if (s === c2) return o ? NaN : (w ? -1 : 1) * (1 / 0);
          o = o + Math.pow(2, n), s = s - l;
        }
        return (w ? -1 : 1) * o * Math.pow(2, s - n);
      };
      Nt.write = function(r, e, t, n, i, s) {
        var o, u, c2, l = s * 8 - i - 1, f2 = (1 << l) - 1, m = f2 >> 1, g = i === 23 ? Math.pow(2, -24) - Math.pow(2, -77) : 0, w = n ? 0 : s - 1, S3 = n ? 1 : -1, k = e < 0 || e === 0 && 1 / e < 0 ? 1 : 0;
        for (e = Math.abs(e), isNaN(e) || e === 1 / 0 ? (u = isNaN(e) ? 1 : 0, o = f2) : (o = Math.floor(Math.log(e) / Math.LN2), e * (c2 = Math.pow(2, -o)) < 1 && (o--, c2 *= 2), o + m >= 1 ? e += g / c2 : e += g * Math.pow(2, 1 - m), e * c2 >= 2 && (o++, c2 /= 2), o + m >= f2 ? (u = 0, o = f2) : o + m >= 1 ? (u = (e * c2 - 1) * Math.pow(2, i), o = o + m) : (u = e * Math.pow(2, m - 1) * Math.pow(2, i), o = 0)); i >= 8; r[t + w] = u & 255, w += S3, u /= 256, i -= 8) ;
        for (o = o << i | u, l += i; l > 0; r[t + w] = o & 255, w += S3, o /= 256, l -= 8) ;
        r[t + w - S3] |= k * 128;
      };
    });
    si = T((Be) => {
      "use strict";
      h();
      var Wt = Nn(), Re = Wn(), Hn = typeof Symbol == "function" && typeof Symbol.for == "function" ? /* @__PURE__ */ Symbol.for("nodejs.util.inspect.custom") : null;
      Be.Buffer = p2;
      Be.SlowBuffer = Vo;
      Be.INSPECT_MAX_BYTES = 50;
      var ft = 2147483647;
      Be.kMaxLength = ft;
      p2.TYPED_ARRAY_SUPPORT = Ho();
      !p2.TYPED_ARRAY_SUPPORT && typeof console < "u" && typeof console.error == "function" && console.error("This browser lacks typed array (Uint8Array) support which is required by `buffer` v5.x. Use `buffer` v4.x if you require old browser support.");
      function Ho() {
        try {
          let r = new Uint8Array(1), e = { foo: a(function() {
            return 42;
          }, "foo") };
          return Object.setPrototypeOf(e, Uint8Array.prototype), Object.setPrototypeOf(r, e), r.foo() === 42;
        } catch {
          return false;
        }
      }
      a(Ho, "typedArraySupport");
      Object.defineProperty(p2.prototype, "parent", { enumerable: true, get: a(function() {
        if (p2.isBuffer(this)) return this.buffer;
      }, "get") });
      Object.defineProperty(p2.prototype, "offset", { enumerable: true, get: a(function() {
        if (p2.isBuffer(
          this
        )) return this.byteOffset;
      }, "get") });
      function pe(r) {
        if (r > ft) throw new RangeError('The value "' + r + '" is invalid for option "size"');
        let e = new Uint8Array(r);
        return Object.setPrototypeOf(e, p2.prototype), e;
      }
      a(pe, "createBuffer");
      function p2(r, e, t) {
        if (typeof r == "number") {
          if (typeof e == "string") throw new TypeError(
            'The "string" argument must be of type string. Received type number'
          );
          return Gt(r);
        }
        return Kn(r, e, t);
      }
      a(p2, "Buffer");
      p2.poolSize = 8192;
      function Kn(r, e, t) {
        if (typeof r == "string") return $o(r, e);
        if (ArrayBuffer.isView(r)) return Go(r);
        if (r == null) throw new TypeError("The first argument must be one of type string, Buffer, ArrayBuffer, Array, or Array-like Object. Received type " + typeof r);
        if (fe(r, ArrayBuffer) || r && fe(r.buffer, ArrayBuffer) || typeof SharedArrayBuffer < "u" && (fe(r, SharedArrayBuffer) || r && fe(
          r.buffer,
          SharedArrayBuffer
        ))) return jt(r, e, t);
        if (typeof r == "number") throw new TypeError('The "value" argument must not be of type number. Received type number');
        let n = r.valueOf && r.valueOf();
        if (n != null && n !== r) return p2.from(n, e, t);
        let i = Ko(r);
        if (i) return i;
        if (typeof Symbol < "u" && Symbol.toPrimitive != null && typeof r[Symbol.toPrimitive] == "function") return p2.from(r[Symbol.toPrimitive]("string"), e, t);
        throw new TypeError("The first argument must be one of type string, Buffer, ArrayBuffer, Array, or Array-like Object. Received type " + typeof r);
      }
      a(Kn, "from");
      p2.from = function(r, e, t) {
        return Kn(r, e, t);
      };
      Object.setPrototypeOf(
        p2.prototype,
        Uint8Array.prototype
      );
      Object.setPrototypeOf(p2, Uint8Array);
      function Vn(r) {
        if (typeof r != "number") throw new TypeError(
          '"size" argument must be of type number'
        );
        if (r < 0) throw new RangeError('The value "' + r + '" is invalid for option "size"');
      }
      a(Vn, "assertSize");
      function jo(r, e, t) {
        return Vn(r), r <= 0 ? pe(r) : e !== void 0 ? typeof t == "string" ? pe(r).fill(e, t) : pe(r).fill(e) : pe(r);
      }
      a(jo, "alloc");
      p2.alloc = function(r, e, t) {
        return jo(r, e, t);
      };
      function Gt(r) {
        return Vn(r), pe(r < 0 ? 0 : Kt(r) | 0);
      }
      a(Gt, "allocUnsafe");
      p2.allocUnsafe = function(r) {
        return Gt(
          r
        );
      };
      p2.allocUnsafeSlow = function(r) {
        return Gt(r);
      };
      function $o(r, e) {
        if ((typeof e != "string" || e === "") && (e = "utf8"), !p2.isEncoding(e)) throw new TypeError("Unknown encoding: " + e);
        let t = zn(r, e) | 0, n = pe(t), i = n.write(
          r,
          e
        );
        return i !== t && (n = n.slice(0, i)), n;
      }
      a($o, "fromString");
      function Ht(r) {
        let e = r.length < 0 ? 0 : Kt(r.length) | 0, t = pe(e);
        for (let n = 0; n < e; n += 1) t[n] = r[n] & 255;
        return t;
      }
      a(Ht, "fromArrayLike");
      function Go(r) {
        if (fe(r, Uint8Array)) {
          let e = new Uint8Array(r);
          return jt(e.buffer, e.byteOffset, e.byteLength);
        }
        return Ht(r);
      }
      a(Go, "fromArrayView");
      function jt(r, e, t) {
        if (e < 0 || r.byteLength < e) throw new RangeError('"offset" is outside of buffer bounds');
        if (r.byteLength < e + (t || 0)) throw new RangeError('"length" is outside of buffer bounds');
        let n;
        return e === void 0 && t === void 0 ? n = new Uint8Array(r) : t === void 0 ? n = new Uint8Array(r, e) : n = new Uint8Array(
          r,
          e,
          t
        ), Object.setPrototypeOf(n, p2.prototype), n;
      }
      a(jt, "fromArrayBuffer");
      function Ko(r) {
        if (p2.isBuffer(r)) {
          let e = Kt(r.length) | 0, t = pe(e);
          return t.length === 0 || r.copy(t, 0, 0, e), t;
        }
        if (r.length !== void 0) return typeof r.length != "number" || zt(r.length) ? pe(0) : Ht(r);
        if (r.type === "Buffer" && Array.isArray(r.data)) return Ht(r.data);
      }
      a(Ko, "fromObject");
      function Kt(r) {
        if (r >= ft) throw new RangeError("Attempt to allocate Buffer larger than maximum size: 0x" + ft.toString(16) + " bytes");
        return r | 0;
      }
      a(Kt, "checked");
      function Vo(r) {
        return +r != r && (r = 0), p2.alloc(+r);
      }
      a(Vo, "SlowBuffer");
      p2.isBuffer = a(function(e) {
        return e != null && e._isBuffer === true && e !== p2.prototype;
      }, "isBuffer");
      p2.compare = a(function(e, t) {
        if (fe(e, Uint8Array) && (e = p2.from(e, e.offset, e.byteLength)), fe(t, Uint8Array) && (t = p2.from(t, t.offset, t.byteLength)), !p2.isBuffer(e) || !p2.isBuffer(t)) throw new TypeError(
          'The "buf1", "buf2" arguments must be one of type Buffer or Uint8Array'
        );
        if (e === t) return 0;
        let n = e.length, i = t.length;
        for (let s = 0, o = Math.min(n, i); s < o; ++s) if (e[s] !== t[s]) {
          n = e[s], i = t[s];
          break;
        }
        return n < i ? -1 : i < n ? 1 : 0;
      }, "compare");
      p2.isEncoding = a(function(e) {
        switch (String(e).toLowerCase()) {
          case "hex":
          case "utf8":
          case "utf-8":
          case "ascii":
          case "latin1":
          case "binary":
          case "base64":
          case "ucs2":
          case "ucs-2":
          case "utf16le":
          case "utf-16le":
            return true;
          default:
            return false;
        }
      }, "isEncoding");
      p2.concat = a(function(e, t) {
        if (!Array.isArray(e)) throw new TypeError(
          '"list" argument must be an Array of Buffers'
        );
        if (e.length === 0) return p2.alloc(0);
        let n;
        if (t === void 0)
          for (t = 0, n = 0; n < e.length; ++n) t += e[n].length;
        let i = p2.allocUnsafe(t), s = 0;
        for (n = 0; n < e.length; ++n) {
          let o = e[n];
          if (fe(o, Uint8Array)) s + o.length > i.length ? (p2.isBuffer(o) || (o = p2.from(o)), o.copy(i, s)) : Uint8Array.prototype.set.call(i, o, s);
          else if (p2.isBuffer(o)) o.copy(i, s);
          else throw new TypeError('"list" argument must be an Array of Buffers');
          s += o.length;
        }
        return i;
      }, "concat");
      function zn(r, e) {
        if (p2.isBuffer(r)) return r.length;
        if (ArrayBuffer.isView(r) || fe(r, ArrayBuffer)) return r.byteLength;
        if (typeof r != "string") throw new TypeError(
          'The "string" argument must be one of type string, Buffer, or ArrayBuffer. Received type ' + typeof r
        );
        let t = r.length, n = arguments.length > 2 && arguments[2] === true;
        if (!n && t === 0) return 0;
        let i = false;
        for (; ; ) switch (e) {
          case "ascii":
          case "latin1":
          case "binary":
            return t;
          case "utf8":
          case "utf-8":
            return $t(r).length;
          case "ucs2":
          case "ucs-2":
          case "utf16le":
          case "utf-16le":
            return t * 2;
          case "hex":
            return t >>> 1;
          case "base64":
            return ii(r).length;
          default:
            if (i) return n ? -1 : $t(r).length;
            e = ("" + e).toLowerCase(), i = true;
        }
      }
      a(zn, "byteLength");
      p2.byteLength = zn;
      function zo(r, e, t) {
        let n = false;
        if ((e === void 0 || e < 0) && (e = 0), e > this.length || ((t === void 0 || t > this.length) && (t = this.length), t <= 0) || (t >>>= 0, e >>>= 0, t <= e)) return "";
        for (r || (r = "utf8"); ; ) switch (r) {
          case "hex":
            return sa(this, e, t);
          case "utf8":
          case "utf-8":
            return Zn(this, e, t);
          case "ascii":
            return na(this, e, t);
          case "latin1":
          case "binary":
            return ia(
              this,
              e,
              t
            );
          case "base64":
            return ta(this, e, t);
          case "ucs2":
          case "ucs-2":
          case "utf16le":
          case "utf-16le":
            return oa(
              this,
              e,
              t
            );
          default:
            if (n) throw new TypeError("Unknown encoding: " + r);
            r = (r + "").toLowerCase(), n = true;
        }
      }
      a(
        zo,
        "slowToString"
      );
      p2.prototype._isBuffer = true;
      function Ce(r, e, t) {
        let n = r[e];
        r[e] = r[t], r[t] = n;
      }
      a(Ce, "swap");
      p2.prototype.swap16 = a(function() {
        let e = this.length;
        if (e % 2 !== 0) throw new RangeError("Buffer size must be a multiple of 16-bits");
        for (let t = 0; t < e; t += 2) Ce(this, t, t + 1);
        return this;
      }, "swap16");
      p2.prototype.swap32 = a(function() {
        let e = this.length;
        if (e % 4 !== 0) throw new RangeError("Buffer size must be a multiple of 32-bits");
        for (let t = 0; t < e; t += 4) Ce(this, t, t + 3), Ce(this, t + 1, t + 2);
        return this;
      }, "swap32");
      p2.prototype.swap64 = a(
        function() {
          let e = this.length;
          if (e % 8 !== 0) throw new RangeError("Buffer size must be a multiple of 64-bits");
          for (let t = 0; t < e; t += 8) Ce(this, t, t + 7), Ce(this, t + 1, t + 6), Ce(this, t + 2, t + 5), Ce(this, t + 3, t + 4);
          return this;
        },
        "swap64"
      );
      p2.prototype.toString = a(function() {
        let e = this.length;
        return e === 0 ? "" : arguments.length === 0 ? Zn(
          this,
          0,
          e
        ) : zo.apply(this, arguments);
      }, "toString");
      p2.prototype.toLocaleString = p2.prototype.toString;
      p2.prototype.equals = a(function(e) {
        if (!p2.isBuffer(e)) throw new TypeError("Argument must be a Buffer");
        return this === e ? true : p2.compare(this, e) === 0;
      }, "equals");
      p2.prototype.inspect = a(function() {
        let e = "", t = Be.INSPECT_MAX_BYTES;
        return e = this.toString("hex", 0, t).replace(/(.{2})/g, "$1 ").trim(), this.length > t && (e += " ... "), "<Buffer " + e + ">";
      }, "inspect");
      Hn && (p2.prototype[Hn] = p2.prototype.inspect);
      p2.prototype.compare = a(function(e, t, n, i, s) {
        if (fe(e, Uint8Array) && (e = p2.from(e, e.offset, e.byteLength)), !p2.isBuffer(e)) throw new TypeError('The "target" argument must be one of type Buffer or Uint8Array. Received type ' + typeof e);
        if (t === void 0 && (t = 0), n === void 0 && (n = e ? e.length : 0), i === void 0 && (i = 0), s === void 0 && (s = this.length), t < 0 || n > e.length || i < 0 || s > this.length) throw new RangeError("out of range index");
        if (i >= s && t >= n) return 0;
        if (i >= s) return -1;
        if (t >= n) return 1;
        if (t >>>= 0, n >>>= 0, i >>>= 0, s >>>= 0, this === e) return 0;
        let o = s - i, u = n - t, c2 = Math.min(o, u), l = this.slice(
          i,
          s
        ), f2 = e.slice(t, n);
        for (let m = 0; m < c2; ++m) if (l[m] !== f2[m]) {
          o = l[m], u = f2[m];
          break;
        }
        return o < u ? -1 : u < o ? 1 : 0;
      }, "compare");
      function Yn(r, e, t, n, i) {
        if (r.length === 0) return -1;
        if (typeof t == "string" ? (n = t, t = 0) : t > 2147483647 ? t = 2147483647 : t < -2147483648 && (t = -2147483648), t = +t, zt(t) && (t = i ? 0 : r.length - 1), t < 0 && (t = r.length + t), t >= r.length) {
          if (i) return -1;
          t = r.length - 1;
        } else if (t < 0) if (i) t = 0;
        else return -1;
        if (typeof e == "string" && (e = p2.from(
          e,
          n
        )), p2.isBuffer(e)) return e.length === 0 ? -1 : jn(r, e, t, n, i);
        if (typeof e == "number") return e = e & 255, typeof Uint8Array.prototype.indexOf == "function" ? i ? Uint8Array.prototype.indexOf.call(r, e, t) : Uint8Array.prototype.lastIndexOf.call(r, e, t) : jn(r, [e], t, n, i);
        throw new TypeError("val must be string, number or Buffer");
      }
      a(Yn, "bidirectionalIndexOf");
      function jn(r, e, t, n, i) {
        let s = 1, o = r.length, u = e.length;
        if (n !== void 0 && (n = String(n).toLowerCase(), n === "ucs2" || n === "ucs-2" || n === "utf16le" || n === "utf-16le")) {
          if (r.length < 2 || e.length < 2) return -1;
          s = 2, o /= 2, u /= 2, t /= 2;
        }
        function c2(f2, m) {
          return s === 1 ? f2[m] : f2.readUInt16BE(m * s);
        }
        a(c2, "read");
        let l;
        if (i) {
          let f2 = -1;
          for (l = t; l < o; l++) if (c2(r, l) === c2(e, f2 === -1 ? 0 : l - f2)) {
            if (f2 === -1 && (f2 = l), l - f2 + 1 === u) return f2 * s;
          } else f2 !== -1 && (l -= l - f2), f2 = -1;
        } else for (t + u > o && (t = o - u), l = t; l >= 0; l--) {
          let f2 = true;
          for (let m = 0; m < u; m++) if (c2(r, l + m) !== c2(e, m)) {
            f2 = false;
            break;
          }
          if (f2) return l;
        }
        return -1;
      }
      a(jn, "arrayIndexOf");
      p2.prototype.includes = a(function(e, t, n) {
        return this.indexOf(
          e,
          t,
          n
        ) !== -1;
      }, "includes");
      p2.prototype.indexOf = a(function(e, t, n) {
        return Yn(this, e, t, n, true);
      }, "indexOf");
      p2.prototype.lastIndexOf = a(function(e, t, n) {
        return Yn(this, e, t, n, false);
      }, "lastIndexOf");
      function Yo(r, e, t, n) {
        t = Number(t) || 0;
        let i = r.length - t;
        n ? (n = Number(n), n > i && (n = i)) : n = i;
        let s = e.length;
        n > s / 2 && (n = s / 2);
        let o;
        for (o = 0; o < n; ++o) {
          let u = parseInt(e.substr(o * 2, 2), 16);
          if (zt(u)) return o;
          r[t + o] = u;
        }
        return o;
      }
      a(Yo, "hexWrite");
      function Zo(r, e, t, n) {
        return ht($t(e, r.length - t), r, t, n);
      }
      a(Zo, "utf8Write");
      function Jo(r, e, t, n) {
        return ht(la(e), r, t, n);
      }
      a(
        Jo,
        "asciiWrite"
      );
      function Xo(r, e, t, n) {
        return ht(ii(e), r, t, n);
      }
      a(Xo, "base64Write");
      function ea(r, e, t, n) {
        return ht(
          fa(e, r.length - t),
          r,
          t,
          n
        );
      }
      a(ea, "ucs2Write");
      p2.prototype.write = a(function(e, t, n, i) {
        if (t === void 0) i = "utf8", n = this.length, t = 0;
        else if (n === void 0 && typeof t == "string") i = t, n = this.length, t = 0;
        else if (isFinite(t))
          t = t >>> 0, isFinite(n) ? (n = n >>> 0, i === void 0 && (i = "utf8")) : (i = n, n = void 0);
        else throw new Error("Buffer.write(string, encoding, offset[, length]) is no longer supported");
        let s = this.length - t;
        if ((n === void 0 || n > s) && (n = s), e.length > 0 && (n < 0 || t < 0) || t > this.length) throw new RangeError("Attempt to write outside buffer bounds");
        i || (i = "utf8");
        let o = false;
        for (; ; ) switch (i) {
          case "hex":
            return Yo(this, e, t, n);
          case "utf8":
          case "utf-8":
            return Zo(this, e, t, n);
          case "ascii":
          case "latin1":
          case "binary":
            return Jo(this, e, t, n);
          case "base64":
            return Xo(this, e, t, n);
          case "ucs2":
          case "ucs-2":
          case "utf16le":
          case "utf-16le":
            return ea(this, e, t, n);
          default:
            if (o) throw new TypeError("Unknown encoding: " + i);
            i = ("" + i).toLowerCase(), o = true;
        }
      }, "write");
      p2.prototype.toJSON = a(function() {
        return { type: "Buffer", data: Array.prototype.slice.call(this._arr || this, 0) };
      }, "toJSON");
      function ta(r, e, t) {
        return e === 0 && t === r.length ? Wt.fromByteArray(r) : Wt.fromByteArray(r.slice(e, t));
      }
      a(ta, "base64Slice");
      function Zn(r, e, t) {
        t = Math.min(r.length, t);
        let n = [], i = e;
        for (; i < t; ) {
          let s = r[i], o = null, u = s > 239 ? 4 : s > 223 ? 3 : s > 191 ? 2 : 1;
          if (i + u <= t) {
            let c2, l, f2, m;
            switch (u) {
              case 1:
                s < 128 && (o = s);
                break;
              case 2:
                c2 = r[i + 1], (c2 & 192) === 128 && (m = (s & 31) << 6 | c2 & 63, m > 127 && (o = m));
                break;
              case 3:
                c2 = r[i + 1], l = r[i + 2], (c2 & 192) === 128 && (l & 192) === 128 && (m = (s & 15) << 12 | (c2 & 63) << 6 | l & 63, m > 2047 && (m < 55296 || m > 57343) && (o = m));
                break;
              case 4:
                c2 = r[i + 1], l = r[i + 2], f2 = r[i + 3], (c2 & 192) === 128 && (l & 192) === 128 && (f2 & 192) === 128 && (m = (s & 15) << 18 | (c2 & 63) << 12 | (l & 63) << 6 | f2 & 63, m > 65535 && m < 1114112 && (o = m));
            }
          }
          o === null ? (o = 65533, u = 1) : o > 65535 && (o -= 65536, n.push(o >>> 10 & 1023 | 55296), o = 56320 | o & 1023), n.push(o), i += u;
        }
        return ra(n);
      }
      a(Zn, "utf8Slice");
      var $n = 4096;
      function ra(r) {
        let e = r.length;
        if (e <= $n) return String.fromCharCode.apply(String, r);
        let t = "", n = 0;
        for (; n < e; ) t += String.fromCharCode.apply(String, r.slice(n, n += $n));
        return t;
      }
      a(ra, "decodeCodePointsArray");
      function na(r, e, t) {
        let n = "";
        t = Math.min(r.length, t);
        for (let i = e; i < t; ++i) n += String.fromCharCode(r[i] & 127);
        return n;
      }
      a(na, "asciiSlice");
      function ia(r, e, t) {
        let n = "";
        t = Math.min(r.length, t);
        for (let i = e; i < t; ++i) n += String.fromCharCode(r[i]);
        return n;
      }
      a(ia, "latin1Slice");
      function sa(r, e, t) {
        let n = r.length;
        (!e || e < 0) && (e = 0), (!t || t < 0 || t > n) && (t = n);
        let i = "";
        for (let s = e; s < t; ++s) i += ha[r[s]];
        return i;
      }
      a(sa, "hexSlice");
      function oa(r, e, t) {
        let n = r.slice(e, t), i = "";
        for (let s = 0; s < n.length - 1; s += 2) i += String.fromCharCode(n[s] + n[s + 1] * 256);
        return i;
      }
      a(oa, "utf16leSlice");
      p2.prototype.slice = a(function(e, t) {
        let n = this.length;
        e = ~~e, t = t === void 0 ? n : ~~t, e < 0 ? (e += n, e < 0 && (e = 0)) : e > n && (e = n), t < 0 ? (t += n, t < 0 && (t = 0)) : t > n && (t = n), t < e && (t = e);
        let i = this.subarray(e, t);
        return Object.setPrototypeOf(i, p2.prototype), i;
      }, "slice");
      function U(r, e, t) {
        if (r % 1 !== 0 || r < 0) throw new RangeError("offset is not uint");
        if (r + e > t) throw new RangeError("Trying to access beyond buffer length");
      }
      a(U, "checkOffset");
      p2.prototype.readUintLE = p2.prototype.readUIntLE = a(
        function(e, t, n) {
          e = e >>> 0, t = t >>> 0, n || U(e, t, this.length);
          let i = this[e], s = 1, o = 0;
          for (; ++o < t && (s *= 256); ) i += this[e + o] * s;
          return i;
        },
        "readUIntLE"
      );
      p2.prototype.readUintBE = p2.prototype.readUIntBE = a(function(e, t, n) {
        e = e >>> 0, t = t >>> 0, n || U(
          e,
          t,
          this.length
        );
        let i = this[e + --t], s = 1;
        for (; t > 0 && (s *= 256); ) i += this[e + --t] * s;
        return i;
      }, "readUIntBE");
      p2.prototype.readUint8 = p2.prototype.readUInt8 = a(
        function(e, t) {
          return e = e >>> 0, t || U(e, 1, this.length), this[e];
        },
        "readUInt8"
      );
      p2.prototype.readUint16LE = p2.prototype.readUInt16LE = a(function(e, t) {
        return e = e >>> 0, t || U(
          e,
          2,
          this.length
        ), this[e] | this[e + 1] << 8;
      }, "readUInt16LE");
      p2.prototype.readUint16BE = p2.prototype.readUInt16BE = a(function(e, t) {
        return e = e >>> 0, t || U(e, 2, this.length), this[e] << 8 | this[e + 1];
      }, "readUInt16BE");
      p2.prototype.readUint32LE = p2.prototype.readUInt32LE = a(function(e, t) {
        return e = e >>> 0, t || U(e, 4, this.length), (this[e] | this[e + 1] << 8 | this[e + 2] << 16) + this[e + 3] * 16777216;
      }, "readUInt32LE");
      p2.prototype.readUint32BE = p2.prototype.readUInt32BE = a(function(e, t) {
        return e = e >>> 0, t || U(e, 4, this.length), this[e] * 16777216 + (this[e + 1] << 16 | this[e + 2] << 8 | this[e + 3]);
      }, "readUInt32BE");
      p2.prototype.readBigUInt64LE = be(a(function(e) {
        e = e >>> 0, Le(e, "offset");
        let t = this[e], n = this[e + 7];
        (t === void 0 || n === void 0) && We(e, this.length - 8);
        let i = t + this[++e] * 2 ** 8 + this[++e] * 2 ** 16 + this[++e] * 2 ** 24, s = this[++e] + this[++e] * 2 ** 8 + this[++e] * 2 ** 16 + n * 2 ** 24;
        return BigInt(i) + (BigInt(s) << BigInt(32));
      }, "readBigUInt64LE"));
      p2.prototype.readBigUInt64BE = be(a(function(e) {
        e = e >>> 0, Le(e, "offset");
        let t = this[e], n = this[e + 7];
        (t === void 0 || n === void 0) && We(e, this.length - 8);
        let i = t * 2 ** 24 + this[++e] * 2 ** 16 + this[++e] * 2 ** 8 + this[++e], s = this[++e] * 2 ** 24 + this[++e] * 2 ** 16 + this[++e] * 2 ** 8 + n;
        return (BigInt(i) << BigInt(
          32
        )) + BigInt(s);
      }, "readBigUInt64BE"));
      p2.prototype.readIntLE = a(function(e, t, n) {
        e = e >>> 0, t = t >>> 0, n || U(
          e,
          t,
          this.length
        );
        let i = this[e], s = 1, o = 0;
        for (; ++o < t && (s *= 256); ) i += this[e + o] * s;
        return s *= 128, i >= s && (i -= Math.pow(2, 8 * t)), i;
      }, "readIntLE");
      p2.prototype.readIntBE = a(function(e, t, n) {
        e = e >>> 0, t = t >>> 0, n || U(e, t, this.length);
        let i = t, s = 1, o = this[e + --i];
        for (; i > 0 && (s *= 256); ) o += this[e + --i] * s;
        return s *= 128, o >= s && (o -= Math.pow(2, 8 * t)), o;
      }, "readIntBE");
      p2.prototype.readInt8 = a(function(e, t) {
        return e = e >>> 0, t || U(e, 1, this.length), this[e] & 128 ? (255 - this[e] + 1) * -1 : this[e];
      }, "readInt8");
      p2.prototype.readInt16LE = a(function(e, t) {
        e = e >>> 0, t || U(
          e,
          2,
          this.length
        );
        let n = this[e] | this[e + 1] << 8;
        return n & 32768 ? n | 4294901760 : n;
      }, "readInt16LE");
      p2.prototype.readInt16BE = a(function(e, t) {
        e = e >>> 0, t || U(e, 2, this.length);
        let n = this[e + 1] | this[e] << 8;
        return n & 32768 ? n | 4294901760 : n;
      }, "readInt16BE");
      p2.prototype.readInt32LE = a(function(e, t) {
        return e = e >>> 0, t || U(e, 4, this.length), this[e] | this[e + 1] << 8 | this[e + 2] << 16 | this[e + 3] << 24;
      }, "readInt32LE");
      p2.prototype.readInt32BE = a(function(e, t) {
        return e = e >>> 0, t || U(e, 4, this.length), this[e] << 24 | this[e + 1] << 16 | this[e + 2] << 8 | this[e + 3];
      }, "readInt32BE");
      p2.prototype.readBigInt64LE = be(a(function(e) {
        e = e >>> 0, Le(e, "offset");
        let t = this[e], n = this[e + 7];
        (t === void 0 || n === void 0) && We(e, this.length - 8);
        let i = this[e + 4] + this[e + 5] * 2 ** 8 + this[e + 6] * 2 ** 16 + (n << 24);
        return (BigInt(i) << BigInt(
          32
        )) + BigInt(t + this[++e] * 2 ** 8 + this[++e] * 2 ** 16 + this[++e] * 2 ** 24);
      }, "readBigInt64LE"));
      p2.prototype.readBigInt64BE = be(a(function(e) {
        e = e >>> 0, Le(e, "offset");
        let t = this[e], n = this[e + 7];
        (t === void 0 || n === void 0) && We(e, this.length - 8);
        let i = (t << 24) + this[++e] * 2 ** 16 + this[++e] * 2 ** 8 + this[++e];
        return (BigInt(i) << BigInt(32)) + BigInt(
          this[++e] * 2 ** 24 + this[++e] * 2 ** 16 + this[++e] * 2 ** 8 + n
        );
      }, "readBigInt64BE"));
      p2.prototype.readFloatLE = a(function(e, t) {
        return e = e >>> 0, t || U(e, 4, this.length), Re.read(this, e, true, 23, 4);
      }, "readFloatLE");
      p2.prototype.readFloatBE = a(function(e, t) {
        return e = e >>> 0, t || U(e, 4, this.length), Re.read(this, e, false, 23, 4);
      }, "readFloatBE");
      p2.prototype.readDoubleLE = a(function(e, t) {
        return e = e >>> 0, t || U(e, 8, this.length), Re.read(this, e, true, 52, 8);
      }, "readDoubleLE");
      p2.prototype.readDoubleBE = a(function(e, t) {
        return e = e >>> 0, t || U(e, 8, this.length), Re.read(
          this,
          e,
          false,
          52,
          8
        );
      }, "readDoubleBE");
      function V(r, e, t, n, i, s) {
        if (!p2.isBuffer(r)) throw new TypeError('"buffer" argument must be a Buffer instance');
        if (e > i || e < s) throw new RangeError('"value" argument is out of bounds');
        if (t + n > r.length) throw new RangeError("Index out of range");
      }
      a(V, "checkInt");
      p2.prototype.writeUintLE = p2.prototype.writeUIntLE = a(function(e, t, n, i) {
        if (e = +e, t = t >>> 0, n = n >>> 0, !i) {
          let u = Math.pow(2, 8 * n) - 1;
          V(
            this,
            e,
            t,
            n,
            u,
            0
          );
        }
        let s = 1, o = 0;
        for (this[t] = e & 255; ++o < n && (s *= 256); ) this[t + o] = e / s & 255;
        return t + n;
      }, "writeUIntLE");
      p2.prototype.writeUintBE = p2.prototype.writeUIntBE = a(function(e, t, n, i) {
        if (e = +e, t = t >>> 0, n = n >>> 0, !i) {
          let u = Math.pow(2, 8 * n) - 1;
          V(this, e, t, n, u, 0);
        }
        let s = n - 1, o = 1;
        for (this[t + s] = e & 255; --s >= 0 && (o *= 256); ) this[t + s] = e / o & 255;
        return t + n;
      }, "writeUIntBE");
      p2.prototype.writeUint8 = p2.prototype.writeUInt8 = a(function(e, t, n) {
        return e = +e, t = t >>> 0, n || V(this, e, t, 1, 255, 0), this[t] = e & 255, t + 1;
      }, "writeUInt8");
      p2.prototype.writeUint16LE = p2.prototype.writeUInt16LE = a(function(e, t, n) {
        return e = +e, t = t >>> 0, n || V(this, e, t, 2, 65535, 0), this[t] = e & 255, this[t + 1] = e >>> 8, t + 2;
      }, "writeUInt16LE");
      p2.prototype.writeUint16BE = p2.prototype.writeUInt16BE = a(function(e, t, n) {
        return e = +e, t = t >>> 0, n || V(this, e, t, 2, 65535, 0), this[t] = e >>> 8, this[t + 1] = e & 255, t + 2;
      }, "writeUInt16BE");
      p2.prototype.writeUint32LE = p2.prototype.writeUInt32LE = a(function(e, t, n) {
        return e = +e, t = t >>> 0, n || V(
          this,
          e,
          t,
          4,
          4294967295,
          0
        ), this[t + 3] = e >>> 24, this[t + 2] = e >>> 16, this[t + 1] = e >>> 8, this[t] = e & 255, t + 4;
      }, "writeUInt32LE");
      p2.prototype.writeUint32BE = p2.prototype.writeUInt32BE = a(function(e, t, n) {
        return e = +e, t = t >>> 0, n || V(
          this,
          e,
          t,
          4,
          4294967295,
          0
        ), this[t] = e >>> 24, this[t + 1] = e >>> 16, this[t + 2] = e >>> 8, this[t + 3] = e & 255, t + 4;
      }, "writeUInt32BE");
      function Jn(r, e, t, n, i) {
        ni(e, n, i, r, t, 7);
        let s = Number(e & BigInt(4294967295));
        r[t++] = s, s = s >> 8, r[t++] = s, s = s >> 8, r[t++] = s, s = s >> 8, r[t++] = s;
        let o = Number(e >> BigInt(32) & BigInt(4294967295));
        return r[t++] = o, o = o >> 8, r[t++] = o, o = o >> 8, r[t++] = o, o = o >> 8, r[t++] = o, t;
      }
      a(Jn, "wrtBigUInt64LE");
      function Xn(r, e, t, n, i) {
        ni(e, n, i, r, t, 7);
        let s = Number(e & BigInt(4294967295));
        r[t + 7] = s, s = s >> 8, r[t + 6] = s, s = s >> 8, r[t + 5] = s, s = s >> 8, r[t + 4] = s;
        let o = Number(e >> BigInt(32) & BigInt(4294967295));
        return r[t + 3] = o, o = o >> 8, r[t + 2] = o, o = o >> 8, r[t + 1] = o, o = o >> 8, r[t] = o, t + 8;
      }
      a(Xn, "wrtBigUInt64BE");
      p2.prototype.writeBigUInt64LE = be(a(function(e, t = 0) {
        return Jn(this, e, t, BigInt(0), BigInt("0xffffffffffffffff"));
      }, "writeBigUInt64LE"));
      p2.prototype.writeBigUInt64BE = be(a(function(e, t = 0) {
        return Xn(this, e, t, BigInt(0), BigInt(
          "0xffffffffffffffff"
        ));
      }, "writeBigUInt64BE"));
      p2.prototype.writeIntLE = a(function(e, t, n, i) {
        if (e = +e, t = t >>> 0, !i) {
          let c2 = Math.pow(2, 8 * n - 1);
          V(this, e, t, n, c2 - 1, -c2);
        }
        let s = 0, o = 1, u = 0;
        for (this[t] = e & 255; ++s < n && (o *= 256); )
          e < 0 && u === 0 && this[t + s - 1] !== 0 && (u = 1), this[t + s] = (e / o >> 0) - u & 255;
        return t + n;
      }, "writeIntLE");
      p2.prototype.writeIntBE = a(function(e, t, n, i) {
        if (e = +e, t = t >>> 0, !i) {
          let c2 = Math.pow(2, 8 * n - 1);
          V(this, e, t, n, c2 - 1, -c2);
        }
        let s = n - 1, o = 1, u = 0;
        for (this[t + s] = e & 255; --s >= 0 && (o *= 256); ) e < 0 && u === 0 && this[t + s + 1] !== 0 && (u = 1), this[t + s] = (e / o >> 0) - u & 255;
        return t + n;
      }, "writeIntBE");
      p2.prototype.writeInt8 = a(function(e, t, n) {
        return e = +e, t = t >>> 0, n || V(this, e, t, 1, 127, -128), e < 0 && (e = 255 + e + 1), this[t] = e & 255, t + 1;
      }, "writeInt8");
      p2.prototype.writeInt16LE = a(function(e, t, n) {
        return e = +e, t = t >>> 0, n || V(this, e, t, 2, 32767, -32768), this[t] = e & 255, this[t + 1] = e >>> 8, t + 2;
      }, "writeInt16LE");
      p2.prototype.writeInt16BE = a(function(e, t, n) {
        return e = +e, t = t >>> 0, n || V(this, e, t, 2, 32767, -32768), this[t] = e >>> 8, this[t + 1] = e & 255, t + 2;
      }, "writeInt16BE");
      p2.prototype.writeInt32LE = a(function(e, t, n) {
        return e = +e, t = t >>> 0, n || V(
          this,
          e,
          t,
          4,
          2147483647,
          -2147483648
        ), this[t] = e & 255, this[t + 1] = e >>> 8, this[t + 2] = e >>> 16, this[t + 3] = e >>> 24, t + 4;
      }, "writeInt32LE");
      p2.prototype.writeInt32BE = a(function(e, t, n) {
        return e = +e, t = t >>> 0, n || V(
          this,
          e,
          t,
          4,
          2147483647,
          -2147483648
        ), e < 0 && (e = 4294967295 + e + 1), this[t] = e >>> 24, this[t + 1] = e >>> 16, this[t + 2] = e >>> 8, this[t + 3] = e & 255, t + 4;
      }, "writeInt32BE");
      p2.prototype.writeBigInt64LE = be(a(function(e, t = 0) {
        return Jn(this, e, t, -BigInt("0x8000000000000000"), BigInt("0x7fffffffffffffff"));
      }, "writeBigInt64LE"));
      p2.prototype.writeBigInt64BE = be(
        a(function(e, t = 0) {
          return Xn(this, e, t, -BigInt("0x8000000000000000"), BigInt("0x7fffffffffffffff"));
        }, "writeBigInt64BE")
      );
      function ei(r, e, t, n, i, s) {
        if (t + n > r.length) throw new RangeError("Index out of range");
        if (t < 0) throw new RangeError("Index out of range");
      }
      a(ei, "checkIEEE754");
      function ti(r, e, t, n, i) {
        return e = +e, t = t >>> 0, i || ei(r, e, t, 4, 34028234663852886e22, -34028234663852886e22), Re.write(r, e, t, n, 23, 4), t + 4;
      }
      a(
        ti,
        "writeFloat"
      );
      p2.prototype.writeFloatLE = a(function(e, t, n) {
        return ti(this, e, t, true, n);
      }, "writeFloatLE");
      p2.prototype.writeFloatBE = a(function(e, t, n) {
        return ti(this, e, t, false, n);
      }, "writeFloatBE");
      function ri(r, e, t, n, i) {
        return e = +e, t = t >>> 0, i || ei(r, e, t, 8, 17976931348623157e292, -17976931348623157e292), Re.write(
          r,
          e,
          t,
          n,
          52,
          8
        ), t + 8;
      }
      a(ri, "writeDouble");
      p2.prototype.writeDoubleLE = a(function(e, t, n) {
        return ri(this, e, t, true, n);
      }, "writeDoubleLE");
      p2.prototype.writeDoubleBE = a(function(e, t, n) {
        return ri(this, e, t, false, n);
      }, "writeDoubleBE");
      p2.prototype.copy = a(function(e, t, n, i) {
        if (!p2.isBuffer(e)) throw new TypeError("argument should be a Buffer");
        if (n || (n = 0), !i && i !== 0 && (i = this.length), t >= e.length && (t = e.length), t || (t = 0), i > 0 && i < n && (i = n), i === n || e.length === 0 || this.length === 0) return 0;
        if (t < 0) throw new RangeError("targetStart out of bounds");
        if (n < 0 || n >= this.length) throw new RangeError("Index out of range");
        if (i < 0) throw new RangeError("sourceEnd out of bounds");
        i > this.length && (i = this.length), e.length - t < i - n && (i = e.length - t + n);
        let s = i - n;
        return this === e && typeof Uint8Array.prototype.copyWithin == "function" ? this.copyWithin(t, n, i) : Uint8Array.prototype.set.call(e, this.subarray(n, i), t), s;
      }, "copy");
      p2.prototype.fill = a(function(e, t, n, i) {
        if (typeof e == "string") {
          if (typeof t == "string" ? (i = t, t = 0, n = this.length) : typeof n == "string" && (i = n, n = this.length), i !== void 0 && typeof i != "string") throw new TypeError("encoding must be a string");
          if (typeof i == "string" && !p2.isEncoding(i)) throw new TypeError(
            "Unknown encoding: " + i
          );
          if (e.length === 1) {
            let o = e.charCodeAt(0);
            (i === "utf8" && o < 128 || i === "latin1") && (e = o);
          }
        } else typeof e == "number" ? e = e & 255 : typeof e == "boolean" && (e = Number(e));
        if (t < 0 || this.length < t || this.length < n) throw new RangeError("Out of range index");
        if (n <= t) return this;
        t = t >>> 0, n = n === void 0 ? this.length : n >>> 0, e || (e = 0);
        let s;
        if (typeof e == "number") for (s = t; s < n; ++s) this[s] = e;
        else {
          let o = p2.isBuffer(e) ? e : p2.from(
            e,
            i
          ), u = o.length;
          if (u === 0) throw new TypeError('The value "' + e + '" is invalid for argument "value"');
          for (s = 0; s < n - t; ++s) this[s + t] = o[s % u];
        }
        return this;
      }, "fill");
      var Pe = {};
      function Vt(r, e, t) {
        var n;
        Pe[r] = (n = class extends t {
          constructor() {
            super(), Object.defineProperty(this, "message", { value: e.apply(this, arguments), writable: true, configurable: true }), this.name = `${this.name} [${r}]`, this.stack, delete this.name;
          }
          get code() {
            return r;
          }
          set code(s) {
            Object.defineProperty(
              this,
              "code",
              { configurable: true, enumerable: true, value: s, writable: true }
            );
          }
          toString() {
            return `${this.name} [${r}]: ${this.message}`;
          }
        }, a(n, "NodeError"), n);
      }
      a(Vt, "E");
      Vt("ERR_BUFFER_OUT_OF_BOUNDS", function(r) {
        return r ? `${r} is outside of buffer bounds` : "Attempt to access memory outside buffer bounds";
      }, RangeError);
      Vt(
        "ERR_INVALID_ARG_TYPE",
        function(r, e) {
          return `The "${r}" argument must be of type number. Received type ${typeof e}`;
        },
        TypeError
      );
      Vt("ERR_OUT_OF_RANGE", function(r, e, t) {
        let n = `The value of "${r}" is out of range.`, i = t;
        return Number.isInteger(t) && Math.abs(t) > 2 ** 32 ? i = Gn(String(t)) : typeof t == "bigint" && (i = String(
          t
        ), (t > BigInt(2) ** BigInt(32) || t < -(BigInt(2) ** BigInt(32))) && (i = Gn(i)), i += "n"), n += ` It must be ${e}. Received ${i}`, n;
      }, RangeError);
      function Gn(r) {
        let e = "", t = r.length, n = r[0] === "-" ? 1 : 0;
        for (; t >= n + 4; t -= 3) e = `_${r.slice(t - 3, t)}${e}`;
        return `${r.slice(0, t)}${e}`;
      }
      a(Gn, "addNumericalSeparator");
      function aa(r, e, t) {
        Le(e, "offset"), (r[e] === void 0 || r[e + t] === void 0) && We(e, r.length - (t + 1));
      }
      a(aa, "checkBounds");
      function ni(r, e, t, n, i, s) {
        if (r > t || r < e) {
          let o = typeof e == "bigint" ? "n" : "", u;
          throw s > 3 ? e === 0 || e === BigInt(0) ? u = `>= 0${o} and < 2${o} ** ${(s + 1) * 8}${o}` : u = `>= -(2${o} ** ${(s + 1) * 8 - 1}${o}) and < 2 ** ${(s + 1) * 8 - 1}${o}` : u = `>= ${e}${o} and <= ${t}${o}`, new Pe.ERR_OUT_OF_RANGE("value", u, r);
        }
        aa(n, i, s);
      }
      a(ni, "checkIntBI");
      function Le(r, e) {
        if (typeof r != "number") throw new Pe.ERR_INVALID_ARG_TYPE(e, "number", r);
      }
      a(Le, "validateNumber");
      function We(r, e, t) {
        throw Math.floor(r) !== r ? (Le(r, t), new Pe.ERR_OUT_OF_RANGE(t || "offset", "an integer", r)) : e < 0 ? new Pe.ERR_BUFFER_OUT_OF_BOUNDS() : new Pe.ERR_OUT_OF_RANGE(t || "offset", `>= ${t ? 1 : 0} and <= ${e}`, r);
      }
      a(We, "boundsError");
      var ua = /[^+/0-9A-Za-z-_]/g;
      function ca(r) {
        if (r = r.split("=")[0], r = r.trim().replace(ua, ""), r.length < 2) return "";
        for (; r.length % 4 !== 0; ) r = r + "=";
        return r;
      }
      a(ca, "base64clean");
      function $t(r, e) {
        e = e || 1 / 0;
        let t, n = r.length, i = null, s = [];
        for (let o = 0; o < n; ++o) {
          if (t = r.charCodeAt(o), t > 55295 && t < 57344) {
            if (!i) {
              if (t > 56319) {
                (e -= 3) > -1 && s.push(239, 191, 189);
                continue;
              } else if (o + 1 === n) {
                (e -= 3) > -1 && s.push(239, 191, 189);
                continue;
              }
              i = t;
              continue;
            }
            if (t < 56320) {
              (e -= 3) > -1 && s.push(239, 191, 189), i = t;
              continue;
            }
            t = (i - 55296 << 10 | t - 56320) + 65536;
          } else i && (e -= 3) > -1 && s.push(239, 191, 189);
          if (i = null, t < 128) {
            if ((e -= 1) < 0) break;
            s.push(t);
          } else if (t < 2048) {
            if ((e -= 2) < 0) break;
            s.push(t >> 6 | 192, t & 63 | 128);
          } else if (t < 65536) {
            if ((e -= 3) < 0) break;
            s.push(t >> 12 | 224, t >> 6 & 63 | 128, t & 63 | 128);
          } else if (t < 1114112) {
            if ((e -= 4) < 0) break;
            s.push(t >> 18 | 240, t >> 12 & 63 | 128, t >> 6 & 63 | 128, t & 63 | 128);
          } else throw new Error("Invalid code point");
        }
        return s;
      }
      a($t, "utf8ToBytes");
      function la(r) {
        let e = [];
        for (let t = 0; t < r.length; ++t) e.push(r.charCodeAt(t) & 255);
        return e;
      }
      a(
        la,
        "asciiToBytes"
      );
      function fa(r, e) {
        let t, n, i, s = [];
        for (let o = 0; o < r.length && !((e -= 2) < 0); ++o) t = r.charCodeAt(
          o
        ), n = t >> 8, i = t % 256, s.push(i), s.push(n);
        return s;
      }
      a(fa, "utf16leToBytes");
      function ii(r) {
        return Wt.toByteArray(
          ca(r)
        );
      }
      a(ii, "base64ToBytes");
      function ht(r, e, t, n) {
        let i;
        for (i = 0; i < n && !(i + t >= e.length || i >= r.length); ++i)
          e[i + t] = r[i];
        return i;
      }
      a(ht, "blitBuffer");
      function fe(r, e) {
        return r instanceof e || r != null && r.constructor != null && r.constructor.name != null && r.constructor.name === e.name;
      }
      a(fe, "isInstance");
      function zt(r) {
        return r !== r;
      }
      a(zt, "numberIsNaN");
      var ha = (function() {
        let r = "0123456789abcdef", e = new Array(256);
        for (let t = 0; t < 16; ++t) {
          let n = t * 16;
          for (let i = 0; i < 16; ++i) e[n + i] = r[t] + r[i];
        }
        return e;
      })();
      function be(r) {
        return typeof BigInt > "u" ? pa : r;
      }
      a(be, "defineBigIntMethod");
      function pa() {
        throw new Error("BigInt not supported");
      }
      a(pa, "BufferBigIntNotDefined");
    });
    h = K(() => {
      "use strict";
      b = globalThis, x = globalThis.setImmediate ?? ((r) => setTimeout(r, 0)), v = globalThis.clearImmediate ?? ((r) => clearTimeout(r)), d = typeof globalThis.Buffer == "function" && typeof globalThis.Buffer.allocUnsafe == "function" ? globalThis.Buffer : si().Buffer, y = globalThis.process ?? {};
      y.env ?? (y.env = {});
      try {
        y.nextTick(() => {
        });
      } catch {
        let e = Promise.resolve();
        y.nextTick = e.then.bind(e);
      }
    });
    ve = T((Af, Xt) => {
      "use strict";
      h();
      var Fe = typeof Reflect == "object" ? Reflect : null, yi = Fe && typeof Fe.apply == "function" ? Fe.apply : a(function(e, t, n) {
        return Function.prototype.apply.call(e, t, n);
      }, "ReflectApply"), bt;
      Fe && typeof Fe.ownKeys == "function" ? bt = Fe.ownKeys : Object.getOwnPropertySymbols ? bt = a(function(e) {
        return Object.getOwnPropertyNames(e).concat(Object.getOwnPropertySymbols(e));
      }, "ReflectOwnKeys") : bt = a(function(e) {
        return Object.getOwnPropertyNames(e);
      }, "ReflectOwnKeys");
      function Pa(r) {
        console && console.warn && console.warn(r);
      }
      a(
        Pa,
        "ProcessEmitWarning"
      );
      var gi = Number.isNaN || a(function(e) {
        return e !== e;
      }, "NumberIsNaN");
      function P2() {
        P2.init.call(this);
      }
      a(P2, "EventEmitter");
      Xt.exports = P2;
      Xt.exports.once = Fa;
      P2.EventEmitter = P2;
      P2.prototype._events = void 0;
      P2.prototype._eventsCount = 0;
      P2.prototype._maxListeners = void 0;
      var mi = 10;
      function xt(r) {
        if (typeof r != "function") throw new TypeError('The "listener" argument must be of type Function. Received type ' + typeof r);
      }
      a(xt, "checkListener");
      Object.defineProperty(P2, "defaultMaxListeners", { enumerable: true, get: a(function() {
        return mi;
      }, "get"), set: a(
        function(r) {
          if (typeof r != "number" || r < 0 || gi(r)) throw new RangeError('The value of "defaultMaxListeners" is out of range. It must be a non-negative number. Received ' + r + ".");
          mi = r;
        },
        "set"
      ) });
      P2.init = function() {
        (this._events === void 0 || this._events === Object.getPrototypeOf(this)._events) && (this._events = /* @__PURE__ */ Object.create(null), this._eventsCount = 0), this._maxListeners = this._maxListeners || void 0;
      };
      P2.prototype.setMaxListeners = a(function(e) {
        if (typeof e != "number" || e < 0 || gi(e)) throw new RangeError('The value of "n" is out of range. It must be a non-negative number. Received ' + e + ".");
        return this._maxListeners = e, this;
      }, "setMaxListeners");
      function wi(r) {
        return r._maxListeners === void 0 ? P2.defaultMaxListeners : r._maxListeners;
      }
      a(wi, "_getMaxListeners");
      P2.prototype.getMaxListeners = a(function() {
        return wi(this);
      }, "getMaxListeners");
      P2.prototype.emit = a(function(e) {
        for (var t = [], n = 1; n < arguments.length; n++) t.push(arguments[n]);
        var i = e === "error", s = this._events;
        if (s !== void 0) i = i && s.error === void 0;
        else if (!i) return false;
        if (i) {
          var o;
          if (t.length > 0 && (o = t[0]), o instanceof Error) throw o;
          var u = new Error("Unhandled error." + (o ? " (" + o.message + ")" : ""));
          throw u.context = o, u;
        }
        var c2 = s[e];
        if (c2 === void 0) return false;
        if (typeof c2 == "function") yi(c2, this, t);
        else for (var l = c2.length, f2 = Ei(c2, l), n = 0; n < l; ++n) yi(f2[n], this, t);
        return true;
      }, "emit");
      function bi(r, e, t, n) {
        var i, s, o;
        if (xt(
          t
        ), s = r._events, s === void 0 ? (s = r._events = /* @__PURE__ */ Object.create(null), r._eventsCount = 0) : (s.newListener !== void 0 && (r.emit("newListener", e, t.listener ? t.listener : t), s = r._events), o = s[e]), o === void 0) o = s[e] = t, ++r._eventsCount;
        else if (typeof o == "function" ? o = s[e] = n ? [t, o] : [o, t] : n ? o.unshift(t) : o.push(t), i = wi(r), i > 0 && o.length > i && !o.warned) {
          o.warned = true;
          var u = new Error("Possible EventEmitter memory leak detected. " + o.length + " " + String(e) + " listeners added. Use emitter.setMaxListeners() to increase limit");
          u.name = "MaxListenersExceededWarning", u.emitter = r, u.type = e, u.count = o.length, Pa(u);
        }
        return r;
      }
      a(bi, "_addListener");
      P2.prototype.addListener = a(function(e, t) {
        return bi(this, e, t, false);
      }, "addListener");
      P2.prototype.on = P2.prototype.addListener;
      P2.prototype.prependListener = a(function(e, t) {
        return bi(this, e, t, true);
      }, "prependListener");
      function Ra() {
        if (!this.fired) return this.target.removeListener(this.type, this.wrapFn), this.fired = true, arguments.length === 0 ? this.listener.call(this.target) : this.listener.apply(this.target, arguments);
      }
      a(Ra, "onceWrapper");
      function xi(r, e, t) {
        var n = {
          fired: false,
          wrapFn: void 0,
          target: r,
          type: e,
          listener: t
        }, i = Ra.bind(n);
        return i.listener = t, n.wrapFn = i, i;
      }
      a(xi, "_onceWrap");
      P2.prototype.once = a(function(e, t) {
        return xt(t), this.on(e, xi(this, e, t)), this;
      }, "once");
      P2.prototype.prependOnceListener = a(function(e, t) {
        return xt(t), this.prependListener(e, xi(this, e, t)), this;
      }, "prependOnceListener");
      P2.prototype.removeListener = a(function(e, t) {
        var n, i, s, o, u;
        if (xt(t), i = this._events, i === void 0) return this;
        if (n = i[e], n === void 0) return this;
        if (n === t || n.listener === t) --this._eventsCount === 0 ? this._events = /* @__PURE__ */ Object.create(null) : (delete i[e], i.removeListener && this.emit("removeListener", e, n.listener || t));
        else if (typeof n != "function") {
          for (s = -1, o = n.length - 1; o >= 0; o--) if (n[o] === t || n[o].listener === t) {
            u = n[o].listener, s = o;
            break;
          }
          if (s < 0) return this;
          s === 0 ? n.shift() : La(n, s), n.length === 1 && (i[e] = n[0]), i.removeListener !== void 0 && this.emit("removeListener", e, u || t);
        }
        return this;
      }, "removeListener");
      P2.prototype.off = P2.prototype.removeListener;
      P2.prototype.removeAllListeners = a(function(e) {
        var t, n, i;
        if (n = this._events, n === void 0) return this;
        if (n.removeListener === void 0) return arguments.length === 0 ? (this._events = /* @__PURE__ */ Object.create(null), this._eventsCount = 0) : n[e] !== void 0 && (--this._eventsCount === 0 ? this._events = /* @__PURE__ */ Object.create(null) : delete n[e]), this;
        if (arguments.length === 0) {
          var s = Object.keys(n), o;
          for (i = 0; i < s.length; ++i) o = s[i], o !== "removeListener" && this.removeAllListeners(
            o
          );
          return this.removeAllListeners("removeListener"), this._events = /* @__PURE__ */ Object.create(null), this._eventsCount = 0, this;
        }
        if (t = n[e], typeof t == "function") this.removeListener(e, t);
        else if (t !== void 0) for (i = t.length - 1; i >= 0; i--) this.removeListener(e, t[i]);
        return this;
      }, "removeAllListeners");
      function vi(r, e, t) {
        var n = r._events;
        if (n === void 0) return [];
        var i = n[e];
        return i === void 0 ? [] : typeof i == "function" ? t ? [i.listener || i] : [i] : t ? Ba(i) : Ei(i, i.length);
      }
      a(vi, "_listeners");
      P2.prototype.listeners = a(function(e) {
        return vi(this, e, true);
      }, "listeners");
      P2.prototype.rawListeners = a(function(e) {
        return vi(this, e, false);
      }, "rawListeners");
      P2.listenerCount = function(r, e) {
        return typeof r.listenerCount == "function" ? r.listenerCount(e) : Si.call(r, e);
      };
      P2.prototype.listenerCount = Si;
      function Si(r) {
        var e = this._events;
        if (e !== void 0) {
          var t = e[r];
          if (typeof t == "function")
            return 1;
          if (t !== void 0) return t.length;
        }
        return 0;
      }
      a(Si, "listenerCount");
      P2.prototype.eventNames = a(function() {
        return this._eventsCount > 0 ? bt(this._events) : [];
      }, "eventNames");
      function Ei(r, e) {
        for (var t = new Array(e), n = 0; n < e; ++n) t[n] = r[n];
        return t;
      }
      a(Ei, "arrayClone");
      function La(r, e) {
        for (; e + 1 < r.length; e++) r[e] = r[e + 1];
        r.pop();
      }
      a(La, "spliceOne");
      function Ba(r) {
        for (var e = new Array(r.length), t = 0; t < e.length; ++t) e[t] = r[t].listener || r[t];
        return e;
      }
      a(Ba, "unwrapListeners");
      function Fa(r, e) {
        return new Promise(function(t, n) {
          function i(o) {
            r.removeListener(e, s), n(o);
          }
          a(i, "errorListener");
          function s() {
            typeof r.removeListener == "function" && r.removeListener("error", i), t([].slice.call(arguments));
          }
          a(s, "resolver"), Ai(r, e, s, { once: true }), e !== "error" && Ma(r, i, { once: true });
        });
      }
      a(Fa, "once");
      function Ma(r, e, t) {
        typeof r.on == "function" && Ai(r, "error", e, t);
      }
      a(
        Ma,
        "addErrorHandlerIfEventEmitter"
      );
      function Ai(r, e, t, n) {
        if (typeof r.on == "function") n.once ? r.once(e, t) : r.on(e, t);
        else if (typeof r.addEventListener == "function") r.addEventListener(e, a(function i(s) {
          n.once && r.removeEventListener(e, i), t(s);
        }, "wrapListener"));
        else throw new TypeError('The "emitter" argument must be of type EventEmitter. Received type ' + typeof r);
      }
      a(Ai, "eventTargetAgnosticAddListener");
    });
    Ti = {};
    se(Ti, { Socket: () => de, isIP: () => ka });
    Ge = K(() => {
      "use strict";
      h();
      _i = we(ve(), 1);
      a(ka, "isIP");
      Ci = /^[^.]+\./, A = class A2 extends _i.EventEmitter {
        constructor() {
          super(...arguments);
          E(this, "opts", {});
          E(this, "connecting", false);
          E(this, "pending", true);
          E(
            this,
            "writable",
            true
          );
          E(this, "encrypted", false);
          E(this, "authorized", false);
          E(this, "destroyed", false);
          E(this, "ws", null);
          E(this, "writeBuffer");
          E(this, "tlsState", 0);
          E(this, "tlsRead");
          E(this, "tlsWrite");
        }
        static get poolQueryViaFetch() {
          return A2.opts.poolQueryViaFetch ?? A2.defaults.poolQueryViaFetch;
        }
        static set poolQueryViaFetch(t) {
          A2.opts.poolQueryViaFetch = t;
        }
        static get fetchEndpoint() {
          return A2.opts.fetchEndpoint ?? A2.defaults.fetchEndpoint;
        }
        static set fetchEndpoint(t) {
          A2.opts.fetchEndpoint = t;
        }
        static get fetchConnectionCache() {
          return true;
        }
        static set fetchConnectionCache(t) {
          console.warn("The `fetchConnectionCache` option is deprecated (now always `true`)");
        }
        static get fetchFunction() {
          return A2.opts.fetchFunction ?? A2.defaults.fetchFunction;
        }
        static set fetchFunction(t) {
          A2.opts.fetchFunction = t;
        }
        static get webSocketConstructor() {
          return A2.opts.webSocketConstructor ?? A2.defaults.webSocketConstructor;
        }
        static set webSocketConstructor(t) {
          A2.opts.webSocketConstructor = t;
        }
        get webSocketConstructor() {
          return this.opts.webSocketConstructor ?? A2.webSocketConstructor;
        }
        set webSocketConstructor(t) {
          this.opts.webSocketConstructor = t;
        }
        static get wsProxy() {
          return A2.opts.wsProxy ?? A2.defaults.wsProxy;
        }
        static set wsProxy(t) {
          A2.opts.wsProxy = t;
        }
        get wsProxy() {
          return this.opts.wsProxy ?? A2.wsProxy;
        }
        set wsProxy(t) {
          this.opts.wsProxy = t;
        }
        static get coalesceWrites() {
          return A2.opts.coalesceWrites ?? A2.defaults.coalesceWrites;
        }
        static set coalesceWrites(t) {
          A2.opts.coalesceWrites = t;
        }
        get coalesceWrites() {
          return this.opts.coalesceWrites ?? A2.coalesceWrites;
        }
        set coalesceWrites(t) {
          this.opts.coalesceWrites = t;
        }
        static get useSecureWebSocket() {
          return A2.opts.useSecureWebSocket ?? A2.defaults.useSecureWebSocket;
        }
        static set useSecureWebSocket(t) {
          A2.opts.useSecureWebSocket = t;
        }
        get useSecureWebSocket() {
          return this.opts.useSecureWebSocket ?? A2.useSecureWebSocket;
        }
        set useSecureWebSocket(t) {
          this.opts.useSecureWebSocket = t;
        }
        static get forceDisablePgSSL() {
          return A2.opts.forceDisablePgSSL ?? A2.defaults.forceDisablePgSSL;
        }
        static set forceDisablePgSSL(t) {
          A2.opts.forceDisablePgSSL = t;
        }
        get forceDisablePgSSL() {
          return this.opts.forceDisablePgSSL ?? A2.forceDisablePgSSL;
        }
        set forceDisablePgSSL(t) {
          this.opts.forceDisablePgSSL = t;
        }
        static get disableSNI() {
          return A2.opts.disableSNI ?? A2.defaults.disableSNI;
        }
        static set disableSNI(t) {
          A2.opts.disableSNI = t;
        }
        get disableSNI() {
          return this.opts.disableSNI ?? A2.disableSNI;
        }
        set disableSNI(t) {
          this.opts.disableSNI = t;
        }
        static get disableWarningInBrowsers() {
          return A2.opts.disableWarningInBrowsers ?? A2.defaults.disableWarningInBrowsers;
        }
        static set disableWarningInBrowsers(t) {
          A2.opts.disableWarningInBrowsers = t;
        }
        get disableWarningInBrowsers() {
          return this.opts.disableWarningInBrowsers ?? A2.disableWarningInBrowsers;
        }
        set disableWarningInBrowsers(t) {
          this.opts.disableWarningInBrowsers = t;
        }
        static get pipelineConnect() {
          return A2.opts.pipelineConnect ?? A2.defaults.pipelineConnect;
        }
        static set pipelineConnect(t) {
          A2.opts.pipelineConnect = t;
        }
        get pipelineConnect() {
          return this.opts.pipelineConnect ?? A2.pipelineConnect;
        }
        set pipelineConnect(t) {
          this.opts.pipelineConnect = t;
        }
        static get subtls() {
          return A2.opts.subtls ?? A2.defaults.subtls;
        }
        static set subtls(t) {
          A2.opts.subtls = t;
        }
        get subtls() {
          return this.opts.subtls ?? A2.subtls;
        }
        set subtls(t) {
          this.opts.subtls = t;
        }
        static get pipelineTLS() {
          return A2.opts.pipelineTLS ?? A2.defaults.pipelineTLS;
        }
        static set pipelineTLS(t) {
          A2.opts.pipelineTLS = t;
        }
        get pipelineTLS() {
          return this.opts.pipelineTLS ?? A2.pipelineTLS;
        }
        set pipelineTLS(t) {
          this.opts.pipelineTLS = t;
        }
        static get rootCerts() {
          return A2.opts.rootCerts ?? A2.defaults.rootCerts;
        }
        static set rootCerts(t) {
          A2.opts.rootCerts = t;
        }
        get rootCerts() {
          return this.opts.rootCerts ?? A2.rootCerts;
        }
        set rootCerts(t) {
          this.opts.rootCerts = t;
        }
        wsProxyAddrForHost(t, n) {
          let i = this.wsProxy;
          if (i === void 0) throw new Error("No WebSocket proxy is configured. Please see https://github.com/neondatabase/serverless/blob/main/CONFIG.md#wsproxy-string--host-string-port-number--string--string");
          return typeof i == "function" ? i(t, n) : `${i}?address=${t}:${n}`;
        }
        setNoDelay() {
          return this;
        }
        setKeepAlive() {
          return this;
        }
        ref() {
          return this;
        }
        unref() {
          return this;
        }
        connect(t, n, i) {
          this.connecting = true, i && this.once("connect", i);
          let s = a(() => {
            this.connecting = false, this.pending = false, this.emit("connect"), this.emit("ready");
          }, "handleWebSocketOpen"), o = a((c2, l = false) => {
            c2.binaryType = "arraybuffer", c2.addEventListener("error", (f2) => {
              this.emit("error", f2), this.emit("close");
            }), c2.addEventListener("message", (f2) => {
              if (this.tlsState === 0) {
                let m = d.from(f2.data);
                this.emit("data", m);
              }
            }), c2.addEventListener("close", () => {
              this.destroyed = true, this.emit("close");
            }), l ? s() : c2.addEventListener("open", s);
          }, "configureWebSocket"), u;
          try {
            u = this.wsProxyAddrForHost(n, typeof t == "string" ? parseInt(t, 10) : t);
          } catch (c2) {
            this.emit("error", c2), this.emit("close");
            return;
          }
          try {
            let l = (this.useSecureWebSocket ? "wss:" : "ws:") + "//" + u;
            if (this.webSocketConstructor !== void 0) this.ws = new this.webSocketConstructor(l), o(this.ws);
            else try {
              this.ws = new WebSocket(l), o(this.ws);
            } catch {
              this.ws = new __unstable_WebSocket(l), o(
                this.ws
              );
            }
          } catch (c2) {
            let f2 = (this.useSecureWebSocket ? "https:" : "http:") + "//" + u;
            fetch(f2, { headers: { Upgrade: "websocket" } }).then((m) => {
              if (this.ws = m.webSocket, this.ws == null) throw c2;
              this.ws.accept(), o(this.ws, true);
            }).catch((m) => {
              this.emit("error", new Error(`All attempts to open a WebSocket to connect to the database failed. Please refer to https://github.com/neondatabase/serverless/blob/main/CONFIG.md#websocketconstructor-typeof-websocket--undefined. Details: ${m}`)), this.emit("close");
            });
          }
        }
        async startTls(t) {
          if (this.subtls === void 0) throw new Error("For Postgres SSL connections, you must set `neonConfig.subtls` to the subtls library. See https://github.com/neondatabase/serverless/blob/main/CONFIG.md for more information.");
          this.tlsState = 1;
          let n = await this.subtls.TrustedCert.databaseFromPEM(this.rootCerts), i = new this.subtls.WebSocketReadQueue(this.ws), s = i.read.bind(i), o = this.rawWrite.bind(this), { read: u, write: c2 } = await this.subtls.startTls(t, n, s, o, { useSNI: !this.disableSNI, expectPreData: this.pipelineTLS ? new Uint8Array([83]) : void 0 });
          this.tlsRead = u, this.tlsWrite = c2, this.tlsState = 2, this.encrypted = true, this.authorized = true, this.emit(
            "secureConnection",
            this
          ), this.tlsReadLoop().catch((l) => {
            this.destroyed || (this.destroyed = true, this.emit("error", l), this.ws?.close());
          });
        }
        async tlsReadLoop() {
          for (; ; ) {
            let t = await this.tlsRead();
            if (t === void 0) break;
            {
              let n = d.from(t);
              this.emit("data", n);
            }
          }
        }
        rawWrite(t) {
          if (!this.coalesceWrites) {
            this.ws && this.ws.send(t);
            return;
          }
          if (this.writeBuffer === void 0) this.writeBuffer = t, setTimeout(() => {
            this.ws && this.ws.send(this.writeBuffer), this.writeBuffer = void 0;
          }, 0);
          else {
            let n = new Uint8Array(this.writeBuffer.length + t.length);
            n.set(this.writeBuffer), n.set(t, this.writeBuffer.length), this.writeBuffer = n;
          }
        }
        write(t, n = "utf8", i = (s) => {
        }) {
          return t.length === 0 ? (i(), true) : (typeof t == "string" && (t = d.from(t, n)), this.tlsState === 0 ? (this.rawWrite(t), i()) : this.tlsState === 1 ? this.once("secureConnection", () => {
            this.write(t, n, i);
          }) : (this.tlsWrite(t), i()), true);
        }
        end(t = d.alloc(0), n = "utf8", i = () => {
        }) {
          return this.write(t, n, () => {
            this.ws?.close(), i();
          }), this;
        }
        destroy() {
          return this.destroyed = true, this.end();
        }
      };
      a(A, "Socket"), E(A, "defaults", {
        poolQueryViaFetch: false,
        fetchEndpoint: a((t, n, i) => {
          let s;
          return i?.jwtAuth ? s = t.replace(Ci, "apiauth.") : s = t.replace(Ci, "api."), "https://" + s + "/sql";
        }, "fetchEndpoint"),
        fetchConnectionCache: true,
        fetchFunction: void 0,
        webSocketConstructor: void 0,
        wsProxy: a((t) => t + "/v2", "wsProxy"),
        useSecureWebSocket: true,
        forceDisablePgSSL: true,
        coalesceWrites: true,
        pipelineConnect: "password",
        subtls: void 0,
        rootCerts: "",
        pipelineTLS: false,
        disableSNI: false,
        disableWarningInBrowsers: false
      }), E(A, "opts", {});
      de = A;
    });
    tr = T((Ii) => {
      "use strict";
      h();
      Ii.parse = function(r, e) {
        return new er(r, e).parse();
      };
      var St = class St2 {
        constructor(e, t) {
          this.source = e, this.transform = t || Oa, this.position = 0, this.entries = [], this.recorded = [], this.dimension = 0;
        }
        isEof() {
          return this.position >= this.source.length;
        }
        nextCharacter() {
          var e = this.source[this.position++];
          return e === "\\" ? { value: this.source[this.position++], escaped: true } : { value: e, escaped: false };
        }
        record(e) {
          this.recorded.push(
            e
          );
        }
        newEntry(e) {
          var t;
          (this.recorded.length > 0 || e) && (t = this.recorded.join(""), t === "NULL" && !e && (t = null), t !== null && (t = this.transform(t)), this.entries.push(t), this.recorded = []);
        }
        consumeDimensions() {
          if (this.source[0] === "[") for (; !this.isEof(); ) {
            var e = this.nextCharacter();
            if (e.value === "=") break;
          }
        }
        parse(e) {
          var t, n, i;
          for (this.consumeDimensions(); !this.isEof(); ) if (t = this.nextCharacter(), t.value === "{" && !i) this.dimension++, this.dimension > 1 && (n = new St2(this.source.substr(this.position - 1), this.transform), this.entries.push(n.parse(
            true
          )), this.position += n.position - 2);
          else if (t.value === "}" && !i) {
            if (this.dimension--, !this.dimension && (this.newEntry(), e)) return this.entries;
          } else t.value === '"' && !t.escaped ? (i && this.newEntry(true), i = !i) : t.value === "," && !i ? this.newEntry() : this.record(t.value);
          if (this.dimension !== 0) throw new Error("array dimension not balanced");
          return this.entries;
        }
      };
      a(St, "ArrayParser");
      var er = St;
      function Oa(r) {
        return r;
      }
      a(Oa, "identity");
    });
    rr = T((Mf, Pi) => {
      h();
      var Ua = tr();
      Pi.exports = { create: a(function(r, e) {
        return { parse: a(function() {
          return Ua.parse(r, e);
        }, "parse") };
      }, "create") };
    });
    Bi = T((Uf, Li) => {
      "use strict";
      h();
      var Da = /(\d{1,})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(\.\d{1,})?.*?( BC)?$/, Qa = /^(\d{1,})-(\d{2})-(\d{2})( BC)?$/, qa = /([Z+-])(\d{2})?:?(\d{2})?:?(\d{2})?/, Na = /^-?infinity$/;
      Li.exports = a(function(e) {
        if (Na.test(e)) return Number(e.replace("i", "I"));
        var t = Da.exec(e);
        if (!t) return Wa(
          e
        ) || null;
        var n = !!t[8], i = parseInt(t[1], 10);
        n && (i = Ri(i));
        var s = parseInt(t[2], 10) - 1, o = t[3], u = parseInt(
          t[4],
          10
        ), c2 = parseInt(t[5], 10), l = parseInt(t[6], 10), f2 = t[7];
        f2 = f2 ? 1e3 * parseFloat(f2) : 0;
        var m, g = Ha(e);
        return g != null ? (m = new Date(Date.UTC(i, s, o, u, c2, l, f2)), nr(i) && m.setUTCFullYear(i), g !== 0 && m.setTime(m.getTime() - g)) : (m = new Date(i, s, o, u, c2, l, f2), nr(i) && m.setFullYear(i)), m;
      }, "parseDate");
      function Wa(r) {
        var e = Qa.exec(r);
        if (e) {
          var t = parseInt(e[1], 10), n = !!e[4];
          n && (t = Ri(t));
          var i = parseInt(e[2], 10) - 1, s = e[3], o = new Date(t, i, s);
          return nr(
            t
          ) && o.setFullYear(t), o;
        }
      }
      a(Wa, "getDate");
      function Ha(r) {
        if (r.endsWith("+00")) return 0;
        var e = qa.exec(r.split(" ")[1]);
        if (e) {
          var t = e[1];
          if (t === "Z") return 0;
          var n = t === "-" ? -1 : 1, i = parseInt(e[2], 10) * 3600 + parseInt(
            e[3] || 0,
            10
          ) * 60 + parseInt(e[4] || 0, 10);
          return i * n * 1e3;
        }
      }
      a(Ha, "timeZoneOffset");
      function Ri(r) {
        return -(r - 1);
      }
      a(Ri, "bcYearToNegativeYear");
      function nr(r) {
        return r >= 0 && r < 100;
      }
      a(nr, "is0To99");
    });
    Mi = T((qf, Fi) => {
      h();
      Fi.exports = $a;
      var ja = Object.prototype.hasOwnProperty;
      function $a(r) {
        for (var e = 1; e < arguments.length; e++) {
          var t = arguments[e];
          for (var n in t) ja.call(t, n) && (r[n] = t[n]);
        }
        return r;
      }
      a($a, "extend");
    });
    Ui = T((Hf, Oi) => {
      "use strict";
      h();
      var Ga = Mi();
      Oi.exports = Me;
      function Me(r) {
        if (!(this instanceof Me))
          return new Me(r);
        Ga(this, iu(r));
      }
      a(Me, "PostgresInterval");
      var Ka = [
        "seconds",
        "minutes",
        "hours",
        "days",
        "months",
        "years"
      ];
      Me.prototype.toPostgres = function() {
        var r = Ka.filter(this.hasOwnProperty, this);
        return this.milliseconds && r.indexOf("seconds") < 0 && r.push("seconds"), r.length === 0 ? "0" : r.map(function(e) {
          var t = this[e] || 0;
          return e === "seconds" && this.milliseconds && (t = (t + this.milliseconds / 1e3).toFixed(6).replace(
            /\.?0+$/,
            ""
          )), t + " " + e;
        }, this).join(" ");
      };
      var Va = { years: "Y", months: "M", days: "D", hours: "H", minutes: "M", seconds: "S" }, za = ["years", "months", "days"], Ya = ["hours", "minutes", "seconds"];
      Me.prototype.toISOString = Me.prototype.toISO = function() {
        var r = za.map(t, this).join(""), e = Ya.map(t, this).join("");
        return "P" + r + "T" + e;
        function t(n) {
          var i = this[n] || 0;
          return n === "seconds" && this.milliseconds && (i = (i + this.milliseconds / 1e3).toFixed(6).replace(
            /0+$/,
            ""
          )), i + Va[n];
        }
      };
      var ir = "([+-]?\\d+)", Za = ir + "\\s+years?", Ja = ir + "\\s+mons?", Xa = ir + "\\s+days?", eu = "([+-])?([\\d]*):(\\d\\d):(\\d\\d)\\.?(\\d{1,6})?", tu = new RegExp([Za, Ja, Xa, eu].map(function(r) {
        return "(" + r + ")?";
      }).join("\\s*")), ki = { years: 2, months: 4, days: 6, hours: 9, minutes: 10, seconds: 11, milliseconds: 12 }, ru = ["hours", "minutes", "seconds", "milliseconds"];
      function nu(r) {
        var e = r + "000000".slice(r.length);
        return parseInt(
          e,
          10
        ) / 1e3;
      }
      a(nu, "parseMilliseconds");
      function iu(r) {
        if (!r) return {};
        var e = tu.exec(r), t = e[8] === "-";
        return Object.keys(ki).reduce(function(n, i) {
          var s = ki[i], o = e[s];
          return !o || (o = i === "milliseconds" ? nu(o) : parseInt(o, 10), !o) || (t && ~ru.indexOf(i) && (o *= -1), n[i] = o), n;
        }, {});
      }
      a(iu, "parse");
    });
    qi = T((Gf, Qi) => {
      "use strict";
      h();
      var Di = d.from || d;
      Qi.exports = a(function(e) {
        if (/^\\x/.test(e)) return Di(
          e.substr(2),
          "hex"
        );
        for (var t = "", n = 0; n < e.length; ) if (e[n] !== "\\") t += e[n], ++n;
        else if (/[0-7]{3}/.test(e.substr(n + 1, 3))) t += String.fromCharCode(parseInt(e.substr(n + 1, 3), 8)), n += 4;
        else {
          for (var i = 1; n + i < e.length && e[n + i] === "\\"; ) i++;
          for (var s = 0; s < Math.floor(i / 2); ++s) t += "\\";
          n += Math.floor(i / 2) * 2;
        }
        return Di(t, "binary");
      }, "parseBytea");
    });
    Ki = T((zf, Gi) => {
      h();
      var Ke = tr(), Ve = rr(), Et = Bi(), Wi = Ui(), Hi = qi();
      function At(r) {
        return a(function(t) {
          return t === null ? t : r(t);
        }, "nullAllowed");
      }
      a(At, "allowNull");
      function ji(r) {
        return r === null ? r : r === "TRUE" || r === "t" || r === "true" || r === "y" || r === "yes" || r === "on" || r === "1";
      }
      a(ji, "parseBool");
      function su(r) {
        return r ? Ke.parse(r, ji) : null;
      }
      a(su, "parseBoolArray");
      function ou(r) {
        return parseInt(r, 10);
      }
      a(ou, "parseBaseTenInt");
      function sr(r) {
        return r ? Ke.parse(r, At(ou)) : null;
      }
      a(sr, "parseIntegerArray");
      function au(r) {
        return r ? Ke.parse(r, At(function(e) {
          return $i(e).trim();
        })) : null;
      }
      a(au, "parseBigIntegerArray");
      var uu = a(function(r) {
        if (!r) return null;
        var e = Ve.create(r, function(t) {
          return t !== null && (t = cr(t)), t;
        });
        return e.parse();
      }, "parsePointArray"), or = a(function(r) {
        if (!r) return null;
        var e = Ve.create(r, function(t) {
          return t !== null && (t = parseFloat(t)), t;
        });
        return e.parse();
      }, "parseFloatArray"), ee = a(function(r) {
        if (!r) return null;
        var e = Ve.create(r);
        return e.parse();
      }, "parseStringArray"), ar = a(function(r) {
        if (!r) return null;
        var e = Ve.create(
          r,
          function(t) {
            return t !== null && (t = Et(t)), t;
          }
        );
        return e.parse();
      }, "parseDateArray"), cu = a(function(r) {
        if (!r)
          return null;
        var e = Ve.create(r, function(t) {
          return t !== null && (t = Wi(t)), t;
        });
        return e.parse();
      }, "parseIntervalArray"), lu = a(function(r) {
        return r ? Ke.parse(r, At(Hi)) : null;
      }, "parseByteAArray"), ur = a(function(r) {
        return parseInt(r, 10);
      }, "parseInteger"), $i = a(function(r) {
        var e = String(r);
        return /^\d+$/.test(e) ? e : r;
      }, "parseBigInteger"), Ni = a(function(r) {
        return r ? Ke.parse(r, At(JSON.parse)) : null;
      }, "parseJsonArray"), cr = a(
        function(r) {
          return r[0] !== "(" ? null : (r = r.substring(1, r.length - 1).split(","), { x: parseFloat(r[0]), y: parseFloat(
            r[1]
          ) });
        },
        "parsePoint"
      ), fu = a(function(r) {
        if (r[0] !== "<" && r[1] !== "(") return null;
        for (var e = "(", t = "", n = false, i = 2; i < r.length - 1; i++) {
          if (n || (e += r[i]), r[i] === ")") {
            n = true;
            continue;
          } else if (!n) continue;
          r[i] !== "," && (t += r[i]);
        }
        var s = cr(e);
        return s.radius = parseFloat(t), s;
      }, "parseCircle"), hu = a(function(r) {
        r(20, $i), r(21, ur), r(23, ur), r(26, ur), r(700, parseFloat), r(701, parseFloat), r(16, ji), r(1082, Et), r(1114, Et), r(1184, Et), r(
          600,
          cr
        ), r(651, ee), r(718, fu), r(1e3, su), r(1001, lu), r(1005, sr), r(1007, sr), r(1028, sr), r(1016, au), r(1017, uu), r(1021, or), r(1022, or), r(1231, or), r(1014, ee), r(1015, ee), r(1008, ee), r(1009, ee), r(1040, ee), r(1041, ee), r(
          1115,
          ar
        ), r(1182, ar), r(1185, ar), r(1186, Wi), r(1187, cu), r(17, Hi), r(114, JSON.parse.bind(JSON)), r(3802, JSON.parse.bind(JSON)), r(199, Ni), r(3807, Ni), r(3907, ee), r(2951, ee), r(791, ee), r(1183, ee), r(1270, ee);
      }, "init");
      Gi.exports = { init: hu };
    });
    zi = T((Jf, Vi) => {
      "use strict";
      h();
      var z = 1e6;
      function pu(r) {
        var e = r.readInt32BE(0), t = r.readUInt32BE(
          4
        ), n = "";
        e < 0 && (e = ~e + (t === 0), t = ~t + 1 >>> 0, n = "-");
        var i = "", s, o, u, c2, l, f2;
        {
          if (s = e % z, e = e / z >>> 0, o = 4294967296 * s + t, t = o / z >>> 0, u = "" + (o - z * t), t === 0 && e === 0) return n + u + i;
          for (c2 = "", l = 6 - u.length, f2 = 0; f2 < l; f2++) c2 += "0";
          i = c2 + u + i;
        }
        {
          if (s = e % z, e = e / z >>> 0, o = 4294967296 * s + t, t = o / z >>> 0, u = "" + (o - z * t), t === 0 && e === 0) return n + u + i;
          for (c2 = "", l = 6 - u.length, f2 = 0; f2 < l; f2++) c2 += "0";
          i = c2 + u + i;
        }
        {
          if (s = e % z, e = e / z >>> 0, o = 4294967296 * s + t, t = o / z >>> 0, u = "" + (o - z * t), t === 0 && e === 0) return n + u + i;
          for (c2 = "", l = 6 - u.length, f2 = 0; f2 < l; f2++) c2 += "0";
          i = c2 + u + i;
        }
        return s = e % z, o = 4294967296 * s + t, u = "" + o % z, n + u + i;
      }
      a(pu, "readInt8");
      Vi.exports = pu;
    });
    es = T((th, Xi) => {
      h();
      var du = zi(), B2 = a(function(r, e, t, n, i) {
        t = t || 0, n = n || false, i = i || function(w, S3, k) {
          return w * Math.pow(2, k) + S3;
        };
        var s = t >> 3, o = a(function(w) {
          return n ? ~w & 255 : w;
        }, "inv"), u = 255, c2 = 8 - t % 8;
        e < c2 && (u = 255 << 8 - e & 255, c2 = e), t && (u = u >> t % 8);
        var l = 0;
        t % 8 + e >= 8 && (l = i(0, o(r[s]) & u, c2));
        for (var f2 = e + t >> 3, m = s + 1; m < f2; m++) l = i(l, o(
          r[m]
        ), 8);
        var g = (e + t) % 8;
        return g > 0 && (l = i(l, o(r[f2]) >> 8 - g, g)), l;
      }, "parseBits"), Ji = a(function(r, e, t) {
        var n = Math.pow(2, t - 1) - 1, i = B2(r, 1), s = B2(r, t, 1);
        if (s === 0) return 0;
        var o = 1, u = a(function(l, f2, m) {
          l === 0 && (l = 1);
          for (var g = 1; g <= m; g++) o /= 2, (f2 & 1 << m - g) > 0 && (l += o);
          return l;
        }, "parsePrecisionBits"), c2 = B2(r, e, t + 1, false, u);
        return s == Math.pow(
          2,
          t + 1
        ) - 1 ? c2 === 0 ? i === 0 ? 1 / 0 : -1 / 0 : NaN : (i === 0 ? 1 : -1) * Math.pow(2, s - n) * c2;
      }, "parseFloatFromBits"), yu = a(function(r) {
        return B2(r, 1) == 1 ? -1 * (B2(r, 15, 1, true) + 1) : B2(r, 15, 1);
      }, "parseInt16"), Yi = a(function(r) {
        return B2(r, 1) == 1 ? -1 * (B2(
          r,
          31,
          1,
          true
        ) + 1) : B2(r, 31, 1);
      }, "parseInt32"), mu = a(function(r) {
        return Ji(r, 23, 8);
      }, "parseFloat32"), gu = a(function(r) {
        return Ji(r, 52, 11);
      }, "parseFloat64"), wu = a(function(r) {
        var e = B2(r, 16, 32);
        if (e == 49152) return NaN;
        for (var t = Math.pow(1e4, B2(r, 16, 16)), n = 0, i = [], s = B2(r, 16), o = 0; o < s; o++) n += B2(r, 16, 64 + 16 * o) * t, t /= 1e4;
        var u = Math.pow(10, B2(
          r,
          16,
          48
        ));
        return (e === 0 ? 1 : -1) * Math.round(n * u) / u;
      }, "parseNumeric"), Zi = a(function(r, e) {
        var t = B2(e, 1), n = B2(
          e,
          63,
          1
        ), i = new Date((t === 0 ? 1 : -1) * n / 1e3 + 9466848e5);
        return r || i.setTime(i.getTime() + i.getTimezoneOffset() * 6e4), i.usec = n % 1e3, i.getMicroSeconds = function() {
          return this.usec;
        }, i.setMicroSeconds = function(s) {
          this.usec = s;
        }, i.getUTCMicroSeconds = function() {
          return this.usec;
        }, i;
      }, "parseDate"), ze = a(
        function(r) {
          for (var e = B2(
            r,
            32
          ), t = B2(r, 32, 32), n = B2(r, 32, 64), i = 96, s = [], o = 0; o < e; o++) s[o] = B2(r, 32, i), i += 32, i += 32;
          var u = a(function(l) {
            var f2 = B2(r, 32, i);
            if (i += 32, f2 == 4294967295) return null;
            var m;
            if (l == 23 || l == 20) return m = B2(r, f2 * 8, i), i += f2 * 8, m;
            if (l == 25) return m = r.toString(this.encoding, i >> 3, (i += f2 << 3) >> 3), m;
            console.log("ERROR: ElementType not implemented: " + l);
          }, "parseElement"), c2 = a(function(l, f2) {
            var m = [], g;
            if (l.length > 1) {
              var w = l.shift();
              for (g = 0; g < w; g++) m[g] = c2(l, f2);
              l.unshift(w);
            } else for (g = 0; g < l[0]; g++) m[g] = u(f2);
            return m;
          }, "parse");
          return c2(s, n);
        },
        "parseArray"
      ), bu = a(function(r) {
        return r.toString("utf8");
      }, "parseText"), xu = a(function(r) {
        return r === null ? null : B2(r, 8) > 0;
      }, "parseBool"), vu = a(function(r) {
        r(20, du), r(21, yu), r(23, Yi), r(26, Yi), r(1700, wu), r(700, mu), r(701, gu), r(16, xu), r(1114, Zi.bind(null, false)), r(1184, Zi.bind(null, true)), r(1e3, ze), r(1007, ze), r(1016, ze), r(1008, ze), r(1009, ze), r(25, bu);
      }, "init");
      Xi.exports = { init: vu };
    });
    rs = T((ih, ts) => {
      h();
      ts.exports = {
        BOOL: 16,
        BYTEA: 17,
        CHAR: 18,
        INT8: 20,
        INT2: 21,
        INT4: 23,
        REGPROC: 24,
        TEXT: 25,
        OID: 26,
        TID: 27,
        XID: 28,
        CID: 29,
        JSON: 114,
        XML: 142,
        PG_NODE_TREE: 194,
        SMGR: 210,
        PATH: 602,
        POLYGON: 604,
        CIDR: 650,
        FLOAT4: 700,
        FLOAT8: 701,
        ABSTIME: 702,
        RELTIME: 703,
        TINTERVAL: 704,
        CIRCLE: 718,
        MACADDR8: 774,
        MONEY: 790,
        MACADDR: 829,
        INET: 869,
        ACLITEM: 1033,
        BPCHAR: 1042,
        VARCHAR: 1043,
        DATE: 1082,
        TIME: 1083,
        TIMESTAMP: 1114,
        TIMESTAMPTZ: 1184,
        INTERVAL: 1186,
        TIMETZ: 1266,
        BIT: 1560,
        VARBIT: 1562,
        NUMERIC: 1700,
        REFCURSOR: 1790,
        REGPROCEDURE: 2202,
        REGOPER: 2203,
        REGOPERATOR: 2204,
        REGCLASS: 2205,
        REGTYPE: 2206,
        UUID: 2950,
        TXID_SNAPSHOT: 2970,
        PG_LSN: 3220,
        PG_NDISTINCT: 3361,
        PG_DEPENDENCIES: 3402,
        TSVECTOR: 3614,
        TSQUERY: 3615,
        GTSVECTOR: 3642,
        REGCONFIG: 3734,
        REGDICTIONARY: 3769,
        JSONB: 3802,
        REGNAMESPACE: 4089,
        REGROLE: 4096
      };
    });
    Je = T((Ze) => {
      h();
      var Su = Ki(), Eu = es(), Au = rr(), Cu = rs();
      Ze.getTypeParser = _u;
      Ze.setTypeParser = Tu;
      Ze.arrayParser = Au;
      Ze.builtins = Cu;
      var Ye = { text: {}, binary: {} };
      function ns(r) {
        return String(r);
      }
      a(ns, "noParse");
      function _u(r, e) {
        return e = e || "text", Ye[e] && Ye[e][r] || ns;
      }
      a(_u, "getTypeParser");
      function Tu(r, e, t) {
        typeof e == "function" && (t = e, e = "text"), Ye[e][r] = t;
      }
      a(Tu, "setTypeParser");
      Su.init(function(r, e) {
        Ye.text[r] = e;
      });
      Eu.init(function(r, e) {
        Ye.binary[r] = e;
      });
    });
    _t = T((ch, is) => {
      "use strict";
      h();
      var Iu = Je();
      function Ct(r) {
        this._types = r || Iu, this.text = {}, this.binary = {};
      }
      a(Ct, "TypeOverrides");
      Ct.prototype.getOverrides = function(r) {
        switch (r) {
          case "text":
            return this.text;
          case "binary":
            return this.binary;
          default:
            return {};
        }
      };
      Ct.prototype.setTypeParser = function(r, e, t) {
        typeof e == "function" && (t = e, e = "text"), this.getOverrides(e)[r] = t;
      };
      Ct.prototype.getTypeParser = function(r, e) {
        return e = e || "text", this.getOverrides(e)[r] || this._types.getTypeParser(r, e);
      };
      is.exports = Ct;
    });
    ss = K(() => {
      "use strict";
      h();
      a(Xe, "sha256");
    });
    os = K(() => {
      "use strict";
      h();
      M = class M2 {
        constructor() {
          E(this, "_dataLength", 0);
          E(this, "_bufferLength", 0);
          E(this, "_state", new Int32Array(4));
          E(this, "_buffer", new ArrayBuffer(68));
          E(this, "_buffer8");
          E(this, "_buffer32");
          this._buffer8 = new Uint8Array(this._buffer, 0, 68), this._buffer32 = new Uint32Array(this._buffer, 0, 17), this.start();
        }
        static hashByteArray(e, t = false) {
          return this.onePassHasher.start().appendByteArray(
            e
          ).end(t);
        }
        static hashStr(e, t = false) {
          return this.onePassHasher.start().appendStr(e).end(t);
        }
        static hashAsciiStr(e, t = false) {
          return this.onePassHasher.start().appendAsciiStr(e).end(t);
        }
        static _hex(e) {
          let t = M2.hexChars, n = M2.hexOut, i, s, o, u;
          for (u = 0; u < 4; u += 1) for (s = u * 8, i = e[u], o = 0; o < 8; o += 2) n[s + 1 + o] = t.charAt(i & 15), i >>>= 4, n[s + 0 + o] = t.charAt(
            i & 15
          ), i >>>= 4;
          return n.join("");
        }
        static _md5cycle(e, t) {
          let n = e[0], i = e[1], s = e[2], o = e[3];
          n += (i & s | ~i & o) + t[0] - 680876936 | 0, n = (n << 7 | n >>> 25) + i | 0, o += (n & i | ~n & s) + t[1] - 389564586 | 0, o = (o << 12 | o >>> 20) + n | 0, s += (o & n | ~o & i) + t[2] + 606105819 | 0, s = (s << 17 | s >>> 15) + o | 0, i += (s & o | ~s & n) + t[3] - 1044525330 | 0, i = (i << 22 | i >>> 10) + s | 0, n += (i & s | ~i & o) + t[4] - 176418897 | 0, n = (n << 7 | n >>> 25) + i | 0, o += (n & i | ~n & s) + t[5] + 1200080426 | 0, o = (o << 12 | o >>> 20) + n | 0, s += (o & n | ~o & i) + t[6] - 1473231341 | 0, s = (s << 17 | s >>> 15) + o | 0, i += (s & o | ~s & n) + t[7] - 45705983 | 0, i = (i << 22 | i >>> 10) + s | 0, n += (i & s | ~i & o) + t[8] + 1770035416 | 0, n = (n << 7 | n >>> 25) + i | 0, o += (n & i | ~n & s) + t[9] - 1958414417 | 0, o = (o << 12 | o >>> 20) + n | 0, s += (o & n | ~o & i) + t[10] - 42063 | 0, s = (s << 17 | s >>> 15) + o | 0, i += (s & o | ~s & n) + t[11] - 1990404162 | 0, i = (i << 22 | i >>> 10) + s | 0, n += (i & s | ~i & o) + t[12] + 1804603682 | 0, n = (n << 7 | n >>> 25) + i | 0, o += (n & i | ~n & s) + t[13] - 40341101 | 0, o = (o << 12 | o >>> 20) + n | 0, s += (o & n | ~o & i) + t[14] - 1502002290 | 0, s = (s << 17 | s >>> 15) + o | 0, i += (s & o | ~s & n) + t[15] + 1236535329 | 0, i = (i << 22 | i >>> 10) + s | 0, n += (i & o | s & ~o) + t[1] - 165796510 | 0, n = (n << 5 | n >>> 27) + i | 0, o += (n & s | i & ~s) + t[6] - 1069501632 | 0, o = (o << 9 | o >>> 23) + n | 0, s += (o & i | n & ~i) + t[11] + 643717713 | 0, s = (s << 14 | s >>> 18) + o | 0, i += (s & n | o & ~n) + t[0] - 373897302 | 0, i = (i << 20 | i >>> 12) + s | 0, n += (i & o | s & ~o) + t[5] - 701558691 | 0, n = (n << 5 | n >>> 27) + i | 0, o += (n & s | i & ~s) + t[10] + 38016083 | 0, o = (o << 9 | o >>> 23) + n | 0, s += (o & i | n & ~i) + t[15] - 660478335 | 0, s = (s << 14 | s >>> 18) + o | 0, i += (s & n | o & ~n) + t[4] - 405537848 | 0, i = (i << 20 | i >>> 12) + s | 0, n += (i & o | s & ~o) + t[9] + 568446438 | 0, n = (n << 5 | n >>> 27) + i | 0, o += (n & s | i & ~s) + t[14] - 1019803690 | 0, o = (o << 9 | o >>> 23) + n | 0, s += (o & i | n & ~i) + t[3] - 187363961 | 0, s = (s << 14 | s >>> 18) + o | 0, i += (s & n | o & ~n) + t[8] + 1163531501 | 0, i = (i << 20 | i >>> 12) + s | 0, n += (i & o | s & ~o) + t[13] - 1444681467 | 0, n = (n << 5 | n >>> 27) + i | 0, o += (n & s | i & ~s) + t[2] - 51403784 | 0, o = (o << 9 | o >>> 23) + n | 0, s += (o & i | n & ~i) + t[7] + 1735328473 | 0, s = (s << 14 | s >>> 18) + o | 0, i += (s & n | o & ~n) + t[12] - 1926607734 | 0, i = (i << 20 | i >>> 12) + s | 0, n += (i ^ s ^ o) + t[5] - 378558 | 0, n = (n << 4 | n >>> 28) + i | 0, o += (n ^ i ^ s) + t[8] - 2022574463 | 0, o = (o << 11 | o >>> 21) + n | 0, s += (o ^ n ^ i) + t[11] + 1839030562 | 0, s = (s << 16 | s >>> 16) + o | 0, i += (s ^ o ^ n) + t[14] - 35309556 | 0, i = (i << 23 | i >>> 9) + s | 0, n += (i ^ s ^ o) + t[1] - 1530992060 | 0, n = (n << 4 | n >>> 28) + i | 0, o += (n ^ i ^ s) + t[4] + 1272893353 | 0, o = (o << 11 | o >>> 21) + n | 0, s += (o ^ n ^ i) + t[7] - 155497632 | 0, s = (s << 16 | s >>> 16) + o | 0, i += (s ^ o ^ n) + t[10] - 1094730640 | 0, i = (i << 23 | i >>> 9) + s | 0, n += (i ^ s ^ o) + t[13] + 681279174 | 0, n = (n << 4 | n >>> 28) + i | 0, o += (n ^ i ^ s) + t[0] - 358537222 | 0, o = (o << 11 | o >>> 21) + n | 0, s += (o ^ n ^ i) + t[3] - 722521979 | 0, s = (s << 16 | s >>> 16) + o | 0, i += (s ^ o ^ n) + t[6] + 76029189 | 0, i = (i << 23 | i >>> 9) + s | 0, n += (i ^ s ^ o) + t[9] - 640364487 | 0, n = (n << 4 | n >>> 28) + i | 0, o += (n ^ i ^ s) + t[12] - 421815835 | 0, o = (o << 11 | o >>> 21) + n | 0, s += (o ^ n ^ i) + t[15] + 530742520 | 0, s = (s << 16 | s >>> 16) + o | 0, i += (s ^ o ^ n) + t[2] - 995338651 | 0, i = (i << 23 | i >>> 9) + s | 0, n += (s ^ (i | ~o)) + t[0] - 198630844 | 0, n = (n << 6 | n >>> 26) + i | 0, o += (i ^ (n | ~s)) + t[7] + 1126891415 | 0, o = (o << 10 | o >>> 22) + n | 0, s += (n ^ (o | ~i)) + t[14] - 1416354905 | 0, s = (s << 15 | s >>> 17) + o | 0, i += (o ^ (s | ~n)) + t[5] - 57434055 | 0, i = (i << 21 | i >>> 11) + s | 0, n += (s ^ (i | ~o)) + t[12] + 1700485571 | 0, n = (n << 6 | n >>> 26) + i | 0, o += (i ^ (n | ~s)) + t[3] - 1894986606 | 0, o = (o << 10 | o >>> 22) + n | 0, s += (n ^ (o | ~i)) + t[10] - 1051523 | 0, s = (s << 15 | s >>> 17) + o | 0, i += (o ^ (s | ~n)) + t[1] - 2054922799 | 0, i = (i << 21 | i >>> 11) + s | 0, n += (s ^ (i | ~o)) + t[8] + 1873313359 | 0, n = (n << 6 | n >>> 26) + i | 0, o += (i ^ (n | ~s)) + t[15] - 30611744 | 0, o = (o << 10 | o >>> 22) + n | 0, s += (n ^ (o | ~i)) + t[6] - 1560198380 | 0, s = (s << 15 | s >>> 17) + o | 0, i += (o ^ (s | ~n)) + t[13] + 1309151649 | 0, i = (i << 21 | i >>> 11) + s | 0, n += (s ^ (i | ~o)) + t[4] - 145523070 | 0, n = (n << 6 | n >>> 26) + i | 0, o += (i ^ (n | ~s)) + t[11] - 1120210379 | 0, o = (o << 10 | o >>> 22) + n | 0, s += (n ^ (o | ~i)) + t[2] + 718787259 | 0, s = (s << 15 | s >>> 17) + o | 0, i += (o ^ (s | ~n)) + t[9] - 343485551 | 0, i = (i << 21 | i >>> 11) + s | 0, e[0] = n + e[0] | 0, e[1] = i + e[1] | 0, e[2] = s + e[2] | 0, e[3] = o + e[3] | 0;
        }
        start() {
          return this._dataLength = 0, this._bufferLength = 0, this._state.set(M2.stateIdentity), this;
        }
        appendStr(e) {
          let t = this._buffer8, n = this._buffer32, i = this._bufferLength, s, o;
          for (o = 0; o < e.length; o += 1) {
            if (s = e.charCodeAt(o), s < 128) t[i++] = s;
            else if (s < 2048) t[i++] = (s >>> 6) + 192, t[i++] = s & 63 | 128;
            else if (s < 55296 || s > 56319) t[i++] = (s >>> 12) + 224, t[i++] = s >>> 6 & 63 | 128, t[i++] = s & 63 | 128;
            else {
              if (s = (s - 55296) * 1024 + (e.charCodeAt(++o) - 56320) + 65536, s > 1114111) throw new Error(
                "Unicode standard supports code points up to U+10FFFF"
              );
              t[i++] = (s >>> 18) + 240, t[i++] = s >>> 12 & 63 | 128, t[i++] = s >>> 6 & 63 | 128, t[i++] = s & 63 | 128;
            }
            i >= 64 && (this._dataLength += 64, M2._md5cycle(this._state, n), i -= 64, n[0] = n[16]);
          }
          return this._bufferLength = i, this;
        }
        appendAsciiStr(e) {
          let t = this._buffer8, n = this._buffer32, i = this._bufferLength, s, o = 0;
          for (; ; ) {
            for (s = Math.min(e.length - o, 64 - i); s--; ) t[i++] = e.charCodeAt(o++);
            if (i < 64) break;
            this._dataLength += 64, M2._md5cycle(this._state, n), i = 0;
          }
          return this._bufferLength = i, this;
        }
        appendByteArray(e) {
          let t = this._buffer8, n = this._buffer32, i = this._bufferLength, s, o = 0;
          for (; ; ) {
            for (s = Math.min(e.length - o, 64 - i); s--; ) t[i++] = e[o++];
            if (i < 64) break;
            this._dataLength += 64, M2._md5cycle(this._state, n), i = 0;
          }
          return this._bufferLength = i, this;
        }
        getState() {
          let e = this._state;
          return { buffer: String.fromCharCode.apply(null, Array.from(this._buffer8)), buflen: this._bufferLength, length: this._dataLength, state: [e[0], e[1], e[2], e[3]] };
        }
        setState(e) {
          let t = e.buffer, n = e.state, i = this._state, s;
          for (this._dataLength = e.length, this._bufferLength = e.buflen, i[0] = n[0], i[1] = n[1], i[2] = n[2], i[3] = n[3], s = 0; s < t.length; s += 1) this._buffer8[s] = t.charCodeAt(s);
        }
        end(e = false) {
          let t = this._bufferLength, n = this._buffer8, i = this._buffer32, s = (t >> 2) + 1;
          this._dataLength += t;
          let o = this._dataLength * 8;
          if (n[t] = 128, n[t + 1] = n[t + 2] = n[t + 3] = 0, i.set(M2.buffer32Identity.subarray(s), s), t > 55 && (M2._md5cycle(this._state, i), i.set(M2.buffer32Identity)), o <= 4294967295) i[14] = o;
          else {
            let u = o.toString(16).match(/(.*?)(.{0,8})$/);
            if (u === null) return;
            let c2 = parseInt(
              u[2],
              16
            ), l = parseInt(u[1], 16) || 0;
            i[14] = c2, i[15] = l;
          }
          return M2._md5cycle(this._state, i), e ? this._state : M2._hex(
            this._state
          );
        }
      };
      a(M, "Md5"), E(M, "stateIdentity", new Int32Array([1732584193, -271733879, -1732584194, 271733878])), E(M, "buffer32Identity", new Int32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), E(M, "hexChars", "0123456789abcdef"), E(M, "hexOut", []), E(M, "onePassHasher", new M());
      et = M;
    });
    lr = {};
    se(lr, { createHash: () => Ru, createHmac: () => Lu, randomBytes: () => Pu });
    fr = K(() => {
      "use strict";
      h();
      ss();
      os();
      a(Pu, "randomBytes");
      a(Ru, "createHash");
      a(Lu, "createHmac");
    });
    tt = T((Sh, hr) => {
      "use strict";
      h();
      hr.exports = {
        host: "localhost",
        user: y.platform === "win32" ? y.env.USERNAME : y.env.USER,
        database: void 0,
        password: null,
        connectionString: void 0,
        port: 5432,
        rows: 0,
        binary: false,
        max: 10,
        idleTimeoutMillis: 3e4,
        client_encoding: "",
        ssl: false,
        application_name: void 0,
        fallback_application_name: void 0,
        options: void 0,
        parseInputDatesAsUTC: false,
        statement_timeout: false,
        lock_timeout: false,
        idle_in_transaction_session_timeout: false,
        query_timeout: false,
        connect_timeout: 0,
        keepalives: 1,
        keepalives_idle: 0
      };
      var ke = Je(), Bu = ke.getTypeParser(20, "text"), Fu = ke.getTypeParser(
        1016,
        "text"
      );
      hr.exports.__defineSetter__("parseInt8", function(r) {
        ke.setTypeParser(20, "text", r ? ke.getTypeParser(
          23,
          "text"
        ) : Bu), ke.setTypeParser(1016, "text", r ? ke.getTypeParser(1007, "text") : Fu);
      });
    });
    rt = T((Ah, us) => {
      "use strict";
      h();
      var Mu = (fr(), O(lr)), ku = tt();
      function Ou(r) {
        var e = r.replace(
          /\\/g,
          "\\\\"
        ).replace(/"/g, '\\"');
        return '"' + e + '"';
      }
      a(Ou, "escapeElement");
      function as(r) {
        for (var e = "{", t = 0; t < r.length; t++) t > 0 && (e = e + ","), r[t] === null || typeof r[t] > "u" ? e = e + "NULL" : Array.isArray(r[t]) ? e = e + as(r[t]) : r[t] instanceof d ? e += "\\\\x" + r[t].toString("hex") : e += Ou(Tt(r[t]));
        return e = e + "}", e;
      }
      a(as, "arrayString");
      var Tt = a(function(r, e) {
        if (r == null) return null;
        if (r instanceof d) return r;
        if (ArrayBuffer.isView(r)) {
          var t = d.from(r.buffer, r.byteOffset, r.byteLength);
          return t.length === r.byteLength ? t : t.slice(r.byteOffset, r.byteOffset + r.byteLength);
        }
        return r instanceof Date ? ku.parseInputDatesAsUTC ? Qu(r) : Du(r) : Array.isArray(r) ? as(r) : typeof r == "object" ? Uu(r, e) : r.toString();
      }, "prepareValue");
      function Uu(r, e) {
        if (r && typeof r.toPostgres == "function") {
          if (e = e || [], e.indexOf(r) !== -1) throw new Error('circular reference detected while preparing "' + r + '" for query');
          return e.push(r), Tt(r.toPostgres(Tt), e);
        }
        return JSON.stringify(r);
      }
      a(Uu, "prepareObject");
      function W(r, e) {
        for (r = "" + r; r.length < e; ) r = "0" + r;
        return r;
      }
      a(W, "pad");
      function Du(r) {
        var e = -r.getTimezoneOffset(), t = r.getFullYear(), n = t < 1;
        n && (t = Math.abs(t) + 1);
        var i = W(t, 4) + "-" + W(r.getMonth() + 1, 2) + "-" + W(r.getDate(), 2) + "T" + W(
          r.getHours(),
          2
        ) + ":" + W(r.getMinutes(), 2) + ":" + W(r.getSeconds(), 2) + "." + W(r.getMilliseconds(), 3);
        return e < 0 ? (i += "-", e *= -1) : i += "+", i += W(Math.floor(e / 60), 2) + ":" + W(e % 60, 2), n && (i += " BC"), i;
      }
      a(Du, "dateToString");
      function Qu(r) {
        var e = r.getUTCFullYear(), t = e < 1;
        t && (e = Math.abs(e) + 1);
        var n = W(e, 4) + "-" + W(r.getUTCMonth() + 1, 2) + "-" + W(r.getUTCDate(), 2) + "T" + W(r.getUTCHours(), 2) + ":" + W(r.getUTCMinutes(), 2) + ":" + W(r.getUTCSeconds(), 2) + "." + W(
          r.getUTCMilliseconds(),
          3
        );
        return n += "+00:00", t && (n += " BC"), n;
      }
      a(Qu, "dateToStringUTC");
      function qu(r, e, t) {
        return r = typeof r == "string" ? { text: r } : r, e && (typeof e == "function" ? r.callback = e : r.values = e), t && (r.callback = t), r;
      }
      a(qu, "normalizeQueryConfig");
      var pr = a(function(r) {
        return Mu.createHash("md5").update(r, "utf-8").digest("hex");
      }, "md5"), Nu = a(
        function(r, e, t) {
          var n = pr(e + r), i = pr(d.concat([d.from(n), t]));
          return "md5" + i;
        },
        "postgresMd5PasswordHash"
      );
      us.exports = {
        prepareValue: a(function(e) {
          return Tt(e);
        }, "prepareValueWrapper"),
        normalizeQueryConfig: qu,
        postgresMd5PasswordHash: Nu,
        md5: pr
      };
    });
    nt = {};
    se(nt, { default: () => ju });
    it = K(() => {
      "use strict";
      h();
      ju = {};
    });
    xs = T((qh, bs) => {
      "use strict";
      h();
      var dr = (fr(), O(lr));
      function $u(r) {
        if (r.indexOf("SCRAM-SHA-256") === -1) throw new Error("SASL: Only mechanism SCRAM-SHA-256 is currently supported");
        let e = dr.randomBytes(
          18
        ).toString("base64");
        return { mechanism: "SCRAM-SHA-256", clientNonce: e, response: "n,,n=*,r=" + e, message: "SASLInitialResponse" };
      }
      a($u, "startSession");
      function Gu(r, e, t) {
        if (r.message !== "SASLInitialResponse") throw new Error(
          "SASL: Last message was not SASLInitialResponse"
        );
        if (typeof e != "string") throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string");
        if (typeof t != "string") throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: serverData must be a string");
        let n = zu(t);
        if (n.nonce.startsWith(r.clientNonce)) {
          if (n.nonce.length === r.clientNonce.length) throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: server nonce is too short");
        } else throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: server nonce does not start with client nonce");
        var i = d.from(n.salt, "base64"), s = Ju(e, i, n.iteration), o = Oe(s, "Client Key"), u = Zu(
          o
        ), c2 = "n=*,r=" + r.clientNonce, l = "r=" + n.nonce + ",s=" + n.salt + ",i=" + n.iteration, f2 = "c=biws,r=" + n.nonce, m = c2 + "," + l + "," + f2, g = Oe(u, m), w = ws(o, g), S3 = w.toString("base64"), k = Oe(s, "Server Key"), Q2 = Oe(k, m);
        r.message = "SASLResponse", r.serverSignature = Q2.toString("base64"), r.response = f2 + ",p=" + S3;
      }
      a(Gu, "continueSession");
      function Ku(r, e) {
        if (r.message !== "SASLResponse") throw new Error("SASL: Last message was not SASLResponse");
        if (typeof e != "string") throw new Error("SASL: SCRAM-SERVER-FINAL-MESSAGE: serverData must be a string");
        let { serverSignature: t } = Yu(
          e
        );
        if (t !== r.serverSignature) throw new Error("SASL: SCRAM-SERVER-FINAL-MESSAGE: server signature does not match");
      }
      a(Ku, "finalizeSession");
      function Vu(r) {
        if (typeof r != "string") throw new TypeError("SASL: text must be a string");
        return r.split("").map((e, t) => r.charCodeAt(t)).every((e) => e >= 33 && e <= 43 || e >= 45 && e <= 126);
      }
      a(Vu, "isPrintableChars");
      function ms(r) {
        return /^(?:[a-zA-Z0-9+/]{4})*(?:[a-zA-Z0-9+/]{2}==|[a-zA-Z0-9+/]{3}=)?$/.test(r);
      }
      a(ms, "isBase64");
      function gs(r) {
        if (typeof r != "string") throw new TypeError("SASL: attribute pairs text must be a string");
        return new Map(r.split(",").map((e) => {
          if (!/^.=/.test(e)) throw new Error("SASL: Invalid attribute pair entry");
          let t = e[0], n = e.substring(2);
          return [t, n];
        }));
      }
      a(gs, "parseAttributePairs");
      function zu(r) {
        let e = gs(r), t = e.get("r");
        if (t) {
          if (!Vu(t)) throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: nonce must only contain printable characters");
        } else throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: nonce missing");
        let n = e.get("s");
        if (n) {
          if (!ms(n)) throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: salt must be base64");
        } else throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: salt missing");
        let i = e.get("i");
        if (i) {
          if (!/^[1-9][0-9]*$/.test(i)) throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: invalid iteration count");
        } else throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: iteration missing");
        let s = parseInt(i, 10);
        return { nonce: t, salt: n, iteration: s };
      }
      a(zu, "parseServerFirstMessage");
      function Yu(r) {
        let t = gs(r).get("v");
        if (t) {
          if (!ms(t)) throw new Error("SASL: SCRAM-SERVER-FINAL-MESSAGE: server signature must be base64");
        } else throw new Error("SASL: SCRAM-SERVER-FINAL-MESSAGE: server signature is missing");
        return { serverSignature: t };
      }
      a(Yu, "parseServerFinalMessage");
      function ws(r, e) {
        if (!d.isBuffer(r)) throw new TypeError("first argument must be a Buffer");
        if (!d.isBuffer(e)) throw new TypeError(
          "second argument must be a Buffer"
        );
        if (r.length !== e.length) throw new Error("Buffer lengths must match");
        if (r.length === 0) throw new Error("Buffers cannot be empty");
        return d.from(r.map((t, n) => r[n] ^ e[n]));
      }
      a(ws, "xorBuffers");
      function Zu(r) {
        return dr.createHash("sha256").update(r).digest();
      }
      a(Zu, "sha256");
      function Oe(r, e) {
        return dr.createHmac("sha256", r).update(e).digest();
      }
      a(Oe, "hmacSha256");
      function Ju(r, e, t) {
        for (var n = Oe(
          r,
          d.concat([e, d.from([0, 0, 0, 1])])
        ), i = n, s = 0; s < t - 1; s++) n = Oe(r, n), i = ws(i, n);
        return i;
      }
      a(Ju, "Hi");
      bs.exports = { startSession: $u, continueSession: Gu, finalizeSession: Ku };
    });
    yr = {};
    se(yr, { join: () => Xu });
    mr = K(() => {
      "use strict";
      h();
      a(
        Xu,
        "join"
      );
    });
    gr = {};
    se(gr, { stat: () => ec });
    wr = K(() => {
      "use strict";
      h();
      a(ec, "stat");
    });
    br = {};
    se(br, { default: () => tc });
    xr = K(() => {
      "use strict";
      h();
      tc = {};
    });
    vs = {};
    se(vs, { StringDecoder: () => vr });
    Ss = K(() => {
      "use strict";
      h();
      Sr = class Sr {
        constructor(e) {
          E(this, "td");
          this.td = new TextDecoder(e);
        }
        write(e) {
          return this.td.decode(e, { stream: true });
        }
        end(e) {
          return this.td.decode(e);
        }
      };
      a(Sr, "StringDecoder");
      vr = Sr;
    });
    _s = T((Yh, Cs) => {
      "use strict";
      h();
      var { Transform: rc } = (xr(), O(br)), { StringDecoder: nc } = (Ss(), O(vs)), Se = /* @__PURE__ */ Symbol(
        "last"
      ), It = /* @__PURE__ */ Symbol("decoder");
      function ic(r, e, t) {
        let n;
        if (this.overflow) {
          if (n = this[It].write(r).split(
            this.matcher
          ), n.length === 1) return t();
          n.shift(), this.overflow = false;
        } else this[Se] += this[It].write(r), n = this[Se].split(this.matcher);
        this[Se] = n.pop();
        for (let i = 0; i < n.length; i++) try {
          As(this, this.mapper(n[i]));
        } catch (s) {
          return t(s);
        }
        if (this.overflow = this[Se].length > this.maxLength, this.overflow && !this.skipOverflow) {
          t(new Error(
            "maximum buffer reached"
          ));
          return;
        }
        t();
      }
      a(ic, "transform");
      function sc(r) {
        if (this[Se] += this[It].end(), this[Se])
          try {
            As(this, this.mapper(this[Se]));
          } catch (e) {
            return r(e);
          }
        r();
      }
      a(sc, "flush");
      function As(r, e) {
        e !== void 0 && r.push(e);
      }
      a(As, "push");
      function Es(r) {
        return r;
      }
      a(Es, "noop");
      function oc(r, e, t) {
        switch (r = r || /\r?\n/, e = e || Es, t = t || {}, arguments.length) {
          case 1:
            typeof r == "function" ? (e = r, r = /\r?\n/) : typeof r == "object" && !(r instanceof RegExp) && !r[Symbol.split] && (t = r, r = /\r?\n/);
            break;
          case 2:
            typeof r == "function" ? (t = e, e = r, r = /\r?\n/) : typeof e == "object" && (t = e, e = Es);
        }
        t = Object.assign({}, t), t.autoDestroy = true, t.transform = ic, t.flush = sc, t.readableObjectMode = true;
        let n = new rc(t);
        return n[Se] = "", n[It] = new nc("utf8"), n.matcher = r, n.mapper = e, n.maxLength = t.maxLength, n.skipOverflow = t.skipOverflow || false, n.overflow = false, n._destroy = function(i, s) {
          this._writableState.errorEmitted = false, s(i);
        }, n;
      }
      a(oc, "split");
      Cs.exports = oc;
    });
    Ps = T((Xh, ye) => {
      "use strict";
      h();
      var Ts = (mr(), O(yr)), ac = (xr(), O(br)).Stream, uc = _s(), Is = (it(), O(nt)), cc = 5432, Pt = y.platform === "win32", st = y.stderr, lc = 56, fc = 7, hc = 61440, pc = 32768;
      function dc2(r) {
        return (r & hc) == pc;
      }
      a(dc2, "isRegFile");
      var Ue = ["host", "port", "database", "user", "password"], Er = Ue.length, yc = Ue[Er - 1];
      function Ar() {
        var r = st instanceof ac && st.writable === true;
        if (r) {
          var e = Array.prototype.slice.call(arguments).concat(`
`);
          st.write(Is.format.apply(Is, e));
        }
      }
      a(Ar, "warn");
      Object.defineProperty(ye.exports, "isWin", { get: a(function() {
        return Pt;
      }, "get"), set: a(function(r) {
        Pt = r;
      }, "set") });
      ye.exports.warnTo = function(r) {
        var e = st;
        return st = r, e;
      };
      ye.exports.getFileName = function(r) {
        var e = r || y.env, t = e.PGPASSFILE || (Pt ? Ts.join(e.APPDATA || "./", "postgresql", "pgpass.conf") : Ts.join(e.HOME || "./", ".pgpass"));
        return t;
      };
      ye.exports.usePgPass = function(r, e) {
        return Object.prototype.hasOwnProperty.call(y.env, "PGPASSWORD") ? false : Pt ? true : (e = e || "<unkn>", dc2(r.mode) ? r.mode & (lc | fc) ? (Ar('WARNING: password file "%s" has group or world access; permissions should be u=rw (0600) or less', e), false) : true : (Ar('WARNING: password file "%s" is not a plain file', e), false));
      };
      var mc = ye.exports.match = function(r, e) {
        return Ue.slice(0, -1).reduce(function(t, n, i) {
          return i == 1 && Number(r[n] || cc) === Number(
            e[n]
          ) ? t && true : t && (e[n] === "*" || e[n] === r[n]);
        }, true);
      };
      ye.exports.getPassword = function(r, e, t) {
        var n, i = e.pipe(
          uc()
        );
        function s(c2) {
          var l = gc(c2);
          l && wc(l) && mc(r, l) && (n = l[yc], i.end());
        }
        a(s, "onLine");
        var o = a(function() {
          e.destroy(), t(n);
        }, "onEnd"), u = a(function(c2) {
          e.destroy(), Ar("WARNING: error on reading file: %s", c2), t(
            void 0
          );
        }, "onErr");
        e.on("error", u), i.on("data", s).on("end", o).on("error", u);
      };
      var gc = ye.exports.parseLine = function(r) {
        if (r.length < 11 || r.match(/^\s+#/)) return null;
        for (var e = "", t = "", n = 0, i = 0, s = 0, o = {}, u = false, c2 = a(
          function(f2, m, g) {
            var w = r.substring(m, g);
            Object.hasOwnProperty.call(y.env, "PGPASS_NO_DEESCAPE") || (w = w.replace(/\\([:\\])/g, "$1")), o[Ue[f2]] = w;
          },
          "addToObj"
        ), l = 0; l < r.length - 1; l += 1) {
          if (e = r.charAt(l + 1), t = r.charAt(
            l
          ), u = n == Er - 1, u) {
            c2(n, i);
            break;
          }
          l >= 0 && e == ":" && t !== "\\" && (c2(n, i, l + 1), i = l + 2, n += 1);
        }
        return o = Object.keys(o).length === Er ? o : null, o;
      }, wc = ye.exports.isValidEntry = function(r) {
        for (var e = { 0: function(o) {
          return o.length > 0;
        }, 1: function(o) {
          return o === "*" ? true : (o = Number(o), isFinite(o) && o > 0 && o < 9007199254740992 && Math.floor(o) === o);
        }, 2: function(o) {
          return o.length > 0;
        }, 3: function(o) {
          return o.length > 0;
        }, 4: function(o) {
          return o.length > 0;
        } }, t = 0; t < Ue.length; t += 1) {
          var n = e[t], i = r[Ue[t]] || "", s = n(i);
          if (!s) return false;
        }
        return true;
      };
    });
    Ls = T((np, Cr) => {
      "use strict";
      h();
      var rp = (mr(), O(yr)), Rs = (wr(), O(gr)), Rt = Ps();
      Cr.exports = function(r, e) {
        var t = Rt.getFileName();
        Rs.stat(t, function(n, i) {
          if (n || !Rt.usePgPass(i, t)) return e(void 0);
          var s = Rs.createReadStream(
            t
          );
          Rt.getPassword(r, s, e);
        });
      };
      Cr.exports.warnTo = Rt.warnTo;
    });
    Bs = {};
    se(Bs, { default: () => bc });
    Fs = K(() => {
      "use strict";
      h();
      bc = {};
    });
    Ms = {};
    se(Ms, { parse: () => xc });
    ks = K(() => {
      "use strict";
      h();
      a(xc, "parse");
    });
    Ir = T((up, Os) => {
      "use strict";
      h();
      var vc = (ks(), O(Ms)), _r = (wr(), O(gr));
      function Tr(r) {
        if (r.charAt(0) === "/") {
          var t = r.split(" ");
          return { host: t[0], database: t[1] };
        }
        var e = vc.parse(/ |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i.test(r) ? encodeURI(r).replace(/\%25(\d\d)/g, "%$1") : r, true), t = e.query;
        for (var n in t) Array.isArray(t[n]) && (t[n] = t[n][t[n].length - 1]);
        var i = (e.auth || ":").split(":");
        if (t.user = i[0], t.password = i.splice(1).join(
          ":"
        ), t.port = e.port, e.protocol == "socket:") return t.host = decodeURI(e.pathname), t.database = e.query.db, t.client_encoding = e.query.encoding, t;
        t.host || (t.host = e.hostname);
        var s = e.pathname;
        if (!t.host && s && /^%2f/i.test(s)) {
          var o = s.split("/");
          t.host = decodeURIComponent(o[0]), s = o.splice(1).join("/");
        }
        switch (s && s.charAt(
          0
        ) === "/" && (s = s.slice(1) || null), t.database = s && decodeURI(s), (t.ssl === "true" || t.ssl === "1") && (t.ssl = true), t.ssl === "0" && (t.ssl = false), (t.sslcert || t.sslkey || t.sslrootcert || t.sslmode) && (t.ssl = {}), t.sslcert && (t.ssl.cert = _r.readFileSync(t.sslcert).toString()), t.sslkey && (t.ssl.key = _r.readFileSync(t.sslkey).toString()), t.sslrootcert && (t.ssl.ca = _r.readFileSync(t.sslrootcert).toString()), t.sslmode) {
          case "disable": {
            t.ssl = false;
            break;
          }
          case "prefer":
          case "require":
          case "verify-ca":
          case "verify-full":
            break;
          case "no-verify": {
            t.ssl.rejectUnauthorized = false;
            break;
          }
        }
        return t;
      }
      a(Tr, "parse");
      Os.exports = Tr;
      Tr.parse = Tr;
    });
    Lt = T((fp, Qs) => {
      "use strict";
      h();
      var Sc = (Fs(), O(Bs)), Ds = tt(), Us = Ir().parse, H2 = a(function(r, e, t) {
        return t === void 0 ? t = y.env["PG" + r.toUpperCase()] : t === false || (t = y.env[t]), e[r] || t || Ds[r];
      }, "val"), Ec = a(function() {
        switch (y.env.PGSSLMODE) {
          case "disable":
            return false;
          case "prefer":
          case "require":
          case "verify-ca":
          case "verify-full":
            return true;
          case "no-verify":
            return { rejectUnauthorized: false };
        }
        return Ds.ssl;
      }, "readSSLConfigFromEnvironment"), De = a(function(r) {
        return "'" + ("" + r).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
      }, "quoteParamValue"), te = a(function(r, e, t) {
        var n = e[t];
        n != null && r.push(t + "=" + De(n));
      }, "add"), Rr = class Rr {
        constructor(e) {
          e = typeof e == "string" ? Us(e) : e || {}, e.connectionString && (e = Object.assign({}, e, Us(e.connectionString))), this.user = H2("user", e), this.database = H2("database", e), this.database === void 0 && (this.database = this.user), this.port = parseInt(H2("port", e), 10), this.host = H2("host", e), Object.defineProperty(this, "password", {
            configurable: true,
            enumerable: false,
            writable: true,
            value: H2("password", e)
          }), this.binary = H2("binary", e), this.options = H2("options", e), this.ssl = typeof e.ssl > "u" ? Ec() : e.ssl, typeof this.ssl == "string" && this.ssl === "true" && (this.ssl = true), this.ssl === "no-verify" && (this.ssl = { rejectUnauthorized: false }), this.ssl && this.ssl.key && Object.defineProperty(this.ssl, "key", { enumerable: false }), this.client_encoding = H2("client_encoding", e), this.replication = H2("replication", e), this.isDomainSocket = !(this.host || "").indexOf("/"), this.application_name = H2("application_name", e, "PGAPPNAME"), this.fallback_application_name = H2("fallback_application_name", e, false), this.statement_timeout = H2("statement_timeout", e, false), this.lock_timeout = H2("lock_timeout", e, false), this.idle_in_transaction_session_timeout = H2("idle_in_transaction_session_timeout", e, false), this.query_timeout = H2("query_timeout", e, false), e.connectionTimeoutMillis === void 0 ? this.connect_timeout = y.env.PGCONNECT_TIMEOUT || 0 : this.connect_timeout = Math.floor(e.connectionTimeoutMillis / 1e3), e.keepAlive === false ? this.keepalives = 0 : e.keepAlive === true && (this.keepalives = 1), typeof e.keepAliveInitialDelayMillis == "number" && (this.keepalives_idle = Math.floor(e.keepAliveInitialDelayMillis / 1e3));
        }
        getLibpqConnectionString(e) {
          var t = [];
          te(t, this, "user"), te(t, this, "password"), te(t, this, "port"), te(t, this, "application_name"), te(
            t,
            this,
            "fallback_application_name"
          ), te(t, this, "connect_timeout"), te(t, this, "options");
          var n = typeof this.ssl == "object" ? this.ssl : this.ssl ? { sslmode: this.ssl } : {};
          if (te(t, n, "sslmode"), te(t, n, "sslca"), te(t, n, "sslkey"), te(t, n, "sslcert"), te(t, n, "sslrootcert"), this.database && t.push("dbname=" + De(this.database)), this.replication && t.push("replication=" + De(this.replication)), this.host && t.push("host=" + De(this.host)), this.isDomainSocket) return e(null, t.join(" "));
          this.client_encoding && t.push("client_encoding=" + De(this.client_encoding)), Sc.lookup(this.host, function(i, s) {
            return i ? e(i, null) : (t.push("hostaddr=" + De(s)), e(null, t.join(" ")));
          });
        }
      };
      a(Rr, "ConnectionParameters");
      var Pr = Rr;
      Qs.exports = Pr;
    });
    Ws = T((dp, Ns) => {
      "use strict";
      h();
      var Ac = Je(), qs = /^([A-Za-z]+)(?: (\d+))?(?: (\d+))?/, Br = class Br {
        constructor(e, t) {
          this.command = null, this.rowCount = null, this.oid = null, this.rows = [], this.fields = [], this._parsers = void 0, this._types = t, this.RowCtor = null, this.rowAsArray = e === "array", this.rowAsArray && (this.parseRow = this._parseRowAsArray);
        }
        addCommandComplete(e) {
          var t;
          e.text ? t = qs.exec(e.text) : t = qs.exec(e.command), t && (this.command = t[1], t[3] ? (this.oid = parseInt(
            t[2],
            10
          ), this.rowCount = parseInt(t[3], 10)) : t[2] && (this.rowCount = parseInt(t[2], 10)));
        }
        _parseRowAsArray(e) {
          for (var t = new Array(
            e.length
          ), n = 0, i = e.length; n < i; n++) {
            var s = e[n];
            s !== null ? t[n] = this._parsers[n](s) : t[n] = null;
          }
          return t;
        }
        parseRow(e) {
          for (var t = {}, n = 0, i = e.length; n < i; n++) {
            var s = e[n], o = this.fields[n].name;
            s !== null ? t[o] = this._parsers[n](
              s
            ) : t[o] = null;
          }
          return t;
        }
        addRow(e) {
          this.rows.push(e);
        }
        addFields(e) {
          this.fields = e, this.fields.length && (this._parsers = new Array(e.length));
          for (var t = 0; t < e.length; t++) {
            var n = e[t];
            this._types ? this._parsers[t] = this._types.getTypeParser(n.dataTypeID, n.format || "text") : this._parsers[t] = Ac.getTypeParser(n.dataTypeID, n.format || "text");
          }
        }
      };
      a(Br, "Result");
      var Lr = Br;
      Ns.exports = Lr;
    });
    Gs = T((gp, $s) => {
      "use strict";
      h();
      var { EventEmitter: Cc } = ve(), Hs = Ws(), js = rt(), Mr = class Mr extends Cc {
        constructor(e, t, n) {
          super(), e = js.normalizeQueryConfig(e, t, n), this.text = e.text, this.values = e.values, this.rows = e.rows, this.types = e.types, this.name = e.name, this.binary = e.binary, this.portal = e.portal || "", this.callback = e.callback, this._rowMode = e.rowMode, y.domain && e.callback && (this.callback = y.domain.bind(e.callback)), this._result = new Hs(this._rowMode, this.types), this._results = this._result, this.isPreparedStatement = false, this._canceledDueToError = false, this._promise = null;
        }
        requiresPreparation() {
          return this.name || this.rows ? true : !this.text || !this.values ? false : this.values.length > 0;
        }
        _checkForMultirow() {
          this._result.command && (Array.isArray(this._results) || (this._results = [this._result]), this._result = new Hs(this._rowMode, this.types), this._results.push(this._result));
        }
        handleRowDescription(e) {
          this._checkForMultirow(), this._result.addFields(e.fields), this._accumulateRows = this.callback || !this.listeners("row").length;
        }
        handleDataRow(e) {
          let t;
          if (!this._canceledDueToError) {
            try {
              t = this._result.parseRow(
                e.fields
              );
            } catch (n) {
              this._canceledDueToError = n;
              return;
            }
            this.emit("row", t, this._result), this._accumulateRows && this._result.addRow(t);
          }
        }
        handleCommandComplete(e, t) {
          this._checkForMultirow(), this._result.addCommandComplete(
            e
          ), this.rows && t.sync();
        }
        handleEmptyQuery(e) {
          this.rows && e.sync();
        }
        handleError(e, t) {
          if (this._canceledDueToError && (e = this._canceledDueToError, this._canceledDueToError = false), this.callback) return this.callback(e);
          this.emit("error", e);
        }
        handleReadyForQuery(e) {
          if (this._canceledDueToError) return this.handleError(
            this._canceledDueToError,
            e
          );
          if (this.callback) try {
            this.callback(null, this._results);
          } catch (t) {
            y.nextTick(() => {
              throw t;
            });
          }
          this.emit(
            "end",
            this._results
          );
        }
        submit(e) {
          if (typeof this.text != "string" && typeof this.name != "string") return new Error(
            "A query must have either text or a name. Supplying neither is unsupported."
          );
          let t = e.parsedStatements[this.name];
          return this.text && t && this.text !== t ? new Error(`Prepared statements must be unique - '${this.name}' was used for a different statement`) : this.values && !Array.isArray(this.values) ? new Error("Query values must be an array") : (this.requiresPreparation() ? this.prepare(e) : e.query(this.text), null);
        }
        hasBeenParsed(e) {
          return this.name && e.parsedStatements[this.name];
        }
        handlePortalSuspended(e) {
          this._getRows(e, this.rows);
        }
        _getRows(e, t) {
          e.execute({ portal: this.portal, rows: t }), t ? e.flush() : e.sync();
        }
        prepare(e) {
          this.isPreparedStatement = true, this.hasBeenParsed(e) || e.parse({ text: this.text, name: this.name, types: this.types });
          try {
            e.bind({ portal: this.portal, statement: this.name, values: this.values, binary: this.binary, valueMapper: js.prepareValue });
          } catch (t) {
            this.handleError(t, e);
            return;
          }
          e.describe({ type: "P", name: this.portal || "" }), this._getRows(e, this.rows);
        }
        handleCopyInResponse(e) {
          e.sendCopyFail("No source stream defined");
        }
        handleCopyData(e, t) {
        }
      };
      a(Mr, "Query");
      var Fr = Mr;
      $s.exports = Fr;
    });
    ln = T((_) => {
      "use strict";
      h();
      Object.defineProperty(_, "__esModule", { value: true });
      _.NoticeMessage = _.DataRowMessage = _.CommandCompleteMessage = _.ReadyForQueryMessage = _.NotificationResponseMessage = _.BackendKeyDataMessage = _.AuthenticationMD5Password = _.ParameterStatusMessage = _.ParameterDescriptionMessage = _.RowDescriptionMessage = _.Field = _.CopyResponse = _.CopyDataMessage = _.DatabaseError = _.copyDone = _.emptyQuery = _.replicationStart = _.portalSuspended = _.noData = _.closeComplete = _.bindComplete = _.parseComplete = void 0;
      _.parseComplete = { name: "parseComplete", length: 5 };
      _.bindComplete = { name: "bindComplete", length: 5 };
      _.closeComplete = { name: "closeComplete", length: 5 };
      _.noData = { name: "noData", length: 5 };
      _.portalSuspended = { name: "portalSuspended", length: 5 };
      _.replicationStart = { name: "replicationStart", length: 4 };
      _.emptyQuery = { name: "emptyQuery", length: 4 };
      _.copyDone = { name: "copyDone", length: 4 };
      var zr = class zr extends Error {
        constructor(e, t, n) {
          super(e), this.length = t, this.name = n;
        }
      };
      a(zr, "DatabaseError");
      var kr = zr;
      _.DatabaseError = kr;
      var Yr = class Yr {
        constructor(e, t) {
          this.length = e, this.chunk = t, this.name = "copyData";
        }
      };
      a(Yr, "CopyDataMessage");
      var Or = Yr;
      _.CopyDataMessage = Or;
      var Zr = class Zr {
        constructor(e, t, n, i) {
          this.length = e, this.name = t, this.binary = n, this.columnTypes = new Array(i);
        }
      };
      a(Zr, "CopyResponse");
      var Ur = Zr;
      _.CopyResponse = Ur;
      var Jr = class Jr {
        constructor(e, t, n, i, s, o, u) {
          this.name = e, this.tableID = t, this.columnID = n, this.dataTypeID = i, this.dataTypeSize = s, this.dataTypeModifier = o, this.format = u;
        }
      };
      a(Jr, "Field");
      var Dr = Jr;
      _.Field = Dr;
      var Xr = class Xr {
        constructor(e, t) {
          this.length = e, this.fieldCount = t, this.name = "rowDescription", this.fields = new Array(this.fieldCount);
        }
      };
      a(Xr, "RowDescriptionMessage");
      var Qr = Xr;
      _.RowDescriptionMessage = Qr;
      var en = class en {
        constructor(e, t) {
          this.length = e, this.parameterCount = t, this.name = "parameterDescription", this.dataTypeIDs = new Array(this.parameterCount);
        }
      };
      a(en, "ParameterDescriptionMessage");
      var qr = en;
      _.ParameterDescriptionMessage = qr;
      var tn = class tn {
        constructor(e, t, n) {
          this.length = e, this.parameterName = t, this.parameterValue = n, this.name = "parameterStatus";
        }
      };
      a(tn, "ParameterStatusMessage");
      var Nr = tn;
      _.ParameterStatusMessage = Nr;
      var rn = class rn {
        constructor(e, t) {
          this.length = e, this.salt = t, this.name = "authenticationMD5Password";
        }
      };
      a(rn, "AuthenticationMD5Password");
      var Wr = rn;
      _.AuthenticationMD5Password = Wr;
      var nn = class nn {
        constructor(e, t, n) {
          this.length = e, this.processID = t, this.secretKey = n, this.name = "backendKeyData";
        }
      };
      a(nn, "BackendKeyDataMessage");
      var Hr = nn;
      _.BackendKeyDataMessage = Hr;
      var sn = class sn {
        constructor(e, t, n, i) {
          this.length = e, this.processId = t, this.channel = n, this.payload = i, this.name = "notification";
        }
      };
      a(sn, "NotificationResponseMessage");
      var jr = sn;
      _.NotificationResponseMessage = jr;
      var on = class on {
        constructor(e, t) {
          this.length = e, this.status = t, this.name = "readyForQuery";
        }
      };
      a(on, "ReadyForQueryMessage");
      var $r = on;
      _.ReadyForQueryMessage = $r;
      var an = class an {
        constructor(e, t) {
          this.length = e, this.text = t, this.name = "commandComplete";
        }
      };
      a(an, "CommandCompleteMessage");
      var Gr = an;
      _.CommandCompleteMessage = Gr;
      var un = class un {
        constructor(e, t) {
          this.length = e, this.fields = t, this.name = "dataRow", this.fieldCount = t.length;
        }
      };
      a(un, "DataRowMessage");
      var Kr = un;
      _.DataRowMessage = Kr;
      var cn = class cn {
        constructor(e, t) {
          this.length = e, this.message = t, this.name = "notice";
        }
      };
      a(cn, "NoticeMessage");
      var Vr = cn;
      _.NoticeMessage = Vr;
    });
    Ks = T((Bt) => {
      "use strict";
      h();
      Object.defineProperty(Bt, "__esModule", { value: true });
      Bt.Writer = void 0;
      var hn = class hn {
        constructor(e = 256) {
          this.size = e, this.offset = 5, this.headerPosition = 0, this.buffer = d.allocUnsafe(e);
        }
        ensure(e) {
          if (this.buffer.length - this.offset < e) {
            let n = this.buffer, i = n.length + (n.length >> 1) + e;
            this.buffer = d.allocUnsafe(i), n.copy(
              this.buffer
            );
          }
        }
        addInt32(e) {
          return this.ensure(4), this.buffer[this.offset++] = e >>> 24 & 255, this.buffer[this.offset++] = e >>> 16 & 255, this.buffer[this.offset++] = e >>> 8 & 255, this.buffer[this.offset++] = e >>> 0 & 255, this;
        }
        addInt16(e) {
          return this.ensure(2), this.buffer[this.offset++] = e >>> 8 & 255, this.buffer[this.offset++] = e >>> 0 & 255, this;
        }
        addCString(e) {
          if (!e) this.ensure(1);
          else {
            let t = d.byteLength(e);
            this.ensure(t + 1), this.buffer.write(e, this.offset, "utf-8"), this.offset += t;
          }
          return this.buffer[this.offset++] = 0, this;
        }
        addString(e = "") {
          let t = d.byteLength(e);
          return this.ensure(t), this.buffer.write(e, this.offset), this.offset += t, this;
        }
        addInt32PrefixedString(e) {
          let t = d.byteLength(e);
          this.ensure(4 + t);
          let n = this.buffer, i = this.offset;
          return n[i++] = t >>> 24 & 255, n[i++] = t >>> 16 & 255, n[i++] = t >>> 8 & 255, n[i++] = t >>> 0 & 255, n.write(e, i, "utf-8"), this.offset = i + t, this;
        }
        add(e) {
          return this.ensure(e.length), e.copy(this.buffer, this.offset), this.offset += e.length, this;
        }
        join(e) {
          if (e) {
            this.buffer[this.headerPosition] = e;
            let t = this.offset - (this.headerPosition + 1);
            this.buffer.writeInt32BE(t, this.headerPosition + 1);
          }
          return this.buffer.slice(e ? 0 : 5, this.offset);
        }
        flush(e) {
          let t = this.join(e);
          return this.offset = 5, this.headerPosition = 0, this.buffer = d.allocUnsafe(this.size), t;
        }
        clear() {
          this.offset = 5, this.headerPosition = 0;
        }
      };
      a(hn, "Writer");
      var fn = hn;
      Bt.Writer = fn;
    });
    zs = T((Mt) => {
      "use strict";
      h();
      Object.defineProperty(Mt, "__esModule", { value: true });
      Mt.serialize = void 0;
      var pn = Ks(), L = new pn.Writer(), _c = a((r) => {
        L.addInt16(3).addInt16(0);
        for (let n of Object.keys(r)) L.addCString(
          n
        ).addCString(r[n]);
        L.addCString("client_encoding").addCString("UTF8");
        let e = L.addCString("").flush(), t = e.length + 4;
        return new pn.Writer().addInt32(t).add(e).flush();
      }, "startup"), Tc = a(() => {
        let r = d.allocUnsafe(
          8
        );
        return r.writeInt32BE(8, 0), r.writeInt32BE(80877103, 4), r;
      }, "requestSsl"), Ic = a((r) => L.addCString(r).flush(
        112
      ), "password"), Pc = a(function(r, e) {
        return L.addCString(r).addInt32PrefixedString(e), L.flush(112);
      }, "sendSASLInitialResponseMessage"), Rc = a(function(r) {
        return L.addString(r).flush(112);
      }, "sendSCRAMClientFinalMessage"), Lc = a((r) => L.addCString(r).flush(81), "query"), Vs = [], Bc = a((r) => {
        let e = r.name || "";
        e.length > 63 && (console.error("Warning! Postgres only supports 63 characters for query names."), console.error("You supplied %s (%s)", e, e.length), console.error("This can cause conflicts and silent errors executing queries"));
        let t = r.types || Vs, n = t.length, i = L.addCString(e).addCString(r.text).addInt16(n);
        for (let s = 0; s < n; s++) i.addInt32(t[s]);
        return L.flush(80);
      }, "parse"), Qe = new pn.Writer(), Fc = a(function(r, e) {
        for (let t = 0; t < r.length; t++) {
          let n = e ? e(r[t], t) : r[t];
          n == null ? (L.addInt16(0), Qe.addInt32(-1)) : n instanceof d ? (L.addInt16(
            1
          ), Qe.addInt32(n.length), Qe.add(n)) : (L.addInt16(0), Qe.addInt32PrefixedString(n));
        }
      }, "writeValues"), Mc = a(
        (r = {}) => {
          let e = r.portal || "", t = r.statement || "", n = r.binary || false, i = r.values || Vs, s = i.length;
          L.addCString(
            e
          ).addCString(t), L.addInt16(s);
          try {
            Fc(i, r.valueMapper);
          } catch (o) {
            throw L.clear(), Qe.clear(), o;
          }
          return L.addInt16(s), L.add(Qe.flush()), L.addInt16(1), L.addInt16(n ? 1 : 0), L.flush(66);
        },
        "bind"
      ), kc = d.from([
        69,
        0,
        0,
        0,
        9,
        0,
        0,
        0,
        0,
        0
      ]), Oc = a((r) => {
        if (!r || !r.portal && !r.rows) return kc;
        let e = r.portal || "", t = r.rows || 0, n = d.byteLength(
          e
        ), i = 4 + n + 1 + 4, s = d.allocUnsafe(1 + i);
        return s[0] = 69, s.writeInt32BE(i, 1), s.write(e, 5, "utf-8"), s[n + 5] = 0, s.writeUInt32BE(t, s.length - 4), s;
      }, "execute"), Uc = a((r, e) => {
        let t = d.allocUnsafe(16);
        return t.writeInt32BE(
          16,
          0
        ), t.writeInt16BE(1234, 4), t.writeInt16BE(5678, 6), t.writeInt32BE(r, 8), t.writeInt32BE(e, 12), t;
      }, "cancel"), dn = a((r, e) => {
        let n = 4 + d.byteLength(e) + 1, i = d.allocUnsafe(1 + n);
        return i[0] = r, i.writeInt32BE(n, 1), i.write(e, 5, "utf-8"), i[n] = 0, i;
      }, "cstringMessage"), Dc = L.addCString("P").flush(68), Qc = L.addCString("S").flush(68), qc = a((r) => r.name ? dn(68, `${r.type}${r.name || ""}`) : r.type === "P" ? Dc : Qc, "describe"), Nc = a((r) => {
        let e = `${r.type}${r.name || ""}`;
        return dn(67, e);
      }, "close"), Wc = a((r) => L.add(r).flush(100), "copyData"), Hc = a((r) => dn(
        102,
        r
      ), "copyFail"), Ft = a((r) => d.from([r, 0, 0, 0, 4]), "codeOnlyBuffer"), jc = Ft(72), $c = Ft(83), Gc = Ft(88), Kc = Ft(99), Vc = {
        startup: _c,
        password: Ic,
        requestSsl: Tc,
        sendSASLInitialResponseMessage: Pc,
        sendSCRAMClientFinalMessage: Rc,
        query: Lc,
        parse: Bc,
        bind: Mc,
        execute: Oc,
        describe: qc,
        close: Nc,
        flush: a(() => jc, "flush"),
        sync: a(() => $c, "sync"),
        end: a(() => Gc, "end"),
        copyData: Wc,
        copyDone: a(() => Kc, "copyDone"),
        copyFail: Hc,
        cancel: Uc
      };
      Mt.serialize = Vc;
    });
    Ys = T((kt) => {
      "use strict";
      h();
      Object.defineProperty(kt, "__esModule", { value: true });
      kt.BufferReader = void 0;
      var mn = class mn {
        constructor(e = 0) {
          this.offset = e, this.buffer = d.allocUnsafe(0), this.encoding = "utf-8";
        }
        setBuffer(e, t) {
          this.offset = e, this.buffer = t;
        }
        int16() {
          let e = this.buffer.readInt16BE(this.offset);
          return this.offset += 2, e;
        }
        byte() {
          let e = this.buffer[this.offset];
          return this.offset++, e;
        }
        int32() {
          let e = this.buffer.readInt32BE(
            this.offset
          );
          return this.offset += 4, e;
        }
        uint32() {
          let e = this.buffer.readUInt32BE(this.offset);
          return this.offset += 4, e;
        }
        string(e) {
          let t = this.buffer.toString(this.encoding, this.offset, this.offset + e);
          return this.offset += e, t;
        }
        cstring() {
          let e = this.offset, t = e;
          for (; this.buffer[t++]; ) ;
          return this.offset = t, this.buffer.toString(this.encoding, e, t - 1);
        }
        bytes(e) {
          let t = this.buffer.slice(this.offset, this.offset + e);
          return this.offset += e, t;
        }
      };
      a(mn, "BufferReader");
      var yn = mn;
      kt.BufferReader = yn;
    });
    eo = T((Ot) => {
      "use strict";
      h();
      Object.defineProperty(Ot, "__esModule", { value: true });
      Ot.Parser = void 0;
      var F = ln(), zc = Ys(), wn = 1, Yc = 4, Zs = wn + Yc, Z2 = -1, gn = d.allocUnsafe(0), xn = class xn {
        constructor(e) {
          if (this.buffer = gn, this.bufferLength = 0, this.bufferOffset = 0, this.reader = new zc.BufferReader(), e?.mode === "binary") throw new Error(
            "Binary mode not supported yet"
          );
          this.mode = e?.mode || "text";
        }
        parse(e, t) {
          this.mergeBuffer(e);
          let n = this.bufferOffset + this.bufferLength, i = this.bufferOffset;
          for (; i + Zs <= n; ) {
            let s = this.buffer[i], o = this.buffer.readUInt32BE(i + wn), u = wn + o;
            if (u + i <= n) {
              let c2 = this.handlePacket(i + Zs, s, o, this.buffer);
              t(c2), i += u;
            } else break;
          }
          i === n ? (this.buffer = gn, this.bufferLength = 0, this.bufferOffset = 0) : (this.bufferLength = n - i, this.bufferOffset = i);
        }
        mergeBuffer(e) {
          if (this.bufferLength > 0) {
            let t = this.bufferLength + e.byteLength;
            if (t + this.bufferOffset > this.buffer.byteLength) {
              let i;
              if (t <= this.buffer.byteLength && this.bufferOffset >= this.bufferLength) i = this.buffer;
              else {
                let s = this.buffer.byteLength * 2;
                for (; t >= s; ) s *= 2;
                i = d.allocUnsafe(s);
              }
              this.buffer.copy(i, 0, this.bufferOffset, this.bufferOffset + this.bufferLength), this.buffer = i, this.bufferOffset = 0;
            }
            e.copy(
              this.buffer,
              this.bufferOffset + this.bufferLength
            ), this.bufferLength = t;
          } else this.buffer = e, this.bufferOffset = 0, this.bufferLength = e.byteLength;
        }
        handlePacket(e, t, n, i) {
          let { reader: s } = this;
          s.setBuffer(e, i);
          let o;
          switch (t) {
            case 50:
              o = F.bindComplete;
              break;
            case 49:
              o = F.parseComplete;
              break;
            case 51:
              o = F.closeComplete;
              break;
            case 110:
              o = F.noData;
              break;
            case 115:
              o = F.portalSuspended;
              break;
            case 99:
              o = F.copyDone;
              break;
            case 87:
              o = F.replicationStart;
              break;
            case 73:
              o = F.emptyQuery;
              break;
            case 68:
              o = ol(s);
              break;
            case 67:
              o = Jc(s);
              break;
            case 90:
              o = Zc(s);
              break;
            case 65:
              o = rl(s);
              break;
            case 82:
              o = cl(s, n);
              break;
            case 83:
              o = al(s);
              break;
            case 75:
              o = ul(s);
              break;
            case 69:
              o = Js(s, "error");
              break;
            case 78:
              o = Js(s, "notice");
              break;
            case 84:
              o = nl(s);
              break;
            case 116:
              o = sl(s);
              break;
            case 71:
              o = el(
                s
              );
              break;
            case 72:
              o = tl(s);
              break;
            case 100:
              o = Xc(s, n);
              break;
            default:
              return new F.DatabaseError("received invalid response: " + t.toString(16), n, "error");
          }
          return s.setBuffer(0, gn), o.length = n, o;
        }
      };
      a(xn, "Parser");
      var bn = xn;
      Ot.Parser = bn;
      var Zc = a((r) => {
        let e = r.string(1);
        return new F.ReadyForQueryMessage(Z2, e);
      }, "parseReadyForQueryMessage"), Jc = a((r) => {
        let e = r.cstring();
        return new F.CommandCompleteMessage(Z2, e);
      }, "parseCommandCompleteMessage"), Xc = a((r, e) => {
        let t = r.bytes(e - 4);
        return new F.CopyDataMessage(Z2, t);
      }, "parseCopyData"), el = a((r) => Xs(r, "copyInResponse"), "parseCopyInMessage"), tl = a((r) => Xs(r, "copyOutResponse"), "parseCopyOutMessage"), Xs = a((r, e) => {
        let t = r.byte() !== 0, n = r.int16(), i = new F.CopyResponse(Z2, e, t, n);
        for (let s = 0; s < n; s++) i.columnTypes[s] = r.int16();
        return i;
      }, "parseCopyMessage"), rl = a((r) => {
        let e = r.int32(), t = r.cstring(), n = r.cstring();
        return new F.NotificationResponseMessage(Z2, e, t, n);
      }, "parseNotificationMessage"), nl = a((r) => {
        let e = r.int16(), t = new F.RowDescriptionMessage(Z2, e);
        for (let n = 0; n < e; n++) t.fields[n] = il(r);
        return t;
      }, "parseRowDescriptionMessage"), il = a((r) => {
        let e = r.cstring(), t = r.uint32(), n = r.int16(), i = r.uint32(), s = r.int16(), o = r.int32(), u = r.int16() === 0 ? "text" : "binary";
        return new F.Field(e, t, n, i, s, o, u);
      }, "parseField"), sl = a((r) => {
        let e = r.int16(), t = new F.ParameterDescriptionMessage(Z2, e);
        for (let n = 0; n < e; n++) t.dataTypeIDs[n] = r.uint32();
        return t;
      }, "parseParameterDescriptionMessage"), ol = a((r) => {
        let e = r.int16(), t = new Array(e);
        for (let n = 0; n < e; n++) {
          let i = r.int32();
          t[n] = i === -1 ? null : r.string(i);
        }
        return new F.DataRowMessage(Z2, t);
      }, "parseDataRowMessage"), al = a((r) => {
        let e = r.cstring(), t = r.cstring();
        return new F.ParameterStatusMessage(Z2, e, t);
      }, "parseParameterStatusMessage"), ul = a((r) => {
        let e = r.int32(), t = r.int32();
        return new F.BackendKeyDataMessage(
          Z2,
          e,
          t
        );
      }, "parseBackendKeyData"), cl = a((r, e) => {
        let t = r.int32(), n = { name: "authenticationOk", length: e };
        switch (t) {
          case 0:
            break;
          case 3:
            n.length === 8 && (n.name = "authenticationCleartextPassword");
            break;
          case 5:
            if (n.length === 12) {
              n.name = "authenticationMD5Password";
              let i = r.bytes(4);
              return new F.AuthenticationMD5Password(Z2, i);
            }
            break;
          case 10:
            {
              n.name = "authenticationSASL", n.mechanisms = [];
              let i;
              do
                i = r.cstring(), i && n.mechanisms.push(i);
              while (i);
            }
            break;
          case 11:
            n.name = "authenticationSASLContinue", n.data = r.string(e - 8);
            break;
          case 12:
            n.name = "authenticationSASLFinal", n.data = r.string(e - 8);
            break;
          default:
            throw new Error("Unknown authenticationOk message type " + t);
        }
        return n;
      }, "parseAuthenticationResponse"), Js = a((r, e) => {
        let t = {}, n = r.string(1);
        for (; n !== "\0"; ) t[n] = r.cstring(), n = r.string(1);
        let i = t.M, s = e === "notice" ? new F.NoticeMessage(Z2, i) : new F.DatabaseError(
          i,
          Z2,
          e
        );
        return s.severity = t.S, s.code = t.C, s.detail = t.D, s.hint = t.H, s.position = t.P, s.internalPosition = t.p, s.internalQuery = t.q, s.where = t.W, s.schema = t.s, s.table = t.t, s.column = t.c, s.dataType = t.d, s.constraint = t.n, s.file = t.F, s.line = t.L, s.routine = t.R, s;
      }, "parseErrorMessage");
    });
    vn = T((_e) => {
      "use strict";
      h();
      Object.defineProperty(_e, "__esModule", { value: true });
      _e.DatabaseError = _e.serialize = void 0;
      _e.parse = pl;
      var ll = ln();
      Object.defineProperty(_e, "DatabaseError", { enumerable: true, get: a(
        function() {
          return ll.DatabaseError;
        },
        "get"
      ) });
      var fl = zs();
      Object.defineProperty(_e, "serialize", {
        enumerable: true,
        get: a(function() {
          return fl.serialize;
        }, "get")
      });
      var hl = eo();
      function pl(r, e) {
        let t = new hl.Parser();
        return r.on("data", (n) => t.parse(n, e)), new Promise((n) => r.on("end", () => n()));
      }
      a(pl, "parse");
    });
    to = {};
    se(to, { connect: () => dl });
    ro = K(
      () => {
        "use strict";
        h();
        a(dl, "connect");
      }
    );
    An = T((qp, so) => {
      "use strict";
      h();
      var no = (Ge(), O(Ti)), yl = ve().EventEmitter, { parse: ml, serialize: D3 } = vn(), io = D3.flush(), gl = D3.sync(), wl = D3.end(), En = class En extends yl {
        constructor(e) {
          super(), e = e || {}, this.stream = e.stream || new no.Socket(), this._keepAlive = e.keepAlive, this._keepAliveInitialDelayMillis = e.keepAliveInitialDelayMillis, this.lastBuffer = false, this.parsedStatements = {}, this.ssl = e.ssl || false, this._ending = false, this._emitMessage = false;
          var t = this;
          this.on("newListener", function(n) {
            n === "message" && (t._emitMessage = true);
          });
        }
        connect(e, t) {
          var n = this;
          this._connecting = true, this.stream.setNoDelay(true), this.stream.connect(e, t), this.stream.once("connect", function() {
            n._keepAlive && n.stream.setKeepAlive(true, n._keepAliveInitialDelayMillis), n.emit("connect");
          });
          let i = a(function(s) {
            n._ending && (s.code === "ECONNRESET" || s.code === "EPIPE") || n.emit("error", s);
          }, "reportStreamError");
          if (this.stream.on("error", i), this.stream.on("close", function() {
            n.emit("end");
          }), !this.ssl) return this.attachListeners(
            this.stream
          );
          this.stream.once("data", function(s) {
            var o = s.toString("utf8");
            switch (o) {
              case "S":
                break;
              case "N":
                return n.stream.end(), n.emit("error", new Error("The server does not support SSL connections"));
              default:
                return n.stream.end(), n.emit("error", new Error("There was an error establishing an SSL connection"));
            }
            var u = (ro(), O(to));
            let c2 = { socket: n.stream };
            n.ssl !== true && (Object.assign(c2, n.ssl), "key" in n.ssl && (c2.key = n.ssl.key)), no.isIP(t) === 0 && (c2.servername = t);
            try {
              n.stream = u.connect(c2);
            } catch (l) {
              return n.emit(
                "error",
                l
              );
            }
            n.attachListeners(n.stream), n.stream.on("error", i), n.emit("sslconnect");
          });
        }
        attachListeners(e) {
          e.on(
            "end",
            () => {
              this.emit("end");
            }
          ), ml(e, (t) => {
            var n = t.name === "error" ? "errorMessage" : t.name;
            this._emitMessage && this.emit("message", t), this.emit(n, t);
          });
        }
        requestSsl() {
          this.stream.write(D3.requestSsl());
        }
        startup(e) {
          this.stream.write(D3.startup(e));
        }
        cancel(e, t) {
          this._send(D3.cancel(e, t));
        }
        password(e) {
          this._send(D3.password(e));
        }
        sendSASLInitialResponseMessage(e, t) {
          this._send(D3.sendSASLInitialResponseMessage(e, t));
        }
        sendSCRAMClientFinalMessage(e) {
          this._send(D3.sendSCRAMClientFinalMessage(
            e
          ));
        }
        _send(e) {
          return this.stream.writable ? this.stream.write(e) : false;
        }
        query(e) {
          this._send(D3.query(e));
        }
        parse(e) {
          this._send(D3.parse(e));
        }
        bind(e) {
          this._send(D3.bind(e));
        }
        execute(e) {
          this._send(D3.execute(e));
        }
        flush() {
          this.stream.writable && this.stream.write(io);
        }
        sync() {
          this._ending = true, this._send(io), this._send(gl);
        }
        ref() {
          this.stream.ref();
        }
        unref() {
          this.stream.unref();
        }
        end() {
          if (this._ending = true, !this._connecting || !this.stream.writable) {
            this.stream.end();
            return;
          }
          return this.stream.write(wl, () => {
            this.stream.end();
          });
        }
        close(e) {
          this._send(D3.close(e));
        }
        describe(e) {
          this._send(D3.describe(e));
        }
        sendCopyFromChunk(e) {
          this._send(D3.copyData(e));
        }
        endCopyFrom() {
          this._send(D3.copyDone());
        }
        sendCopyFail(e) {
          this._send(D3.copyFail(e));
        }
      };
      a(En, "Connection");
      var Sn = En;
      so.exports = Sn;
    });
    uo = T((jp, ao) => {
      "use strict";
      h();
      var bl = ve().EventEmitter, Hp = (it(), O(nt)), xl = rt(), Cn = xs(), vl = Ls(), Sl = _t(), El = Lt(), oo = Gs(), Al = tt(), Cl = An(), _n = class _n extends bl {
        constructor(e) {
          super(), this.connectionParameters = new El(e), this.user = this.connectionParameters.user, this.database = this.connectionParameters.database, this.port = this.connectionParameters.port, this.host = this.connectionParameters.host, Object.defineProperty(
            this,
            "password",
            { configurable: true, enumerable: false, writable: true, value: this.connectionParameters.password }
          ), this.replication = this.connectionParameters.replication;
          var t = e || {};
          this._Promise = t.Promise || b.Promise, this._types = new Sl(t.types), this._ending = false, this._connecting = false, this._connected = false, this._connectionError = false, this._queryable = true, this.connection = t.connection || new Cl({ stream: t.stream, ssl: this.connectionParameters.ssl, keepAlive: t.keepAlive || false, keepAliveInitialDelayMillis: t.keepAliveInitialDelayMillis || 0, encoding: this.connectionParameters.client_encoding || "utf8" }), this.queryQueue = [], this.binary = t.binary || Al.binary, this.processID = null, this.secretKey = null, this.ssl = this.connectionParameters.ssl || false, this.ssl && this.ssl.key && Object.defineProperty(this.ssl, "key", { enumerable: false }), this._connectionTimeoutMillis = t.connectionTimeoutMillis || 0;
        }
        _errorAllQueries(e) {
          let t = a((n) => {
            y.nextTick(() => {
              n.handleError(e, this.connection);
            });
          }, "enqueueError");
          this.activeQuery && (t(this.activeQuery), this.activeQuery = null), this.queryQueue.forEach(t), this.queryQueue.length = 0;
        }
        _connect(e) {
          var t = this, n = this.connection;
          if (this._connectionCallback = e, this._connecting || this._connected) {
            let i = new Error("Client has already been connected. You cannot reuse a client.");
            y.nextTick(
              () => {
                e(i);
              }
            );
            return;
          }
          this._connecting = true, this.connectionTimeoutHandle, this._connectionTimeoutMillis > 0 && (this.connectionTimeoutHandle = setTimeout(() => {
            n._ending = true, n.stream.destroy(new Error("timeout expired"));
          }, this._connectionTimeoutMillis)), this.host && this.host.indexOf("/") === 0 ? n.connect(this.host + "/.s.PGSQL." + this.port) : n.connect(this.port, this.host), n.on("connect", function() {
            t.ssl ? n.requestSsl() : n.startup(t.getStartupConf());
          }), n.on("sslconnect", function() {
            n.startup(t.getStartupConf());
          }), this._attachListeners(
            n
          ), n.once("end", () => {
            let i = this._ending ? new Error("Connection terminated") : new Error("Connection terminated unexpectedly");
            clearTimeout(this.connectionTimeoutHandle), this._errorAllQueries(i), this._ending || (this._connecting && !this._connectionError ? this._connectionCallback ? this._connectionCallback(i) : this._handleErrorEvent(i) : this._connectionError || this._handleErrorEvent(i)), y.nextTick(() => {
              this.emit("end");
            });
          });
        }
        connect(e) {
          if (e) {
            this._connect(e);
            return;
          }
          return new this._Promise((t, n) => {
            this._connect((i) => {
              i ? n(i) : t();
            });
          });
        }
        _attachListeners(e) {
          e.on("authenticationCleartextPassword", this._handleAuthCleartextPassword.bind(this)), e.on("authenticationMD5Password", this._handleAuthMD5Password.bind(this)), e.on("authenticationSASL", this._handleAuthSASL.bind(this)), e.on("authenticationSASLContinue", this._handleAuthSASLContinue.bind(this)), e.on("authenticationSASLFinal", this._handleAuthSASLFinal.bind(this)), e.on("backendKeyData", this._handleBackendKeyData.bind(this)), e.on("error", this._handleErrorEvent.bind(this)), e.on("errorMessage", this._handleErrorMessage.bind(this)), e.on("readyForQuery", this._handleReadyForQuery.bind(this)), e.on("notice", this._handleNotice.bind(this)), e.on("rowDescription", this._handleRowDescription.bind(this)), e.on("dataRow", this._handleDataRow.bind(this)), e.on("portalSuspended", this._handlePortalSuspended.bind(
            this
          )), e.on("emptyQuery", this._handleEmptyQuery.bind(this)), e.on("commandComplete", this._handleCommandComplete.bind(this)), e.on("parseComplete", this._handleParseComplete.bind(this)), e.on("copyInResponse", this._handleCopyInResponse.bind(this)), e.on("copyData", this._handleCopyData.bind(this)), e.on("notification", this._handleNotification.bind(this));
        }
        _checkPgPass(e) {
          let t = this.connection;
          typeof this.password == "function" ? this._Promise.resolve().then(() => this.password()).then((n) => {
            if (n !== void 0) {
              if (typeof n != "string") {
                t.emit("error", new TypeError(
                  "Password must be a string"
                ));
                return;
              }
              this.connectionParameters.password = this.password = n;
            } else this.connectionParameters.password = this.password = null;
            e();
          }).catch((n) => {
            t.emit("error", n);
          }) : this.password !== null ? e() : vl(
            this.connectionParameters,
            (n) => {
              n !== void 0 && (this.connectionParameters.password = this.password = n), e();
            }
          );
        }
        _handleAuthCleartextPassword(e) {
          this._checkPgPass(() => {
            this.connection.password(this.password);
          });
        }
        _handleAuthMD5Password(e) {
          this._checkPgPass(
            () => {
              let t = xl.postgresMd5PasswordHash(this.user, this.password, e.salt);
              this.connection.password(t);
            }
          );
        }
        _handleAuthSASL(e) {
          this._checkPgPass(() => {
            this.saslSession = Cn.startSession(e.mechanisms), this.connection.sendSASLInitialResponseMessage(
              this.saslSession.mechanism,
              this.saslSession.response
            );
          });
        }
        _handleAuthSASLContinue(e) {
          Cn.continueSession(
            this.saslSession,
            this.password,
            e.data
          ), this.connection.sendSCRAMClientFinalMessage(this.saslSession.response);
        }
        _handleAuthSASLFinal(e) {
          Cn.finalizeSession(this.saslSession, e.data), this.saslSession = null;
        }
        _handleBackendKeyData(e) {
          this.processID = e.processID, this.secretKey = e.secretKey;
        }
        _handleReadyForQuery(e) {
          this._connecting && (this._connecting = false, this._connected = true, clearTimeout(this.connectionTimeoutHandle), this._connectionCallback && (this._connectionCallback(null, this), this._connectionCallback = null), this.emit("connect"));
          let { activeQuery: t } = this;
          this.activeQuery = null, this.readyForQuery = true, t && t.handleReadyForQuery(this.connection), this._pulseQueryQueue();
        }
        _handleErrorWhileConnecting(e) {
          if (!this._connectionError) {
            if (this._connectionError = true, clearTimeout(this.connectionTimeoutHandle), this._connectionCallback) return this._connectionCallback(e);
            this.emit("error", e);
          }
        }
        _handleErrorEvent(e) {
          if (this._connecting) return this._handleErrorWhileConnecting(e);
          this._queryable = false, this._errorAllQueries(e), this.emit("error", e);
        }
        _handleErrorMessage(e) {
          if (this._connecting) return this._handleErrorWhileConnecting(e);
          let t = this.activeQuery;
          if (!t) {
            this._handleErrorEvent(e);
            return;
          }
          this.activeQuery = null, t.handleError(
            e,
            this.connection
          );
        }
        _handleRowDescription(e) {
          this.activeQuery.handleRowDescription(e);
        }
        _handleDataRow(e) {
          this.activeQuery.handleDataRow(e);
        }
        _handlePortalSuspended(e) {
          this.activeQuery.handlePortalSuspended(this.connection);
        }
        _handleEmptyQuery(e) {
          this.activeQuery.handleEmptyQuery(this.connection);
        }
        _handleCommandComplete(e) {
          this.activeQuery.handleCommandComplete(e, this.connection);
        }
        _handleParseComplete(e) {
          this.activeQuery.name && (this.connection.parsedStatements[this.activeQuery.name] = this.activeQuery.text);
        }
        _handleCopyInResponse(e) {
          this.activeQuery.handleCopyInResponse(this.connection);
        }
        _handleCopyData(e) {
          this.activeQuery.handleCopyData(
            e,
            this.connection
          );
        }
        _handleNotification(e) {
          this.emit("notification", e);
        }
        _handleNotice(e) {
          this.emit("notice", e);
        }
        getStartupConf() {
          var e = this.connectionParameters, t = { user: e.user, database: e.database }, n = e.application_name || e.fallback_application_name;
          return n && (t.application_name = n), e.replication && (t.replication = "" + e.replication), e.statement_timeout && (t.statement_timeout = String(parseInt(e.statement_timeout, 10))), e.lock_timeout && (t.lock_timeout = String(parseInt(e.lock_timeout, 10))), e.idle_in_transaction_session_timeout && (t.idle_in_transaction_session_timeout = String(parseInt(e.idle_in_transaction_session_timeout, 10))), e.options && (t.options = e.options), t;
        }
        cancel(e, t) {
          if (e.activeQuery === t) {
            var n = this.connection;
            this.host && this.host.indexOf("/") === 0 ? n.connect(this.host + "/.s.PGSQL." + this.port) : n.connect(this.port, this.host), n.on("connect", function() {
              n.cancel(
                e.processID,
                e.secretKey
              );
            });
          } else e.queryQueue.indexOf(t) !== -1 && e.queryQueue.splice(e.queryQueue.indexOf(t), 1);
        }
        setTypeParser(e, t, n) {
          return this._types.setTypeParser(e, t, n);
        }
        getTypeParser(e, t) {
          return this._types.getTypeParser(e, t);
        }
        escapeIdentifier(e) {
          return '"' + e.replace(/"/g, '""') + '"';
        }
        escapeLiteral(e) {
          for (var t = false, n = "'", i = 0; i < e.length; i++) {
            var s = e[i];
            s === "'" ? n += s + s : s === "\\" ? (n += s + s, t = true) : n += s;
          }
          return n += "'", t === true && (n = " E" + n), n;
        }
        _pulseQueryQueue() {
          if (this.readyForQuery === true) if (this.activeQuery = this.queryQueue.shift(), this.activeQuery) {
            this.readyForQuery = false, this.hasExecuted = true;
            let e = this.activeQuery.submit(this.connection);
            e && y.nextTick(() => {
              this.activeQuery.handleError(e, this.connection), this.readyForQuery = true, this._pulseQueryQueue();
            });
          } else this.hasExecuted && (this.activeQuery = null, this.emit("drain"));
        }
        query(e, t, n) {
          var i, s, o, u, c2;
          if (e == null) throw new TypeError(
            "Client was passed a null or undefined query"
          );
          return typeof e.submit == "function" ? (o = e.query_timeout || this.connectionParameters.query_timeout, s = i = e, typeof t == "function" && (i.callback = i.callback || t)) : (o = this.connectionParameters.query_timeout, i = new oo(e, t, n), i.callback || (s = new this._Promise((l, f2) => {
            i.callback = (m, g) => m ? f2(m) : l(g);
          }))), o && (c2 = i.callback, u = setTimeout(() => {
            var l = new Error("Query read timeout");
            y.nextTick(
              () => {
                i.handleError(l, this.connection);
              }
            ), c2(l), i.callback = () => {
            };
            var f2 = this.queryQueue.indexOf(i);
            f2 > -1 && this.queryQueue.splice(f2, 1), this._pulseQueryQueue();
          }, o), i.callback = (l, f2) => {
            clearTimeout(u), c2(l, f2);
          }), this.binary && !i.binary && (i.binary = true), i._result && !i._result._types && (i._result._types = this._types), this._queryable ? this._ending ? (y.nextTick(() => {
            i.handleError(new Error("Client was closed and is not queryable"), this.connection);
          }), s) : (this.queryQueue.push(i), this._pulseQueryQueue(), s) : (y.nextTick(() => {
            i.handleError(new Error("Client has encountered a connection error and is not queryable"), this.connection);
          }), s);
        }
        ref() {
          this.connection.ref();
        }
        unref() {
          this.connection.unref();
        }
        end(e) {
          if (this._ending = true, !this.connection._connecting) if (e) e();
          else return this._Promise.resolve();
          if (this.activeQuery || !this._queryable ? this.connection.stream.destroy() : this.connection.end(), e) this.connection.once("end", e);
          else return new this._Promise((t) => {
            this.connection.once("end", t);
          });
        }
      };
      a(_n, "Client");
      var Ut = _n;
      Ut.Query = oo;
      ao.exports = Ut;
    });
    ho = T((Kp, fo) => {
      "use strict";
      h();
      var _l = ve().EventEmitter, co = a(function() {
      }, "NOOP"), lo = a((r, e) => {
        let t = r.findIndex(e);
        return t === -1 ? void 0 : r.splice(t, 1)[0];
      }, "removeWhere"), Pn = class Pn {
        constructor(e, t, n) {
          this.client = e, this.idleListener = t, this.timeoutId = n;
        }
      };
      a(Pn, "IdleItem");
      var Tn = Pn, Rn = class Rn {
        constructor(e) {
          this.callback = e;
        }
      };
      a(Rn, "PendingItem");
      var qe = Rn;
      function Tl() {
        throw new Error("Release called on client which has already been released to the pool.");
      }
      a(Tl, "throwOnDoubleRelease");
      function Dt(r, e) {
        if (e)
          return { callback: e, result: void 0 };
        let t, n, i = a(function(o, u) {
          o ? t(o) : n(u);
        }, "cb"), s = new r(function(o, u) {
          n = o, t = u;
        }).catch((o) => {
          throw Error.captureStackTrace(o), o;
        });
        return { callback: i, result: s };
      }
      a(Dt, "promisify");
      function Il(r, e) {
        return a(function t(n) {
          n.client = e, e.removeListener("error", t), e.on("error", () => {
            r.log(
              "additional client error after disconnection due to error",
              n
            );
          }), r._remove(e), r.emit("error", n, e);
        }, "idleListener");
      }
      a(Il, "makeIdleListener");
      var Ln = class Ln extends _l {
        constructor(e, t) {
          super(), this.options = Object.assign({}, e), e != null && "password" in e && Object.defineProperty(this.options, "password", {
            configurable: true,
            enumerable: false,
            writable: true,
            value: e.password
          }), e != null && e.ssl && e.ssl.key && Object.defineProperty(this.options.ssl, "key", { enumerable: false }), this.options.max = this.options.max || this.options.poolSize || 10, this.options.min = this.options.min || 0, this.options.maxUses = this.options.maxUses || 1 / 0, this.options.allowExitOnIdle = this.options.allowExitOnIdle || false, this.options.maxLifetimeSeconds = this.options.maxLifetimeSeconds || 0, this.log = this.options.log || function() {
          }, this.Client = this.options.Client || t || ot().Client, this.Promise = this.options.Promise || b.Promise, typeof this.options.idleTimeoutMillis > "u" && (this.options.idleTimeoutMillis = 1e4), this._clients = [], this._idle = [], this._expired = /* @__PURE__ */ new WeakSet(), this._pendingQueue = [], this._endCallback = void 0, this.ending = false, this.ended = false;
        }
        _isFull() {
          return this._clients.length >= this.options.max;
        }
        _isAboveMin() {
          return this._clients.length > this.options.min;
        }
        _pulseQueue() {
          if (this.log("pulse queue"), this.ended) {
            this.log("pulse queue ended");
            return;
          }
          if (this.ending) {
            this.log("pulse queue on ending"), this._idle.length && this._idle.slice().map((t) => {
              this._remove(t.client);
            }), this._clients.length || (this.ended = true, this._endCallback());
            return;
          }
          if (!this._pendingQueue.length) {
            this.log("no queued requests");
            return;
          }
          if (!this._idle.length && this._isFull()) return;
          let e = this._pendingQueue.shift();
          if (this._idle.length) {
            let t = this._idle.pop();
            clearTimeout(
              t.timeoutId
            );
            let n = t.client;
            n.ref && n.ref();
            let i = t.idleListener;
            return this._acquireClient(n, e, i, false);
          }
          if (!this._isFull()) return this.newClient(e);
          throw new Error("unexpected condition");
        }
        _remove(e) {
          let t = lo(
            this._idle,
            (n) => n.client === e
          );
          t !== void 0 && clearTimeout(t.timeoutId), this._clients = this._clients.filter(
            (n) => n !== e
          ), e.end(), this.emit("remove", e);
        }
        connect(e) {
          if (this.ending) {
            let i = new Error("Cannot use a pool after calling end on the pool");
            return e ? e(i) : this.Promise.reject(i);
          }
          let t = Dt(this.Promise, e), n = t.result;
          if (this._isFull() || this._idle.length) {
            if (this._idle.length && y.nextTick(() => this._pulseQueue()), !this.options.connectionTimeoutMillis) return this._pendingQueue.push(new qe(t.callback)), n;
            let i = a((u, c2, l) => {
              clearTimeout(o), t.callback(u, c2, l);
            }, "queueCallback"), s = new qe(i), o = setTimeout(() => {
              lo(
                this._pendingQueue,
                (u) => u.callback === i
              ), s.timedOut = true, t.callback(new Error("timeout exceeded when trying to connect"));
            }, this.options.connectionTimeoutMillis);
            return o.unref && o.unref(), this._pendingQueue.push(s), n;
          }
          return this.newClient(new qe(t.callback)), n;
        }
        newClient(e) {
          let t = new this.Client(this.options);
          this._clients.push(
            t
          );
          let n = Il(this, t);
          this.log("checking client timeout");
          let i, s = false;
          this.options.connectionTimeoutMillis && (i = setTimeout(() => {
            this.log("ending client due to timeout"), s = true, t.connection ? t.connection.stream.destroy() : t.end();
          }, this.options.connectionTimeoutMillis)), this.log("connecting new client"), t.connect((o) => {
            if (i && clearTimeout(i), t.on("error", n), o) this.log("client failed to connect", o), this._clients = this._clients.filter((u) => u !== t), s && (o = new Error("Connection terminated due to connection timeout", { cause: o })), this._pulseQueue(), e.timedOut || e.callback(o, void 0, co);
            else {
              if (this.log("new client connected"), this.options.maxLifetimeSeconds !== 0) {
                let u = setTimeout(() => {
                  this.log("ending client due to expired lifetime"), this._expired.add(t), this._idle.findIndex((l) => l.client === t) !== -1 && this._acquireClient(
                    t,
                    new qe((l, f2, m) => m()),
                    n,
                    false
                  );
                }, this.options.maxLifetimeSeconds * 1e3);
                u.unref(), t.once("end", () => clearTimeout(u));
              }
              return this._acquireClient(t, e, n, true);
            }
          });
        }
        _acquireClient(e, t, n, i) {
          i && this.emit("connect", e), this.emit("acquire", e), e.release = this._releaseOnce(e, n), e.removeListener("error", n), t.timedOut ? i && this.options.verify ? this.options.verify(e, e.release) : e.release() : i && this.options.verify ? this.options.verify(e, (s) => {
            if (s) return e.release(s), t.callback(s, void 0, co);
            t.callback(void 0, e, e.release);
          }) : t.callback(void 0, e, e.release);
        }
        _releaseOnce(e, t) {
          let n = false;
          return (i) => {
            n && Tl(), n = true, this._release(e, t, i);
          };
        }
        _release(e, t, n) {
          if (e.on("error", t), e._poolUseCount = (e._poolUseCount || 0) + 1, this.emit("release", n, e), n || this.ending || !e._queryable || e._ending || e._poolUseCount >= this.options.maxUses) {
            e._poolUseCount >= this.options.maxUses && this.log("remove expended client"), this._remove(e), this._pulseQueue();
            return;
          }
          if (this._expired.has(e)) {
            this.log("remove expired client"), this._expired.delete(e), this._remove(e), this._pulseQueue();
            return;
          }
          let s;
          this.options.idleTimeoutMillis && this._isAboveMin() && (s = setTimeout(() => {
            this.log("remove idle client"), this._remove(e);
          }, this.options.idleTimeoutMillis), this.options.allowExitOnIdle && s.unref()), this.options.allowExitOnIdle && e.unref(), this._idle.push(new Tn(
            e,
            t,
            s
          )), this._pulseQueue();
        }
        query(e, t, n) {
          if (typeof e == "function") {
            let s = Dt(this.Promise, e);
            return x(function() {
              return s.callback(new Error("Passing a function as the first parameter to pool.query is not supported"));
            }), s.result;
          }
          typeof t == "function" && (n = t, t = void 0);
          let i = Dt(this.Promise, n);
          return n = i.callback, this.connect((s, o) => {
            if (s) return n(s);
            let u = false, c2 = a((l) => {
              u || (u = true, o.release(l), n(l));
            }, "onError");
            o.once("error", c2), this.log("dispatching query");
            try {
              o.query(e, t, (l, f2) => {
                if (this.log("query dispatched"), o.removeListener(
                  "error",
                  c2
                ), !u) return u = true, o.release(l), l ? n(l) : n(void 0, f2);
              });
            } catch (l) {
              return o.release(l), n(l);
            }
          }), i.result;
        }
        end(e) {
          if (this.log("ending"), this.ending) {
            let n = new Error("Called end on pool more than once");
            return e ? e(n) : this.Promise.reject(n);
          }
          this.ending = true;
          let t = Dt(this.Promise, e);
          return this._endCallback = t.callback, this._pulseQueue(), t.result;
        }
        get waitingCount() {
          return this._pendingQueue.length;
        }
        get idleCount() {
          return this._idle.length;
        }
        get expiredCount() {
          return this._clients.reduce((e, t) => e + (this._expired.has(t) ? 1 : 0), 0);
        }
        get totalCount() {
          return this._clients.length;
        }
      };
      a(Ln, "Pool");
      var In = Ln;
      fo.exports = In;
    });
    po = {};
    se(po, { default: () => Pl });
    yo = K(() => {
      "use strict";
      h();
      Pl = {};
    });
    mo = T((Zp, Rl) => {
      Rl.exports = { name: "pg", version: "8.8.0", description: "PostgreSQL client - pure javascript & libpq with the same API", keywords: [
        "database",
        "libpq",
        "pg",
        "postgre",
        "postgres",
        "postgresql",
        "rdbms"
      ], homepage: "https://github.com/brianc/node-postgres", repository: { type: "git", url: "git://github.com/brianc/node-postgres.git", directory: "packages/pg" }, author: "Brian Carlson <brian.m.carlson@gmail.com>", main: "./lib", dependencies: { "buffer-writer": "2.0.0", "packet-reader": "1.0.0", "pg-connection-string": "^2.5.0", "pg-pool": "^3.5.2", "pg-protocol": "^1.5.0", "pg-types": "^2.1.0", pgpass: "1.x" }, devDependencies: {
        async: "2.6.4",
        bluebird: "3.5.2",
        co: "4.6.0",
        "pg-copy-streams": "0.3.0"
      }, peerDependencies: { "pg-native": ">=3.0.1" }, peerDependenciesMeta: { "pg-native": { optional: true } }, scripts: { test: "make test-all" }, files: ["lib", "SPONSORS.md"], license: "MIT", engines: { node: ">= 8.0.0" }, gitHead: "c99fb2c127ddf8d712500db2c7b9a5491a178655" };
    });
    bo = T((Jp, wo) => {
      "use strict";
      h();
      var go = ve().EventEmitter, Ll = (it(), O(nt)), Bn = rt(), Ne = wo.exports = function(r, e, t) {
        go.call(this), r = Bn.normalizeQueryConfig(r, e, t), this.text = r.text, this.values = r.values, this.name = r.name, this.callback = r.callback, this.state = "new", this._arrayMode = r.rowMode === "array", this._emitRowEvents = false, this.on("newListener", function(n) {
          n === "row" && (this._emitRowEvents = true);
        }.bind(this));
      };
      Ll.inherits(Ne, go);
      var Bl = { sqlState: "code", statementPosition: "position", messagePrimary: "message", context: "where", schemaName: "schema", tableName: "table", columnName: "column", dataTypeName: "dataType", constraintName: "constraint", sourceFile: "file", sourceLine: "line", sourceFunction: "routine" };
      Ne.prototype.handleError = function(r) {
        var e = this.native.pq.resultErrorFields();
        if (e) for (var t in e) {
          var n = Bl[t] || t;
          r[n] = e[t];
        }
        this.callback ? this.callback(r) : this.emit("error", r), this.state = "error";
      };
      Ne.prototype.then = function(r, e) {
        return this._getPromise().then(
          r,
          e
        );
      };
      Ne.prototype.catch = function(r) {
        return this._getPromise().catch(r);
      };
      Ne.prototype._getPromise = function() {
        return this._promise ? this._promise : (this._promise = new Promise(function(r, e) {
          this._once("end", r), this._once("error", e);
        }.bind(this)), this._promise);
      };
      Ne.prototype.submit = function(r) {
        this.state = "running";
        var e = this;
        this.native = r.native, r.native.arrayMode = this._arrayMode;
        var t = a(function(s, o, u) {
          if (r.native.arrayMode = false, x(function() {
            e.emit("_done");
          }), s) return e.handleError(s);
          e._emitRowEvents && (u.length > 1 ? o.forEach(
            (c2, l) => {
              c2.forEach((f2) => {
                e.emit("row", f2, u[l]);
              });
            }
          ) : o.forEach(function(c2) {
            e.emit("row", c2, u);
          })), e.state = "end", e.emit("end", u), e.callback && e.callback(null, u);
        }, "after");
        if (y.domain && (t = y.domain.bind(t)), this.name) {
          this.name.length > 63 && (console.error("Warning! Postgres only supports 63 characters for query names."), console.error("You supplied %s (%s)", this.name, this.name.length), console.error("This can cause conflicts and silent errors executing queries"));
          var n = (this.values || []).map(Bn.prepareValue);
          if (r.namedQueries[this.name]) {
            if (this.text && r.namedQueries[this.name] !== this.text) {
              let s = new Error(`Prepared statements must be unique - '${this.name}' was used for a different statement`);
              return t(s);
            }
            return r.native.execute(this.name, n, t);
          }
          return r.native.prepare(this.name, this.text, n.length, function(s) {
            return s ? t(s) : (r.namedQueries[e.name] = e.text, e.native.execute(e.name, n, t));
          });
        } else if (this.values) {
          if (!Array.isArray(
            this.values
          )) {
            let s = new Error("Query values must be an array");
            return t(s);
          }
          var i = this.values.map(Bn.prepareValue);
          r.native.query(this.text, i, t);
        } else r.native.query(this.text, t);
      };
    });
    Eo = T((rd, So) => {
      "use strict";
      h();
      var Fl = (yo(), O(po)), Ml = _t(), td = mo(), xo = ve().EventEmitter, kl = (it(), O(nt)), Ol = Lt(), vo = bo(), Y = So.exports = function(r) {
        xo.call(this), r = r || {}, this._Promise = r.Promise || b.Promise, this._types = new Ml(r.types), this.native = new Fl({ types: this._types }), this._queryQueue = [], this._ending = false, this._connecting = false, this._connected = false, this._queryable = true;
        var e = this.connectionParameters = new Ol(r);
        this.user = e.user, Object.defineProperty(this, "password", { configurable: true, enumerable: false, writable: true, value: e.password }), this.database = e.database, this.host = e.host, this.port = e.port, this.namedQueries = {};
      };
      Y.Query = vo;
      kl.inherits(Y, xo);
      Y.prototype._errorAllQueries = function(r) {
        let e = a((t) => {
          y.nextTick(() => {
            t.native = this.native, t.handleError(r);
          });
        }, "enqueueError");
        this._hasActiveQuery() && (e(this._activeQuery), this._activeQuery = null), this._queryQueue.forEach(e), this._queryQueue.length = 0;
      };
      Y.prototype._connect = function(r) {
        var e = this;
        if (this._connecting) {
          y.nextTick(() => r(new Error("Client has already been connected. You cannot reuse a client.")));
          return;
        }
        this._connecting = true, this.connectionParameters.getLibpqConnectionString(function(t, n) {
          if (t) return r(t);
          e.native.connect(n, function(i) {
            if (i) return e.native.end(), r(i);
            e._connected = true, e.native.on("error", function(s) {
              e._queryable = false, e._errorAllQueries(s), e.emit("error", s);
            }), e.native.on("notification", function(s) {
              e.emit("notification", { channel: s.relname, payload: s.extra });
            }), e.emit("connect"), e._pulseQueryQueue(true), r();
          });
        });
      };
      Y.prototype.connect = function(r) {
        if (r) {
          this._connect(r);
          return;
        }
        return new this._Promise((e, t) => {
          this._connect((n) => {
            n ? t(n) : e();
          });
        });
      };
      Y.prototype.query = function(r, e, t) {
        var n, i, s, o, u;
        if (r == null) throw new TypeError("Client was passed a null or undefined query");
        if (typeof r.submit == "function") s = r.query_timeout || this.connectionParameters.query_timeout, i = n = r, typeof e == "function" && (r.callback = e);
        else if (s = this.connectionParameters.query_timeout, n = new vo(r, e, t), !n.callback) {
          let c2, l;
          i = new this._Promise((f2, m) => {
            c2 = f2, l = m;
          }), n.callback = (f2, m) => f2 ? l(f2) : c2(m);
        }
        return s && (u = n.callback, o = setTimeout(() => {
          var c2 = new Error(
            "Query read timeout"
          );
          y.nextTick(() => {
            n.handleError(c2, this.connection);
          }), u(c2), n.callback = () => {
          };
          var l = this._queryQueue.indexOf(n);
          l > -1 && this._queryQueue.splice(l, 1), this._pulseQueryQueue();
        }, s), n.callback = (c2, l) => {
          clearTimeout(o), u(c2, l);
        }), this._queryable ? this._ending ? (n.native = this.native, y.nextTick(() => {
          n.handleError(
            new Error("Client was closed and is not queryable")
          );
        }), i) : (this._queryQueue.push(n), this._pulseQueryQueue(), i) : (n.native = this.native, y.nextTick(() => {
          n.handleError(new Error("Client has encountered a connection error and is not queryable"));
        }), i);
      };
      Y.prototype.end = function(r) {
        var e = this;
        this._ending = true, this._connected || this.once("connect", this.end.bind(this, r));
        var t;
        return r || (t = new this._Promise(function(n, i) {
          r = a((s) => s ? i(s) : n(), "cb");
        })), this.native.end(function() {
          e._errorAllQueries(new Error("Connection terminated")), y.nextTick(() => {
            e.emit("end"), r && r();
          });
        }), t;
      };
      Y.prototype._hasActiveQuery = function() {
        return this._activeQuery && this._activeQuery.state !== "error" && this._activeQuery.state !== "end";
      };
      Y.prototype._pulseQueryQueue = function(r) {
        if (this._connected && !this._hasActiveQuery()) {
          var e = this._queryQueue.shift();
          if (!e) {
            r || this.emit("drain");
            return;
          }
          this._activeQuery = e, e.submit(this);
          var t = this;
          e.once("_done", function() {
            t._pulseQueryQueue();
          });
        }
      };
      Y.prototype.cancel = function(r) {
        this._activeQuery === r ? this.native.cancel(function() {
        }) : this._queryQueue.indexOf(r) !== -1 && this._queryQueue.splice(this._queryQueue.indexOf(r), 1);
      };
      Y.prototype.ref = function() {
      };
      Y.prototype.unref = function() {
      };
      Y.prototype.setTypeParser = function(r, e, t) {
        return this._types.setTypeParser(
          r,
          e,
          t
        );
      };
      Y.prototype.getTypeParser = function(r, e) {
        return this._types.getTypeParser(r, e);
      };
    });
    Fn = T((sd, Ao) => {
      "use strict";
      h();
      Ao.exports = Eo();
    });
    ot = T((ad, at) => {
      "use strict";
      h();
      var Ul = uo(), Dl = tt(), Ql = An(), ql = ho(), { DatabaseError: Nl } = vn(), Wl = a(
        (r) => {
          var e;
          return e = class extends ql {
            constructor(n) {
              super(n, r);
            }
          }, a(e, "BoundPool"), e;
        },
        "poolFactory"
      ), Mn = a(
        function(r) {
          this.defaults = Dl, this.Client = r, this.Query = this.Client.Query, this.Pool = Wl(this.Client), this._pools = [], this.Connection = Ql, this.types = Je(), this.DatabaseError = Nl;
        },
        "PG"
      );
      typeof y.env.NODE_PG_FORCE_NATIVE < "u" ? at.exports = new Mn(Fn()) : (at.exports = new Mn(Ul), Object.defineProperty(at.exports, "native", {
        configurable: true,
        enumerable: false,
        get() {
          var r = null;
          try {
            r = new Mn(Fn());
          } catch (e) {
            if (e.code !== "MODULE_NOT_FOUND") throw e;
          }
          return Object.defineProperty(at.exports, "native", { value: r }), r;
        }
      }));
    });
    h();
    h();
    h();
    da = Object.defineProperty;
    ya = Object.defineProperties;
    ma = Object.getOwnPropertyDescriptors;
    oi = Object.getOwnPropertySymbols;
    ga = Object.prototype.hasOwnProperty;
    wa = Object.prototype.propertyIsEnumerable;
    ai = a(
      (r, e, t) => e in r ? da(r, e, { enumerable: true, configurable: true, writable: true, value: t }) : r[e] = t,
      "__defNormalProp"
    );
    ba = a((r, e) => {
      for (var t in e || (e = {})) ga.call(e, t) && ai(r, t, e[t]);
      if (oi) for (var t of oi(e)) wa.call(e, t) && ai(r, t, e[t]);
      return r;
    }, "__spreadValues");
    xa = a((r, e) => ya(r, ma(e)), "__spreadProps");
    va = 1008e3;
    ui = new Uint8Array(
      new Uint16Array([258]).buffer
    )[0] === 2;
    Sa = new TextDecoder();
    Yt = new TextEncoder();
    pt = Yt.encode("0123456789abcdef");
    dt = Yt.encode("0123456789ABCDEF");
    Ea = Yt.encode("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/");
    ci = Ea.slice();
    ci[62] = 45;
    ci[63] = 95;
    a(Aa, "_toHex");
    a(Ca, "_toHexChunked");
    a(li, "toHex");
    h();
    h();
    Zt = class Zt2 {
      constructor(e, t, n) {
        E(this, "execute", e);
        E(this, "queryData", t);
        E(this, "opts", n);
      }
      then(e, t) {
        return this.execute(this.queryData, this.opts).then(e, t);
      }
      catch(e) {
        return this.execute(
          this.queryData,
          this.opts
        ).catch(e);
      }
      finally(e) {
        return this.execute(this.queryData, this.opts).finally(e);
      }
    };
    a(Zt, "NeonQueryPromise");
    xe = Zt;
    mt = class mt2 {
      constructor(e, t) {
        E(this, "strings", e);
        E(this, "values", t);
      }
      toParameterizedQuery(e = {
        query: "",
        params: []
      }) {
        let { strings: t, values: n } = this;
        for (let i = 0, s = t.length; i < s; i++) if (e.query += t[i], i < n.length) {
          let o = n[i];
          if (o instanceof $e) e.query += o.sql;
          else if (o instanceof xe) if (o.queryData instanceof mt2) o.queryData.toParameterizedQuery(e);
          else {
            if (o.queryData.params?.length) throw new Error("This query is not composable");
            e.query += o.queryData.query;
          }
          else {
            let { params: u } = e;
            u.push(o), e.query += "$" + u.length, (o instanceof d || ArrayBuffer.isView(o)) && (e.query += "::bytea");
          }
        }
        return e;
      }
    };
    a(mt, "SqlTemplate");
    je = mt;
    Jt = class Jt2 {
      constructor(e) {
        E(this, "sql", e);
      }
    };
    a(Jt, "UnsafeRawSql");
    $e = Jt;
    h();
    a(gt, "warnIfBrowser");
    h();
    h();
    wt = class wt2 extends Error {
      constructor(t) {
        super(t);
        E(this, "name", "NeonDbError");
        E(this, "severity");
        E(this, "code");
        E(this, "detail");
        E(this, "hint");
        E(this, "position");
        E(this, "internalPosition");
        E(
          this,
          "internalQuery"
        );
        E(this, "where");
        E(this, "schema");
        E(this, "table");
        E(this, "column");
        E(this, "dataType");
        E(this, "constraint");
        E(this, "file");
        E(this, "line");
        E(this, "routine");
        E(this, "sourceError");
        "captureStackTrace" in Error && typeof Error.captureStackTrace == "function" && Error.captureStackTrace(this, wt2);
      }
    };
    a(
      wt,
      "NeonDbError"
    );
    N = wt;
    fi = ["severity", "code", "detail", "hint", "position", "internalPosition", "internalQuery", "where", "schema", "table", "column", "dataType", "constraint", "file", "line", "routine"];
    a(hi, "URLFromPgConnectionString");
    a(_a, "pgConnectionStringFromURL");
    Ta = ["connectionString", "user", "username", "password", "host", "hostname", "port", "database"];
    Ia = { database: "pathname", user: "username", host: "hostname" };
    a(pi, "mergeConnectionParams");
    a(di, "resolveConnectionParams");
    Ge();
    h();
    vt = "pkg:npm/%40neondatabase/serverless@1.2.2";
    ps = we(_t());
    ds = we(rt());
    cs = "transaction() expects an array of queries, or a function returning an array of queries";
    a(Wu, "encodeBuffersAsBytea");
    a(ls, "stringToWellFormed");
    a(
      fs,
      "prepareQuery"
    );
    a(ys, "neon");
    a(hs, "processQueryResult");
    a(Hu, "getAuthToken");
    h();
    h();
    _o = we(ot());
    h();
    Co = we(ot());
    kn = class kn2 extends Co.Client {
      constructor(t) {
        let n = typeof t == "string" ? { connectionString: t } : {
          ...t,
          ...t && "password" in t ? { password: t.password } : {}
        };
        super({ fallback_application_name: vt, ...n });
        E(this, "config", t);
      }
      get neonConfig() {
        return this.connection.stream;
      }
      connect(t) {
        let { neonConfig: n } = this;
        n.forceDisablePgSSL && (this.ssl = this.connection.ssl = false), this.ssl && n.useSecureWebSocket && console.warn("SSL is enabled for both Postgres (e.g. ?sslmode=require in the connection string + forceDisablePgSSL = false) and the WebSocket tunnel (useSecureWebSocket = true). Double encryption will increase latency and CPU usage. It may be appropriate to disable SSL in the Postgres connection parameters or set forceDisablePgSSL = true.");
        let i = typeof this.config != "string" && this.config?.host !== void 0 || typeof this.config != "string" && this.config?.connectionString !== void 0 || y.env.PGHOST !== void 0, s = y.env.USER ?? y.env.USERNAME;
        if (!i && this.host === "localhost" && this.user === s && this.database === s && this.password === null) throw new Error(`No database host or connection string was set, and key parameters have default values (host: localhost, user: ${s}, db: ${s}, password: null). Is an environment variable missing? Alternatively, if you intended to connect with these parameters, please set the host to 'localhost' explicitly.`);
        let o = super.connect(
          t
        ), u = n.pipelineTLS && this.ssl, c2 = n.pipelineConnect === "password";
        if (!u && !n.pipelineConnect) return o;
        let l = this.connection;
        if (u && l.on("connect", () => l.stream.emit("data", "S")), c2) {
          l.removeAllListeners("authenticationCleartextPassword"), l.removeAllListeners("readyForQuery"), l.once("readyForQuery", () => l.on("readyForQuery", this._handleReadyForQuery.bind(this)));
          let f2 = this.password, m = Promise.resolve(typeof f2 == "function" ? f2() : f2), g = this.ssl ? "sslconnect" : "connect";
          l.on(g, () => {
            this.neonConfig.disableWarningInBrowsers || gt(), m.then((w) => {
              this.password = w, this._handleAuthCleartextPassword(), this._handleReadyForQuery();
            }).catch(
              (w) => l.emit("error", w)
            );
          });
        }
        return o;
      }
      async _handleAuthSASLContinue(t) {
        if (typeof crypto > "u" || crypto.subtle === void 0 || crypto.subtle.importKey === void 0) throw new Error("Cannot use SASL auth when `crypto.subtle` is not defined");
        let n = crypto.subtle, i = this.saslSession, s = this.password, o = t.data;
        if (i.message !== "SASLInitialResponse" || typeof s != "string" || typeof o != "string") throw new Error("SASL: protocol error");
        let u = Object.fromEntries(o.split(",").map((J) => {
          if (!/^.=/.test(J)) throw new Error("SASL: Invalid attribute pair entry");
          let ie = J[0], Qt = J.substring(2);
          return [ie, Qt];
        })), c2 = u.r, l = u.s, f2 = u.i;
        if (!c2 || !/^[!-+--~]+$/.test(c2))
          throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: nonce missing/unprintable");
        if (!l || !/^(?:[a-zA-Z0-9+/]{4})*(?:[a-zA-Z0-9+/]{2}==|[a-zA-Z0-9+/]{3}=)?$/.test(l)) throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: salt missing/not base64");
        if (!f2 || !/^[1-9][0-9]*$/.test(f2)) throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: missing/invalid iteration count");
        if (!c2.startsWith(
          i.clientNonce
        )) throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: server nonce does not start with client nonce");
        if (c2.length === i.clientNonce.length) throw new Error("SASL: SCRAM-SERVER-FIRST-MESSAGE: server nonce is too short");
        let m = parseInt(f2, 10), g = d.from(l, "base64"), w = new TextEncoder(), S3 = w.encode(s), k = await n.importKey("raw", S3, { name: "HMAC", hash: { name: "SHA-256" } }, false, ["sign"]), Q2 = new Uint8Array(await n.sign("HMAC", k, d.concat([g, d.from([0, 0, 0, 1])]))), he = Q2;
        for (var I = 0; I < m - 1; I++) Q2 = new Uint8Array(await n.sign("HMAC", k, Q2)), he = d.from(he.map((J, ie) => he[ie] ^ Q2[ie]));
        let C2 = he, re = await n.importKey("raw", C2, { name: "HMAC", hash: { name: "SHA-256" } }, false, ["sign"]), ne = new Uint8Array(await n.sign("HMAC", re, w.encode("Client Key"))), j = await n.digest("SHA-256", ne), oe = "n=*,r=" + i.clientNonce, ae = "r=" + c2 + ",s=" + l + ",i=" + m, me = "c=biws,r=" + c2, R2 = oe + "," + ae + "," + me, $ = await n.importKey("raw", j, { name: "HMAC", hash: { name: "SHA-256" } }, false, ["sign"]);
        var Ee = new Uint8Array(await n.sign("HMAC", $, w.encode(R2))), ue = d.from(ne.map((J, ie) => ne[ie] ^ Ee[ie])), Te = ue.toString("base64");
        let ce = await n.importKey("raw", C2, { name: "HMAC", hash: { name: "SHA-256" } }, false, ["sign"]), G = await n.sign("HMAC", ce, w.encode("Server Key")), q = await n.importKey("raw", G, { name: "HMAC", hash: { name: "SHA-256" } }, false, ["sign"]);
        var ge = d.from(await n.sign("HMAC", q, w.encode(R2)));
        i.message = "SASLResponse", i.serverSignature = ge.toString("base64"), i.response = me + ",p=" + Te, this.connection.sendSCRAMClientFinalMessage(
          this.saslSession.response
        );
      }
    };
    a(kn, "NeonClient");
    ut = kn;
    Ge();
    To = we(Lt());
    Hl = ["options", "application_name", "fallback_application_name", "replication", "statement_timeout", "lock_timeout", "idle_in_transaction_session_timeout", "query_timeout"];
    Un = class Un2 extends _o.Pool {
      constructor() {
        super(...arguments);
        E(this, "Client", ut);
        E(this, "hasFetchUnsupportedListeners", false);
        E(this, "addListener", this.on);
      }
      on(t, n) {
        return t !== "error" && (this.hasFetchUnsupportedListeners = true), super.on(t, n);
      }
      query(t, n, i) {
        if (!de.poolQueryViaFetch || this.hasFetchUnsupportedListeners || typeof t == "function") return super.query(
          t,
          n,
          i
        );
        let s;
        try {
          s = new To.default(this.options);
        } catch {
          return super.query(t, n, i);
        }
        if (Hl.some((c2) => s[c2]))
          return super.query(t, n, i);
        typeof n == "function" && (i = n, n = void 0);
        let o = a(async () => {
          let c2 = encodeURIComponent, l = encodeURI, f2 = `postgresql://${c2(s.user)}@${c2(s.host)}/${l(s.database)}`;
          return ys(f2, { password: s.password ?? void 0, fullResults: true, arrayMode: t.rowMode === "array" }).query(typeof t == "string" ? t : t.text, n ?? t.values ?? [], { types: t.types ?? this.options?.types });
        }, "queryViaFetch"), u = new this.Promise((c2) => c2(o()));
        if (i) {
          u.then(
            (c2) => i(void 0, c2),
            (c2) => i(c2)
          );
          return;
        }
        return u;
      }
    };
    a(Un, "NeonPool");
    Ge();
    ct = we(ot());
    h();
    Io = we(Ir());
    a(jl, "toConnectionOptions");
    a($l, "toClientConfig");
    a(
      Gl,
      "parseIntoClientConfig"
    );
    export_DatabaseError = ct.DatabaseError;
    export_defaults = ct.defaults;
    export_escapeIdentifier = ct.escapeIdentifier;
    export_escapeLiteral = ct.escapeLiteral;
    export_types = ct.types;
  }
});

// node_modules/postgres/src/errors.js
function connection(code, options, host, port) {
  const address = options.path || host, error2 = Object.assign(
    new Error("write " + code + " " + (options.path || host + ":" + port)),
    { code, errno: code, address },
    options.path ? {} : { port }
  );
  Error.captureStackTrace(error2, connection);
  return error2;
}
function postgres(x2) {
  const error2 = new PostgresError(x2);
  Error.captureStackTrace(error2, postgres);
  return error2;
}
function generic(code, message) {
  const error2 = Object.assign(new Error(code + ": " + message), { code });
  Error.captureStackTrace(error2, generic);
  return error2;
}
function notSupported(x2) {
  const error2 = Object.assign(new Error(x2 + " (B) is not supported"), { code: "MESSAGE_NOT_SUPPORTED", name: x2 });
  Error.captureStackTrace(error2, notSupported);
  return error2;
}
function queryError(error2, q, debug) {
  if (!error2 || typeof error2 !== "object")
    error2 = new Error(error2);
  if (!q || "query" in error2)
    return error2;
  const built = q.built;
  Object.defineProperties(error2, {
    query: { value: built ? built.text : q.strings[0], enumerable: !!debug, configurable: true, writable: true },
    parameters: { value: built ? built.values : [], enumerable: !!debug, configurable: true, writable: true },
    args: { value: q.args, enumerable: !!debug, configurable: true, writable: true },
    types: { value: built ? built.oids : [], enumerable: !!debug, configurable: true, writable: true }
  });
  return error2;
}
var PostgresError, Errors;
var init_errors = __esm({
  "node_modules/postgres/src/errors.js"() {
    PostgresError = class extends Error {
      constructor(x2) {
        super(typeof x2 === "string" ? x2 : x2 && x2.message);
        this.name = this.constructor.name;
        x2 && typeof x2 === "object" && Object.assign(this, x2);
      }
      toJSON() {
        return { ...this, message: this.message };
      }
    };
    Errors = {
      connection,
      postgres,
      generic,
      notSupported
    };
  }
});

// node_modules/postgres/src/types.js
function parseBytea(x2) {
  if (x2.startsWith("\\x"))
    return Buffer.from(x2.slice(2), "hex");
  return Buffer.from(x2.replace(
    /\\(?:\\|[0-3][0-7]{2})/g,
    (escape) => escape.length === 2 ? "\\" : String.fromCharCode(parseInt(escape.slice(1), 8))
  ), "latin1");
}
function bytes(x2, i, end) {
  return Buffer.from(x2.subarray(i, end));
}
function binaryArray(read2) {
  return function(x2, i) {
    const dims = int32(x2, i);
    if (dims === 0)
      return [];
    const sizes = new Array(dims);
    for (let d3 = 0; d3 < dims; d3++)
      sizes[d3] = int32(x2, i + 12 + d3 * 8);
    let at = i + 12 + dims * 8;
    return level(0);
    function level(d3) {
      const n = sizes[d3], xs2 = new Array(n);
      if (d3 < dims - 1) {
        for (let k = 0; k < n; k++)
          xs2[k] = level(d3 + 1);
        return xs2;
      }
      for (let k = 0; k < n; k++) {
        const length = int32(x2, at);
        at += 4;
        if (length === -1) {
          xs2[k] = null;
        } else {
          xs2[k] = read2(x2, at);
          at += length;
        }
      }
      return xs2;
    }
  };
}
function int32(x2, i) {
  return x2[i] << 24 | x2[i + 1] << 16 | x2[i + 2] << 8 | x2[i + 3];
}
function integer(x2, i, end) {
  const negative = x2[i] === 45;
  let n = 0;
  for (negative && i++; i < end; i++)
    n = n * 10 + x2[i] - 48;
  return negative ? -n : n;
}
function boolean(x2, i) {
  return x2[i] === 116;
}
function digits(x2, i, n) {
  let v2 = 0;
  for (const end = i + n; i < end; i++) {
    const d3 = x2[i] - 48;
    if (d3 < 0 || d3 > 9)
      return -1;
    v2 = v2 * 10 + d3;
  }
  return v2;
}
function clock(x2, i, end, zoned) {
  const year = digits(x2, i, 4);
  if (year < 1e3 || x2[i + 4] !== 45 || x2[i + 7] !== 45)
    return NaN;
  const month = digits(x2, i + 5, 2), day = digits(x2, i + 8, 2);
  if (end - i === 10)
    return zoned || month < 1 || day < 1 ? NaN : Date.UTC(year, month - 1, day);
  if (x2[i + 10] !== 32 || x2[i + 13] !== 58 || x2[i + 16] !== 58)
    return NaN;
  const hour = digits(x2, i + 11, 2), minute = digits(x2, i + 14, 2), second = digits(x2, i + 17, 2);
  let at = i + 19, ms = 0;
  if (x2[at] === 46) {
    let scale = 100;
    for (at++; at < end && x2[at] >= 48 && x2[at] <= 57; at++) {
      ms += (x2[at] - 48) * scale;
      scale = scale / 10 | 0;
    }
  }
  let offset = 0;
  if (zoned) {
    const sign = x2[at];
    if (sign !== 43 && sign !== 45 || end - at !== 3 && (end - at !== 6 || x2[at + 3] !== 58))
      return NaN;
    offset = digits(x2, at + 1, 2) * 60 + (end - at === 6 ? digits(x2, at + 4, 2) : 0);
    if (offset < 0 || digits(x2, at + 1, 2) < 0 || end - at === 6 && digits(x2, at + 4, 2) < 0)
      return NaN;
    sign === 45 && (offset = -offset);
    at = end;
  }
  if (at !== end || month < 1 || day < 1 || hour < 0 || minute < 0 || second < 0)
    return NaN;
  return Date.UTC(year, month - 1, day, hour, minute, second, ms) - offset * 6e4;
}
function timestamptz(x2, i, end) {
  const t = clock(x2, i, end, true);
  return Number.isNaN(t) ? parseTimestamptz(latin1(x2, i, end)) : new Date(t);
}
function utcStamp(x2, i, end) {
  const t = clock(x2, i, end, false);
  return Number.isNaN(t) ? parseDate(latin1(x2, i, end)) : new Date(t);
}
function Types(options = {}) {
  const parsers = {}, serializers = {}, elements = {}, decoders = {}, undefinedValue = options.transform && options.transform.undefined;
  Object.entries(arrays).forEach(([oid, array]) => elements[array] = [+oid, +oid === 603 ? ";" : ","]);
  register(options.infer === false ? shapedTypes : types);
  Object.assign(parsers, dates);
  options.infer === false && (parsers[1114] = parseDate);
  const custom = Object.values(options.types || {}), named = custom.filter((x2) => [x2.to].concat(x2.from || []).some((y2) => typeof y2 === "string")), oids = {}, own3 = /* @__PURE__ */ new Set();
  register(custom.filter((x2) => !named.includes(x2)));
  custom.forEach((x2) => [x2.to].concat(x2.from || []).forEach((oid) => own3.add(oid)));
  const keys = options.transform && options.transform.json && options.transform.column.to;
  keys && [114, 3802].forEach((oid) => own3.has(oid) || (serializers[oid] = renamed(serializers[oid], keys)));
  const bases = {};
  return {
    parser,
    decoder,
    known,
    unknown: unknown2,
    binary,
    serializer,
    load,
    infer,
    resolve,
    named: named.length > 0,
    plain: !custom.some((x2) => x2.serialize),
    parsers,
    serializers
  };
  function binary(oid) {
    if (own3.has(oid))
      return null;
    if (oid === 17)
      return parsers[17] === types.bytea.parse ? bytes : null;
    const element = elementsOf[oid];
    return element !== void 0 && !own3.has(element) && (element !== 20 || !(20 in parsers)) ? readers[element] : null;
  }
  function unknown2(oids2) {
    for (let i = 0; i < oids2.length; i++) {
      const oid = oids2[i];
      if (oid >= 16384 && !(oid in parsers) && !(oid in serializers) && !(oid in elements) && !(oid in bases))
        return true;
    }
    return false;
  }
  function known(oid) {
    return oid in serializers || oid in elements;
  }
  function resolve(type) {
    return typeof type === "string" ? oids[type] || 0 : type;
  }
  function decoder(oid, parse3) {
    return parse3 === number && (oid === 21 || oid === 23 || oid === 26) ? integer : parse3 === bool && oid === 16 ? boolean : parse3 === parseTimestamptz && oid === 1184 ? timestamptz : parse3 === parseDate && (oid === 1114 || oid === 1082) ? utcStamp : oid in decoders && decoders[oid].parse === parse3 ? decoders[oid].decode : null;
  }
  function register(xs2) {
    Object.values(xs2).forEach((x2) => {
      const from = [].concat(x2.from || []);
      x2.parse && from.forEach((oid) => parsers[oid] = x2.parse);
      x2.parse && x2.decode && from.forEach((oid) => decoders[oid] = x2);
      if (x2.serialize) {
        serializers[x2.to] = x2.serialize;
        from.forEach((oid) => serializers[oid] = x2.serialize);
      }
    });
  }
  function parser(oid) {
    if (oid in parsers)
      return parsers[oid];
    if (oid in bases)
      return parsers[oid] = parser(bases[oid]);
    if (oid in elements) {
      const [element, delimiter] = elements[oid], parse3 = parser(element);
      return parsers[oid] = (x2) => parseArray(x2, parse3 === identity ? null : parse3, delimiter);
    }
    return identity;
  }
  function serializer(oid) {
    if (oid in serializers)
      return serializers[oid];
    if (oid in bases)
      return serializers[oid] = serializer(bases[oid]);
    if (oid in elements) {
      const [element, delimiter] = elements[oid], serialize = serializer(element);
      return serializers[oid] = (xs2) => Array.isArray(xs2) ? serializeArray(xs2, serialize, delimiter, undefinedValue) : serialize(xs2);
    }
    return string;
  }
  function load(run2) {
    return Promise.all([fetched(run2), named.length && names(run2)]);
  }
  async function names(run2) {
    const wanted = [...new Set(named.flatMap((x2) => [x2.to].concat(x2.from || [])).filter((x2) => typeof x2 === "string"))], list = wanted.map((x2) => "'" + x2.split(".").pop().replace(/'/g, "''") + "'").join(","), rows = await run2(
      "select t.oid::int, t.typarray::int as array, t.typdelim as delimiter, t.typname as name, n.nspname as schema, pg_catalog.pg_type_is_visible(t.oid) as visible from pg_catalog.pg_type t join pg_catalog.pg_namespace n on n.oid = t.typnamespace where t.typname in (" + list + ")"
    ), missing = [];
    wanted.forEach((x2) => {
      const [schema, name] = x2.includes(".") ? x2.split(".") : [null, x2], row = rows.find((r) => r.name === name && (schema ? r.schema === schema : r.visible));
      row ? (oids[x2] = row.oid, row.array && !(row.array in elements) && (elements[row.array] = [row.oid, row.delimiter])) : missing.push(x2);
    });
    if (missing.length) {
      throw Errors.generic("TYPE_NOT_FOUND", missing.length > 1 ? "The types " + missing.join(", ") + " do not exist" : "The type " + missing[0] + " does not exist");
    }
    register(named.map((x2) => ({ ...x2, to: resolve(x2.to), from: [].concat(x2.from || []).map(resolve) })));
    named.forEach((x2) => [x2.to].concat(x2.from || []).forEach((y2) => own3.add(resolve(y2))));
  }
  function fetched(run2) {
    return run2(
      "select oid::int, typelem::int as element, typdelim as delimiter, typbasetype::int as base, typtype as kind from pg_catalog.pg_type where typtype = 'd' or (typcategory = 'A' and oid >= 16384)"
    ).then((rows) => rows.forEach(({ oid, element, delimiter, base, kind }) => {
      if (oid in parsers || oid in serializers)
        return;
      kind === "d" ? bases[oid] = base : element && !(oid in elements) && (elements[oid] = [element, delimiter]);
    }));
  }
}
function infer(x2) {
  return x2 instanceof Parameter ? x2.type : x2 instanceof Date ? 1184 : x2 instanceof Uint8Array ? 17 : temporal(x2) ? temporals.get(x2[Symbol.toStringTag])[0] : x2 === true || x2 === false ? 16 : typeof x2 === "bigint" ? 20 : Array.isArray(x2) ? arrays[infer(x2[0])] || 0 : 0;
}
function parseArray(x2, parse3, delimiter = ",") {
  let i = x2[0] === "[" ? x2.indexOf("=") + 1 : 0;
  return level();
  function level() {
    const xs2 = [];
    i++;
    while (i < x2.length && x2[i] !== "}") {
      if (x2[i] === "{") {
        xs2.push(level());
      } else if (x2[i] === '"') {
        let s = "";
        for (i++; x2[i] !== '"'; i++)
          s += x2[i] === "\\" ? x2[++i] : x2[i];
        i++;
        xs2.push(parse3 ? parse3(s) : s);
      } else {
        const start2 = i;
        while (x2[i] !== delimiter && x2[i] !== "}")
          i++;
        const s = x2.slice(start2, i);
        xs2.push(s === "NULL" ? null : parse3 ? parse3(s) : s);
      }
      x2[i] === delimiter && i++;
    }
    i++;
    return xs2;
  }
}
function serializeArray(xs2, serialize = string, delimiter = ",", undefinedValue) {
  const items = new Array(xs2.length);
  for (let i = 0; i < items.length; i++) {
    let x2 = xs2[i];
    const typed = x2 instanceof Parameter;
    typed && (x2 = x2.value);
    x2 === void 0 && (x2 = undefinedValue);
    if (x2 === void 0)
      throw Errors.generic("UNDEFINED_VALUE", "Undefined values are not allowed");
    items[i] = Array.isArray(x2) && !typed ? serializeArray(x2, serialize, delimiter, undefinedValue) : x2 === null ? "NULL" : '"' + ("" + serialize(x2)).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  }
  return "{" + items.join(delimiter) + "}";
}
function serializeDate(x2) {
  if (x2 === Infinity || x2 === -Infinity)
    return x2 === Infinity ? "infinity" : "-infinity";
  if (temporal(x2))
    return serializeTemporal(x2);
  const date = x2 instanceof Date ? x2 : new Date(x2), iso = date.toISOString(), year = date.getUTCFullYear();
  return year > 0 && year < 1e4 ? iso : String(year > 0 ? year : 1 - year).padStart(4, "0") + iso.slice(-20) + (year > 0 ? "" : " BC");
}
function temporal(x2) {
  return x2 !== null && typeof x2 === "object" && temporals.has(x2[Symbol.toStringTag]);
}
function serializeTemporal(x2) {
  return temporals.get(x2[Symbol.toStringTag])[1](x2);
}
function years(iso) {
  const end = iso.indexOf("-", 1), year = +iso.slice(0, end);
  return year > 0 && year < 1e4 ? iso : String(year > 0 ? year : 1 - year).padStart(4, "0") + iso.slice(end) + (year > 0 ? "" : " BC");
}
function parts(x2) {
  const m = x2.match(timestamp);
  if (!m)
    return null;
  const year = m[12] ? 1 - m[1] : +m[1], ms = m[7] ? +(m[7] + "00").slice(0, 3) : 0, offset = m[8] ? (m[8] === "-" ? -1 : 1) * ((m[9] * 60 + +(m[10] || 0)) * 60 + +(m[11] || 0)) * 1e3 : 0;
  return { year, month: m[2] - 1, day: +m[3], hour: +(m[4] || 0), minute: +(m[5] || 0), second: +(m[6] || 0), ms, offset };
}
function infinite(x2) {
  return x2 === "infinity" ? Infinity : x2 === "-infinity" ? -Infinity : null;
}
function utc(x2) {
  const date = new Date(Date.UTC(2e3, x2.month, x2.day, x2.hour, x2.minute, x2.second, x2.ms));
  date.setUTCFullYear(x2.year);
  return date;
}
function plain(x2) {
  const n = x2.length;
  return x2.charCodeAt(0) !== 48 && x2.charCodeAt(n - 1) !== 67 && !(x2.charCodeAt(n - 3) === 58 && x2.charCodeAt(n - 6) === 58) && x2.charCodeAt(0) !== 45 && x2.charCodeAt(0) !== 105;
}
function parseTimestamptz(x2) {
  if (plain(x2))
    return new Date(x2);
  const p2 = infinite(x2) || parts(x2);
  if (!p2)
    return new Date(x2);
  if (typeof p2 === "number")
    return p2;
  const date = utc(p2);
  date.setTime(date.getTime() - p2.offset);
  return date;
}
function parseDate(x2) {
  const p2 = infinite(x2) || parts(x2);
  return !p2 ? new Date(x2) : typeof p2 === "number" ? p2 : utc(p2);
}
function parseTimestamp(x2) {
  const p2 = infinite(x2) || parts(x2);
  if (!p2 || typeof p2 === "number")
    return p2 || new Date(x2);
  if (p2.year >= 100)
    return new Date(p2.year, p2.month, p2.day, p2.hour, p2.minute, p2.second, p2.ms);
  const date = new Date(2e3, 0, 1);
  date.setFullYear(p2.year, p2.month, p2.day);
  date.setHours(p2.hour, p2.minute, p2.second, p2.ms);
  return date;
}
function renamed(serialize, fn) {
  return (x2) => serialize(rename(x2, fn));
}
function rename(x2, fn) {
  if (Array.isArray(x2))
    return x2.map((x3) => rename(x3, fn));
  if (x2 === null || typeof x2 !== "object" || Object.getPrototypeOf(x2) !== Object.prototype && Object.getPrototypeOf(x2) !== null)
    return x2;
  const out = {};
  for (const k in x2)
    Object.hasOwn(x2, k) && Object.defineProperty(out, fn(k), { value: rename(x2[k], fn), enumerable: true, writable: true, configurable: true });
  return out;
}
function createJsonTransform(fn) {
  jsonTransform.keys = true;
  return jsonTransform;
  function jsonTransform(x2, column2) {
    return typeof x2 === "object" && x2 !== null && (column2.type === 114 || column2.type === 3802) ? Array.isArray(x2) ? x2.map((x3) => jsonTransform(x3, column2)) : Object.entries(x2).reduce((acc, [k, v2]) => Object.assign(acc, { [fn(k)]: jsonTransform(v2, column2) }), {}) : x2;
  }
}
var number, bool, json, string, literal, temporals, arrays, types, dates, elementsOf, readers, latin1, shaped, shapedTypes, identity, Parameter, timestamp, toCamel, toPascal, toKebab, fromCamel, fromPascal, fromKebab, camel, pascal, kebab;
var init_types = __esm({
  "node_modules/postgres/src/types.js"() {
    init_errors();
    number = (x2) => +x2;
    bool = (x2) => x2 === "t";
    json = (x2) => JSON.parse(x2);
    string = (x2) => x2 instanceof Date ? serializeDate(x2) : Array.isArray(x2) ? serializeArray(x2, string) : literal(x2) ? JSON.stringify(x2) : temporal(x2) ? serializeTemporal(x2) : "" + x2;
    literal = (x2) => x2 !== null && typeof x2 === "object" && (Object.getPrototypeOf(x2) === Object.prototype || Object.getPrototypeOf(x2) === null);
    temporals = /* @__PURE__ */ new Map([
      ["Temporal.Instant", [1184, (x2) => years(x2.toString())]],
      ["Temporal.ZonedDateTime", [1184, (x2) => years(x2.toPlainDateTime().toString({ calendarName: "never" }) + x2.offset)]],
      ["Temporal.PlainDateTime", [1114, (x2) => years(x2.toString({ calendarName: "never" }))]],
      ["Temporal.PlainDate", [1082, (x2) => years(x2.toString({ calendarName: "never" }))]],
      ["Temporal.PlainTime", [1083, (x2) => x2.toString()]],
      ["Temporal.Duration", [1186, (x2) => x2.sign < 0 ? x2.negated().toString().replace(/[\d.]+/g, "-$&") : x2.toString()]]
    ]);
    arrays = {
      16: 1e3,
      17: 1001,
      18: 1002,
      19: 1003,
      20: 1016,
      21: 1005,
      22: 1006,
      23: 1007,
      24: 1008,
      25: 1009,
      26: 1028,
      27: 1010,
      28: 1011,
      29: 1012,
      30: 1013,
      114: 199,
      142: 143,
      600: 1017,
      601: 1018,
      602: 1019,
      603: 1020,
      604: 1027,
      628: 629,
      650: 651,
      700: 1021,
      701: 1022,
      718: 719,
      774: 775,
      790: 791,
      829: 1040,
      869: 1041,
      1033: 1034,
      1042: 1014,
      1043: 1015,
      1082: 1182,
      1083: 1183,
      1114: 1115,
      1184: 1185,
      1186: 1187,
      1266: 1270,
      1560: 1561,
      1562: 1563,
      1700: 1231,
      1790: 2201,
      2202: 2207,
      2203: 2208,
      2204: 2209,
      2205: 2210,
      2206: 2211,
      2249: 2287,
      2275: 1263,
      2950: 2951,
      2970: 2949,
      3220: 3221,
      3614: 3643,
      3615: 3645,
      3734: 3735,
      3769: 3770,
      3802: 3807,
      3904: 3905,
      3906: 3907,
      3908: 3909,
      3910: 3911,
      3912: 3913,
      3926: 3927,
      4072: 4073,
      4089: 4090,
      4096: 4097,
      5038: 5039,
      5069: 271
    };
    types = {
      string: { to: 25, from: null, serialize: string },
      number: { to: 0, from: [21, 23, 26, 700, 701], serialize: string, parse: number },
      json: { to: 114, from: [114, 3802], serialize: (x2) => JSON.stringify(x2), parse: json },
      boolean: { to: 16, from: [16], serialize: (x2) => x2 === true ? "t" : "f", parse: bool },
      date: { to: 1184, from: [1082, 1114, 1184], serialize: serializeDate, parse: null },
      bytea: { to: 17, from: [17], serialize: (x2) => "\\x" + Buffer.from(x2).toString("hex"), parse: parseBytea }
    };
    dates = { 1082: parseDate, 1114: parseTimestamp, 1184: parseTimestamptz };
    elementsOf = { 1e3: 16, 1005: 21, 1007: 23, 1016: 20 };
    readers = {
      16: binaryArray((x2, i) => x2[i] === 1),
      21: binaryArray((x2, i) => (x2[i] << 24 | x2[i + 1] << 16) >> 16),
      23: binaryArray((x2, i) => x2[i] << 24 | x2[i + 1] << 16 | x2[i + 2] << 8 | x2[i + 3]),
      20: binaryArray((x2, i) => x2.readBigInt64BE(i).toString())
    };
    latin1 = typeof Buffer.prototype.latin1Slice === "function" ? (x2, start2, end) => x2.latin1Slice(start2, end) : (x2, start2, end) => x2.toString("latin1", start2, end);
    shaped = (is, serialize) => (x2) => is(x2) ? serialize(x2) : string(x2);
    shapedTypes = {
      ...types,
      boolean: { ...types.boolean, serialize: shaped((x2) => typeof x2 === "boolean", types.boolean.serialize) },
      date: { ...types.date, serialize: shaped((x2) => x2 instanceof Date || typeof x2 === "number", types.date.serialize) },
      bytea: { ...types.bytea, serialize: shaped((x2) => x2 instanceof Uint8Array, types.bytea.serialize) }
    };
    identity = (x2) => x2;
    identity.identity = true;
    Parameter = class {
      constructor(value2, type) {
        this.value = value2;
        this.type = type;
      }
    };
    timestamp = /^(\d{4,})-(\d\d)-(\d\d)(?: (\d\d):(\d\d):(\d\d)(?:\.(\d+))?)?(?:([+-])(\d\d)(?::(\d\d))?(?::(\d\d))?)?( BC)?$/;
    toCamel = (x2) => {
      let str = x2.slice(0, 1);
      for (let i = 1; i < x2.length; i++)
        str += x2[i] === "_" && i < x2.length - 1 ? x2[++i].toUpperCase() : x2[i];
      return str;
    };
    toPascal = (x2) => {
      let str = x2.slice(0, 1).toUpperCase();
      for (let i = 1; i < x2.length; i++)
        str += x2[i] === "_" && i < x2.length - 1 ? x2[++i].toUpperCase() : x2[i];
      return str;
    };
    toKebab = (x2) => x2.replace(/_/g, "-");
    fromCamel = (x2) => x2.replace(/([A-Z])/g, "_$1").toLowerCase();
    fromPascal = (x2) => (x2.slice(0, 1) + x2.slice(1).replace(/([A-Z])/g, "_$1")).toLowerCase();
    fromKebab = (x2) => x2.replace(/-/g, "_");
    toCamel.column = { from: toCamel };
    toCamel.value = { from: createJsonTransform(toCamel) };
    fromCamel.column = { to: fromCamel };
    camel = { ...toCamel };
    camel.column.to = fromCamel;
    toPascal.column = { from: toPascal };
    toPascal.value = { from: createJsonTransform(toPascal) };
    fromPascal.column = { to: fromPascal };
    pascal = { ...toPascal };
    pascal.column.to = fromPascal;
    toKebab.column = { from: toKebab };
    toKebab.value = { from: createJsonTransform(toKebab) };
    fromKebab.column = { to: fromKebab };
    kebab = { ...toKebab };
    kebab.column.to = fromKebab;
  }
});

// node_modules/postgres/src/build.js
function build(query2, options) {
  const values2 = [], oids = [], o = { transform: options.transform, infer: options.infer !== false, resolve: options.resolve, values: values2, oids, dynamic: !query2.tagged };
  const text3 = query2.tagged ? stringify(query2, o) : (query2.args.forEach((x2) => value(x2, o)), "" + query2.strings[0]);
  if (values2.length >= 65534)
    throw Errors.generic("MAX_PARAMETERS_EXCEEDED", "Max number of parameters (65534) exceeded");
  return { strings: query2.strings, dynamic: o.dynamic, text: text3, values: values2, oids };
}
function stringify(q, o) {
  let string2 = q.strings[0];
  for (let i = 1; i < q.strings.length; i++)
    string2 += part(string2, q.args[i - 1], o, q.strings[i]) + q.strings[i];
  return string2;
}
function part(before, x2, o, after2 = "") {
  if (x2 instanceof Builder || x2 instanceof Identifier || isFragment(x2) || Array.isArray(x2) && isFragment(x2[0]))
    o.dynamic = true;
  return isFragment(x2) && x2.strings === joinStrings ? joined(x2.args[0], o, before, after2) : x2 instanceof Join ? joined(x2, o, "", "") : x2 instanceof Builder ? helper(before, x2, o) : isFragment(x2) ? fragment(x2, o) : x2 instanceof Identifier ? x2.value : Array.isArray(x2) && isFragment(x2[0]) ? x2.reduce((acc, x3) => acc + " " + fragment(x3, o), "") : value(x2, o);
}
function joined(join, o, before, after2) {
  let text3 = "";
  join.items.forEach((item, i) => {
    i > 0 && (text3 = spaced(text3, fragment(join.separator, o)));
    text3 = spaced(text3, part("", item, o));
  });
  before && text3 && !/\s$/.test(before) && !/^\s/.test(text3) && (text3 = " " + text3);
  after2 && text3 && !/^\s/.test(after2) && !/\s$/.test(text3) && (text3 = text3 + " ");
  return text3;
}
function spaced(a2, b2) {
  return a2 && b2 && !/\s$/.test(a2) && !/^\s/.test(b2) ? a2 + " " + b2 : a2 + b2;
}
function isFragment(x2) {
  return !!x2 && x2[isQuery] === true;
}
function fragment(q, o) {
  return q.tagged ? stringify(q, o) : q.strings[0];
}
function value(x2, o) {
  let v2 = x2 instanceof Parameter ? x2.value : x2;
  if (v2 === void 0) {
    v2 = o.transform.undefined;
    if (v2 === void 0)
      throw Errors.generic("UNDEFINED_VALUE", "Undefined values are not allowed");
    x2 instanceof Parameter || (x2 = v2);
  }
  o.values.push(v2);
  o.oids.push(x2 instanceof Parameter ? o.resolve(x2.type) : o.infer ? infer(x2) : 0);
  return "$" + o.values.length;
}
function call(first, rest, o) {
  if (first === null || typeof first !== "object" || Array.isArray(first) || isFragment(first))
    return select(first, rest, o);
  return columns(first, rest).map(
    (x2) => escapeIdentifier(column(x2, o)) + " => " + part("values", first[x2], o)
  ).join(",");
}
function helper(before, x2, o) {
  const kind = context(before);
  return kind ? builders[kind](x2.first, x2.rest, o) : identifiers(typeof x2.first === "string" ? [x2.first].concat(x2.rest) : x2.first, o);
}
function context(sql) {
  const words = [];
  let i = sql.length - 1, depth = 0, bare = true, ends = 0, expectInsert = false, cuts, cut, spans;
  const dashes = [];
  for (let j = sql.indexOf("--"); j > -1; j = sql.indexOf("--", j + 2))
    dashes.push(j);
  let dash = dashes.length - 1, eol = dash > -1 ? sql.indexOf("\n", dashes[dash]) : -1;
  while (i >= 0) {
    const c2 = sql[i];
    if ((c2 === "'" || c2 === "$") && (spans || (spans = quoted(sql))).has(i)) {
      bare = false;
      i = spans.get(i) - 1;
    } else if (c2 === ")") {
      depth++;
      bare = false;
      i--;
    } else if (c2 === "(") {
      if (depth === 0) {
        const word2 = previous(sql, i - 1);
        if (words.length === 0)
          return word2 === "in" || word2 === "values" ? word2 : word2 && !clauses[word2] && !stops.has(word2) && !operators.has(word2) ? "call" : "select";
        return "select";
      }
      depth--;
      i--;
    } else if (c2 === "'" || c2 === '"') {
      const end = i;
      bare = false;
      i--;
      while (i >= 0 && !(sql[i] === c2 && sql[i - 1] !== c2))
        sql[i] === c2 ? i -= 2 : i--;
      i--;
      if (sql[i] === ".")
        i--;
      else if (depth === 0 && c2 === '"' && sql[end + 1] === "." && words.length)
        words[words.length - 1] = sql.slice(i + 1, end + 1) + words[words.length - 1];
      else if (depth === 0 && c2 === '"')
        words.push(sql.slice(i + 1, end + 1));
    } else if (isWord(c2)) {
      const end = i + 1;
      while (i >= 0 && (isWord(sql[i]) || sql[i] === "."))
        i--;
      const word2 = depth === 0 && sql.slice(i + 1, end).toLowerCase();
      if (word2 && expectInsert)
        return word2 === "insert" ? "insert" : null;
      if (word2 && clauses[word2] && (word2 !== "in" || bare) && !compound(word2, sql, i, end))
        return clauses[word2];
      if (word2 === "into") {
        if (words.length !== 1 && (words.length !== 3 || words[1] !== "as"))
          return null;
        expectInsert = true;
      }
      if (word2 === "insert" && !words.length)
        return "insert";
      if (word2 && bare && operators.has(word2))
        return null;
      if (word2 === "end")
        ends++;
      else if (word2 === "case" && !ends--)
        return null;
      if (word2 && !expectInsert && stops.has(word2) && !(calls.has(word2) && following(sql, end) === "(") && !compound(word2, sql, i, end))
        return null;
      word2 && words.push(word2);
      bare = false;
    } else if (c2 === "/" && sql[i - 1] === "*") {
      i -= 2;
      for (let n = 1; i > 0 && n; )
        sql[i] === "/" && sql[i - 1] === "*" ? (n++, i -= 2) : sql[i] === "*" && sql[i - 1] === "/" ? (n--, i -= 2) : i--;
    } else if (c2 === "\n" && dash > -1) {
      if (dashes[dash] > i) {
        while (dashes[dash] > i)
          dash--;
        eol = dash > -1 ? sql.indexOf("\n", dashes[dash]) : -1;
      }
      if (eol === i) {
        const start2 = sql.lastIndexOf("\n", i - 1) + 1;
        if (cuts || /['"]|\*\//.test(sql.slice(start2, i))) {
          cuts || (cuts = comments(sql, i), cut = cuts.length - 1);
          while (cuts[cut] >= i)
            cut--;
          cuts[cut] >= start2 && (i = cuts[cut]);
        } else {
          i = sql.indexOf("--", start2);
        }
      }
      i--;
    } else {
      /\s/.test(c2) || (bare = false);
      i--;
    }
  }
  return null;
}
function following(sql, i) {
  while (i < sql.length && /\s/.test(sql[i]))
    i++;
  return sql[i];
}
function quoted(sql) {
  const xs2 = /* @__PURE__ */ new Map();
  if (/[eE]'|\$\D/.test(sql))
    comments(sql, sql.length, xs2);
  return xs2;
}
function comments(sql, end, spans) {
  const xs2 = [];
  for (let i = 0, c2, n, s, m; i < end; i++) {
    c2 = sql.charCodeAt(i);
    if (c2 === 45 && sql.charCodeAt(i + 1) === 45) {
      xs2.push(i);
      i = sql.indexOf("\n", i);
      i < 0 && (i = end);
    } else if (c2 === 39 && (sql[i - 1] === "e" || sql[i - 1] === "E") && !isWord(sql[i - 2] || " ")) {
      for (s = i++; i < end && (sql[i] !== "'" || sql[i + 1] === "'"); i++)
        (sql[i] === "\\" || sql[i] === "'") && i++;
      spans && spans.set(i, s - 1);
    } else if (c2 === 36 && !isWord(sql[i - 1] || " ") && (dollar.lastIndex = i, m = dollar.exec(sql))) {
      s = i;
      i = sql.indexOf(m[0], i + m[0].length);
      i < 0 ? i = end : (i += m[0].length - 1, spans && spans.set(i, s));
    } else if (c2 === 39 || c2 === 34) {
      i = sql.indexOf(sql[i], i + 1);
      i < 0 && (i = end);
    } else if (c2 === 47 && sql.charCodeAt(i + 1) === 42) {
      for (n = 1, i += 2; n && i < end; i++)
        sql.startsWith("/*", i) ? (n++, i++) : sql.startsWith("*/", i) && (n--, i++);
      i--;
    }
  }
  return xs2;
}
function isWord(x2) {
  return x2 >= "a" ? x2 <= "z" || x2 >= "\x80" : x2 >= "A" ? x2 <= "Z" || x2 === "_" : x2 >= "0" ? x2 <= "9" : x2 === "$";
}
function compound(word2, sql, i, end) {
  const x2 = compounds[word2];
  return x2 && x2.includes(previous(sql, i)) || word2 === "with" && /^\s+time\s+zone\b/i.test(sql.slice(end));
}
function previous(sql, i) {
  while (i >= 0 && /\s/.test(sql[i]))
    i--;
  if (sql[i] === '"')
    return '"';
  const end = i + 1;
  while (i >= 0 && (isWord(sql[i]) || sql[i] === "."))
    i--;
  return sql.slice(i + 1, end).toLowerCase();
}
function valuesBuilder(first, columns2, o) {
  return first.map(
    (row) => "(" + columns2.map((x2) => part("values", row[x2], o)).join(",") + ")"
  ).join(",");
}
function isRow(x2) {
  return x2 !== null && typeof x2 === "object" && !isFragment(x2) && !(x2 instanceof Date || x2 instanceof Uint8Array || x2 instanceof Parameter);
}
function values(first, rest, o) {
  const rows = Array.isArray(first) && first.length > 0 && isRow(first[0]), picked = columns(rows ? first[0] : first, rest);
  return valuesBuilder(rows ? first : [first], picked, o);
}
function update(first, rest, o) {
  const picked = columns(first, rest);
  picked.length || empty("update");
  return picked.map(
    (x2) => escapeIdentifier(column(x2, o)) + "=" + part("values", first[x2], o)
  );
}
function insert(first, rest, o) {
  if (Array.isArray(first) && !first.length && !rest.length)
    empty("insert");
  if (Array.isArray(first) && first.every((x2) => typeof x2 === "string"))
    return "(" + escapeIdentifiers(first.concat(rest.flat()), o) + ")";
  const picked = columns(Array.isArray(first) ? first[0] || {} : first, rest);
  picked.length || empty("insert");
  return "(" + escapeIdentifiers(picked, o) + ")values" + valuesBuilder(Array.isArray(first) ? first : [first], picked, o);
}
function columns(first, rest) {
  return rest.length ? rest.flat() : Object.keys(first);
}
function empty(x2) {
  throw Errors.generic("NO_COLUMNS", "The " + x2 + " helper got no columns");
}
function identifiers(first, o) {
  return Array.isArray(first) ? first.map((x2) => member(x2, o)).join(",") : member(first, o);
}
function member(x2, o) {
  return isFragment(x2) ? fragment(x2, o) : x2 instanceof Identifier ? x2.value : escapeIdentifier(column(x2, o));
}
function select(first, rest, o) {
  typeof first === "string" && (first = [first].concat(rest));
  if (Array.isArray(first))
    return identifiers(first, o);
  return columns(first, rest).map((x2) => {
    const v2 = first[x2];
    return (isFragment(v2) ? fragment(v2, o) : v2 instanceof Identifier ? v2.value : value(v2, o)) + " as " + escapeIdentifier(column(x2, o));
  }).join(",");
}
function column(x2, o) {
  return o.transform.column.to ? o.transform.column.to(x2) : x2;
}
function escapeIdentifiers(xs2, o) {
  return xs2.map((x2) => escapeIdentifier(column(x2, o))).join(",");
}
function escapeIdentifier(x2) {
  return '"' + x2.replace(/"/g, '""').replace(/\./g, '"."') + '"';
}
function notTagged() {
  throw Errors.generic("NOT_TAGGED_CALL", "Query not called as a tagged template literal");
}
var isQuery, NotTagged, Identifier, Join, joinStrings, Builder, builders, clauses, stops, operators, calls, compounds, dollar;
var init_build = __esm({
  "node_modules/postgres/src/build.js"() {
    init_errors();
    init_types();
    isQuery = /* @__PURE__ */ Symbol("query");
    NotTagged = class {
      then() {
        notTagged();
      }
      catch() {
        notTagged();
      }
      finally() {
        notTagged();
      }
    };
    Identifier = class extends NotTagged {
      constructor(value2) {
        super();
        this.value = value2;
      }
    };
    Join = class {
      constructor(separator, items) {
        this.separator = separator;
        this.items = items;
      }
    };
    joinStrings = Object.assign(["", ""], { raw: ["", ""] });
    Builder = class extends NotTagged {
      constructor(first, rest) {
        super();
        this.first = first;
        this.rest = rest;
      }
    };
    builders = {
      values,
      in: (...xs2) => {
        const x2 = values(...xs2);
        return x2 === "()" ? "(null)" : x2;
      },
      select,
      update,
      insert,
      call
    };
    clauses = Object.assign(/* @__PURE__ */ Object.create(null), { in: "in", values: "values", select: "select", returning: "select", set: "update", distinct: "select" });
    stops = /* @__PURE__ */ new Set([
      "from",
      "where",
      "on",
      "to",
      "join",
      "group",
      "order",
      "by",
      "having",
      "limit",
      "offset",
      "union",
      "intersect",
      "except",
      "using",
      "with",
      "table",
      "grant",
      "revoke",
      "delete",
      "update",
      "conflict",
      "do",
      "nothing",
      "window",
      "over",
      "partition",
      "filter",
      "lateral",
      "cross",
      "inner",
      "left",
      "right",
      "full",
      "outer",
      "natural",
      "into"
    ]);
    operators = /* @__PURE__ */ new Set([
      "and",
      "or",
      "not",
      "is",
      "like",
      "ilike",
      "between",
      "case",
      "when",
      "then",
      "else",
      "exists",
      "in"
    ]);
    calls = /* @__PURE__ */ new Set(["left", "right", "filter", "over"]);
    compounds = Object.assign(/* @__PURE__ */ Object.create(null), { from: ["distinct"], to: ["similar"], group: ["within"], distinct: ["is", "not"] });
    dollar = /\$(?:[A-Za-z_\x80-\uffff][\w\x80-\uffff]*)?\$/y;
  }
});

// node_modules/postgres/src/diagnostics.js
import dc from "diagnostics_channel";
function active(t) {
  return !!t && (t.hasSubscribers !== void 0 ? t.hasSubscribers : t.start.hasSubscribers || t.end.hasSubscribers || t.asyncStart.hasSubscribers || t.asyncEnd.hasSubscribers || t.error.hasSubscribers);
}
function listened(channel) {
  return !!channel && channel.hasSubscribers;
}
function start(t, context4, fn) {
  return typeof t.start.runStores === "function" ? t.start.runStores(context4, run2) : (t.start.publish(context4), run2());
  function run2() {
    try {
      return fn();
    } finally {
      t.end.publish(context4);
    }
  }
}
function finish(t, context4, error2, result) {
  if (context4[done])
    return;
  context4[done] = true;
  if (error2) {
    context4.error = error2;
    t.error.publish(context4);
  } else {
    context4.result = result;
  }
  t.asyncStart.publish(context4);
  t.asyncEnd.publish(context4);
}
function tracing(name) {
  try {
    return typeof dc.tracingChannel === "function" ? dc.tracingChannel(name) : null;
  } catch (error2) {
    return null;
  }
}
function plain2(name) {
  try {
    return dc.channel(name);
  } catch (error2) {
    return null;
  }
}
var channels, done, now, userName;
var init_diagnostics = __esm({
  "node_modules/postgres/src/diagnostics.js"() {
    channels = {
      query: tracing("postgres:query"),
      connect: tracing("postgres:connect"),
      transaction: tracing("postgres:transaction"),
      pool: plain2("postgres:pool"),
      notice: plain2("postgres:notice")
    };
    done = /* @__PURE__ */ Symbol("done");
    now = () => performance.now();
    userName = (options) => typeof options.user === "function" ? null : options.user;
  }
});

// node_modules/postgres/src/result.js
function statement(item) {
  const x2 = item.statement;
  return {
    name: x2 ? x2.name : "",
    string: x2 ? x2.text : item.text || "",
    types: item.params || item.entry && item.entry.oids || x2 && x2.oids || [],
    columns: item.columns || []
  };
}
var Result;
var init_result = __esm({
  "node_modules/postgres/src/result.js"() {
    Result = class extends Array {
      #count = null;
      #state = null;
      #command = null;
      #columns = null;
      #statement = null;
      get count() {
        return this.#count;
      }
      set count(x2) {
        this.#count = x2;
      }
      get state() {
        return this.#state;
      }
      set state(x2) {
        this.#state = x2;
      }
      get command() {
        return this.#command;
      }
      set command(x2) {
        this.#command = x2;
      }
      get columns() {
        return this.#columns;
      }
      set columns(x2) {
        this.#columns = x2;
      }
      get statement() {
        const x2 = this.#statement;
        return x2 && x2.kind ? this.#statement = statement(x2) : x2;
      }
      set statement(x2) {
        this.#statement = x2;
      }
      static get [Symbol.species]() {
        return Array;
      }
    };
  }
});

// node_modules/postgres/src/query.js
import util from "util";
async function chained(error2) {
  await null;
  await null;
  error2 instanceof Error && Error.captureStackTrace(error2, chained);
  throw error2;
}
function untime(q) {
  q.handler.options.timers.clearTimeout(q.timer);
  q.timer = null;
}
function timedOut(x2) {
  return x2.code === "57014" || x2.code === "CONNECTION_DESTROYED" && !!x2.cause && x2.cause.code === "CANCEL_UNANSWERED";
}
function late(q, error2) {
  const x2 = Errors.generic("QUERY_TIMEOUT", "The query did not finish within query_timeout (" + q.handler.options.query_timeout + " seconds)");
  x2.cause = error2.code === "CONNECTION_DESTROYED" ? error2.cause : error2;
  return queryError(x2, q, q.handler.debug);
}
function context2(q) {
  const options = q.handler.options || {};
  let text3 = null;
  if (q.strings.length) {
    try {
      text3 = q.text;
    } catch (error2) {
      text3 = null;
    }
  }
  return {
    query: text3,
    parameters: void 0,
    database: options.database,
    user: userName(options),
    host: null,
    port: null,
    connection: null,
    statement: null,
    command: null,
    count: null,
    queued: now(),
    sent: null,
    firstByte: null,
    complete: null
  };
}
function traced(q, error2, result) {
  const x2 = q.trace;
  q.trace = null;
  x2.complete = now();
  if (result && typeof result === "object" && "command" in result) {
    x2.command = result.command;
    x2.count = result.count;
  }
  finish(channels.query, x2, error2, result);
}
var noop, CLOSE, Query;
var init_query = __esm({
  "node_modules/postgres/src/query.js"() {
    init_build();
    init_errors();
    init_diagnostics();
    init_result();
    noop = () => {
    };
    CLOSE = {};
    Query = class _Query extends Promise {
      constructor(strings, args, handler, options = {}) {
        let resolve, reject;
        super((a2, b2) => {
          resolve = a2;
          reject = b2;
        });
        this.fulfil = resolve;
        this.fail = reject;
        this[isQuery] = true;
        this.tagged = Array.isArray(strings) && Array.isArray(strings.raw);
        this.strings = strings;
        this.args = args;
        this.handler = handler;
        this.options = options;
        this.untransformed = false;
        this.state = null;
        this.source = null;
        this.active = false;
        this.executed = false;
        this.settled = false;
        this.built = null;
        this.trace = null;
        this.aborts = null;
        this.timer = null;
        this.timedOut = false;
        this.alone = void 0;
        this.cost = void 0;
        this.wire = void 0;
        this.connection = void 0;
        this.onwrite = void 0;
        this.parts = void 0;
        this.isRaw = void 0;
        this.cursorFn = void 0;
        this.cursorRows = void 0;
        this.forEachFn = void 0;
        this.streaming = void 0;
        this.onlyDescribe = void 0;
        this.ownParsers = void 0;
        this.cancelled = void 0;
        this.aborted = void 0;
      }
      static get [Symbol.species]() {
        return Promise;
      }
      join(items) {
        const kept = [...items].filter((x2) => x2 !== false && x2 !== null && x2 !== void 0), joined2 = new _Query(joinStrings, [new Join(this, kept)], this.handler);
        Object.defineProperty(joined2, "length", { value: kept.length });
        return joined2;
      }
      resolve(x2) {
        this.timer && untime(this);
        this.aborts && this.aborts();
        this.active = false;
        this.settled = true;
        this.trace && traced(this, null, x2);
        this.fulfil(x2);
      }
      reject(x2) {
        this.timer && untime(this);
        this.timedOut && x2 && timedOut(x2) && (x2 = late(this, x2));
        this.aborts && this.aborts();
        this.active = false;
        this.settled = true;
        this.trace && traced(this, x2);
        this.fail(x2);
      }
      get statement() {
        return this.source && statement(this.source);
      }
      build() {
        return this.built || (this.built = build(this, this.handler.options));
      }
      get text() {
        return this.build().text;
      }
      get parameters() {
        return this.build().values;
      }
      [util.inspect.custom](depth, options, inspect) {
        if (!this.handler.debug)
          return "Query {}";
        let x2;
        try {
          x2 = this.build();
        } catch (error2) {
          return "Query { " + error2.message + " }";
        }
        return "Query " + inspect({ text: x2.text, parameters: x2.values }, options);
      }
      cancel() {
        return this.handler.cancel ? this.handler.cancel(this) : Promise.resolve();
      }
      signal(signal) {
        if (!signal || this.settled)
          return this;
        this.aborts && this.aborts();
        if (signal.aborted)
          return this.cancel().catch(noop), this;
        const abort = () => this.cancel().catch(noop);
        signal.addEventListener("abort", abort, { once: true });
        this.aborts = () => (this.aborts = null, signal.removeEventListener("abort", abort));
        return this;
      }
      transform(transform) {
        this.untransformed = transform === false;
        return this;
      }
      simple() {
        this.options.simple = true;
        this.options.prepare = false;
        return this;
      }
      async readable() {
        this.simple();
        this.streaming = true;
        return this;
      }
      async writable() {
        this.simple();
        this.streaming = true;
        return this;
      }
      cursor(rows = 1, fn) {
        this.options.simple = false;
        if (typeof rows === "function") {
          fn = rows;
          rows = 1;
        }
        this.cursorRows = rows;
        if (typeof fn === "function")
          return this.cursorFn = fn, this;
        let prev, error2 = null;
        return {
          [Symbol.asyncIterator]: () => ({
            next: () => {
              if (error2) {
                const x2 = error2;
                error2 = null;
                return chained(x2);
              }
              if (this.executed && !this.active)
                return { done: true };
              prev && prev();
              let waiting = true;
              const promise = new Promise((resolve, reject) => {
                this.cursorFn = (value2) => {
                  waiting = false;
                  resolve({ value: value2, done: false });
                  return new Promise((r) => prev = r);
                };
                this.fulfil = () => resolve({ done: true });
                this.fail = (x2) => waiting ? reject(x2) : error2 = x2;
              });
              this.execute();
              return promise.then(void 0, chained);
            },
            return() {
              prev && prev(CLOSE);
              return { done: true };
            }
          })
        };
      }
      describe() {
        this.options.simple = false;
        this.onlyDescribe = this.options.prepare = true;
        return this;
      }
      stream() {
        throw new Error(".stream has been renamed to .forEach");
      }
      forEach(fn) {
        this.forEachFn = fn;
        this.handle();
        return this;
      }
      raw() {
        this.isRaw = true;
        return this;
      }
      values() {
        this.isRaw = "values";
        return this;
      }
      parsers(parsers) {
        this.ownParsers = parsers || null;
        return this;
      }
      handle() {
        if (this.executed)
          return;
        this.executed = true;
        queueMicrotask(() => this.run());
      }
      run() {
        active(channels.query) ? start(channels.query, this.trace = context2(this), () => this.handler(this)) : this.handler(this);
      }
      execute() {
        this.handle();
        return this;
      }
      then(fulfilled, rejected) {
        this.handle();
        return super.then(fulfilled, (error2) => chained(error2).then(fulfilled, rejected));
      }
      watch(fulfilled, rejected) {
        this.handle();
        return super.then(fulfilled, rejected);
      }
      catch(rejected) {
        this.handle();
        return super.catch(rejected);
      }
      finally(fn) {
        this.handle();
        return super.finally(fn);
      }
    };
  }
});

// node_modules/postgres/src/protocol.js
function Writer(size = 16384) {
  return new Out(size);
}
function one(fn) {
  return (...xs2) => {
    try {
      fn(own, ...xs2);
    } catch (error2) {
      own.truncate(0);
      throw error2;
    }
    return own.take();
  };
}
function startup(w, parameters) {
  w.untyped().i32(196608);
  for (const k in parameters)
    parameters[k] && w.str(unbroken(k, k)).str(unbroken(k, "" + parameters[k]));
  return w.u8(0).endUntyped();
}
function unbroken(k, x2) {
  if (x2.indexOf("\0") !== -1)
    throw Object.assign(new Error("The connection parameter " + k + " contains a NUL character"), { code: "NUL_CHARACTER" });
  return x2;
}
function sasl(w, mechanism, initial) {
  return w.type(p).str(mechanism).i32(Buffer.byteLength(initial)).bytes(initial).end();
}
function parse(w, name, text3, oids = []) {
  w.type(P).str(name).str(text3).u16(oids.length);
  for (let j = 0; j < oids.length; j++)
    w.i32(oids[j] | 0);
  return w.end();
}
function bind(w, portal, name, values2 = [], formats = [], resultFormats = []) {
  w.type(B).str(portal).str(name).i16(formats.length);
  for (let j = 0; j < formats.length; j++)
    w.i16(formats[j]);
  w.u16(values2.length);
  for (let j = 0; j < values2.length; j++)
    w.value(values2[j]);
  w.i16(resultFormats.length);
  for (let j = 0; j < resultFormats.length; j++)
    w.i16(resultFormats[j]);
  return w.end();
}
function run(w, portal, name, values2, rows, flushing, formats) {
  bind(w, portal, name, values2, void 0, formats || void 0);
  execute(w, portal, rows);
  return flushing ? flush(w) : sync(w);
}
function Frames(onframe, shared = false, onerror = null) {
  const chunks = [], owned = /* @__PURE__ */ new WeakSet();
  let data = null, owning = false, at = 0, part2 = null, filled = 0, paused = false, running = false, broken = false;
  return {
    push(x2) {
      if (broken)
        return;
      chunks.push(shared && (paused || owning) ? own3(x2) : x2);
      run2();
    },
    paused() {
      return paused;
    },
    owns(x2) {
      return !shared || owned.has(x2);
    },
    own(x2) {
      owning = x2;
      x2 && settle();
    },
    pause() {
      paused = true;
      settle();
    },
    resume() {
      paused = false;
      run2();
    }
  };
  function own3(x2) {
    const copy2 = Buffer.from(x2);
    owned.add(copy2);
    return copy2;
  }
  function settle() {
    if (!shared)
      return;
    data && at < data.length && !owned.has(data) && (data = own3(data.subarray(at)), at = 0);
    for (let i = 0; i < chunks.length; i++)
      owned.has(chunks[i]) || (chunks[i] = own3(chunks[i]));
  }
  function run2() {
    if (running)
      return;
    running = true;
    try {
      while (true) {
        if (broken || paused || !(data && at < data.length || next()))
          break;
        part2 ? fill() : frame();
      }
    } finally {
      running = false;
    }
  }
  function invalid(type, length) {
    if (length >= 4 && (length <= 3e4 || length <= largest && long.has(type)))
      return false;
    broken = true;
    chunks.length = 0;
    data = part2 = null;
    at = filled = 0;
    const error2 = Object.assign(new Error("The server sent a " + String.fromCharCode(type) + " message with an invalid length (" + length + ")"), { code: "PROTOCOL_ERROR" });
    onerror && onerror(error2);
    return true;
  }
  function next() {
    data = chunks.shift() || null;
    at = 0;
    return data !== null;
  }
  function frame() {
    const left = data.length - at;
    if (left < 5)
      return start2(5);
    const length = data.readInt32BE(at + 1);
    if (invalid(data[at], length))
      return;
    const end = at + 1 + length;
    if (end > data.length)
      return start2(end - at);
    const begin = at;
    at = end;
    onframe(data[begin], data, begin, end);
  }
  function start2(length) {
    part2 = Buffer.allocUnsafe(length);
    shared && owned.add(part2);
    filled = data.copy(part2, 0, at);
    at = data.length;
  }
  function fill() {
    const n = data.copy(part2, filled, at, at + part2.length - filled);
    filled += n;
    at += n;
    if (filled < part2.length)
      return;
    if (part2.length === 5) {
      const head = part2, length = head.readInt32BE(1);
      if (invalid(head[0], length))
        return;
      part2 = Buffer.allocUnsafe(1 + length);
      shared && owned.add(part2);
      filled = head.copy(part2);
      return filled === part2.length && done2();
    }
    done2();
  }
  function done2() {
    const x2 = part2;
    part2 = null;
    onframe(x2[0], x2, 0, x2.length);
  }
}
function error(x2, start2, end) {
  const fields = {};
  for (let i = start2 + 5; i < end - 1; ) {
    const zero = x2.indexOf(0, i + 1);
    fields[errorFields[x2[i]] || String.fromCharCode(x2[i])] = x2.toString("utf8", i + 1, zero);
    i = zero + 1;
  }
  fields.severity || (fields.severity = fields.severity_local);
  return fields;
}
function rowDescription(x2, start2, end, make = field) {
  const columns2 = new Array(x2[start2 + 5] << 8 | x2[start2 + 6]);
  for (let i = start2 + 7, j = 0; j < columns2.length; j++) {
    let zero = i;
    while (x2[zero] !== 0)
      zero++;
    columns2[j] = make(text(x2, i, zero), u32(x2, zero + 1), u16(x2, zero + 5), u32(x2, zero + 7));
    i = zero + 19;
  }
  return columns2;
}
function parameterDescription(x2, start2) {
  const oids = new Array(x2.readUInt16BE(start2 + 5));
  for (let j = 0; j < oids.length; j++)
    oids[j] = x2.readUInt32BE(start2 + 7 + j * 4);
  return oids;
}
function digits2(x2, start2, end) {
  let n = 0;
  for (let i = start2; i < end; i++)
    n = n * 10 + x2[i] - 48;
  return n;
}
function word(x2, start2, end) {
  if (end - start2 !== 6 || x2[start2 + 2] !== 76 && x2[start2 + 2] !== 83 && x2[start2 + 2] !== 68)
    return text(x2, start2, end);
  const a2 = x2[start2], b2 = x2[start2 + 1], c2 = x2[start2 + 2], d3 = x2[start2 + 3], e = x2[start2 + 4], f2 = x2[start2 + 5];
  return a2 === 83 && b2 === 69 && c2 === 76 && d3 === 69 && e === 67 && f2 === 84 ? "SELECT" : a2 === 73 && b2 === 78 && c2 === 83 && d3 === 69 && e === 82 && f2 === 84 ? "INSERT" : a2 === 85 && b2 === 80 && c2 === 68 && d3 === 65 && e === 84 && f2 === 69 ? "UPDATE" : a2 === 68 && b2 === 69 && c2 === 76 && d3 === 69 && e === 84 && f2 === 69 ? "DELETE" : text(x2, start2, end);
}
function commandComplete(x2, start2, end) {
  const first = start2 + 5;
  let e = end - 1, count = null;
  while (true) {
    let s = e - 1;
    while (s >= first && x2[s] >= 48 && x2[s] <= 57)
      s--;
    if (s === e - 1 || s < first || x2[s] !== 32)
      break;
    count === null && (count = e - s > 16 ? +text(x2, s + 1, e) : digits2(x2, s + 1, e));
    e = s;
  }
  return { command: word(x2, first, e), count };
}
function readyForQuery(x2, start2) {
  return String.fromCharCode(x2[start2 + 5]);
}
function notification(x2, start2) {
  const zero = x2.indexOf(0, start2 + 9);
  return {
    pid: x2.readInt32BE(start2 + 5),
    channel: x2.toString("utf8", start2 + 9, zero),
    payload: x2.toString("utf8", zero + 1, x2.indexOf(0, zero + 1))
  };
}
function parameterStatus(x2, start2) {
  const zero = x2.indexOf(0, start2 + 5);
  return [x2.toString("utf8", start2 + 5, zero), x2.toString("utf8", zero + 1, x2.indexOf(0, zero + 1))];
}
function backendKeyData(x2, start2) {
  return { pid: x2.readInt32BE(start2 + 5), secret: x2.readInt32BE(start2 + 9) };
}
var Out, own, S, H, X, c, Q, p, d2, f, D, C, E2, P, B, sync, flush, terminate, copyDone, sslRequest, query, password, saslResponse, copyData, copyFail, describe, close, execute, cancel, Sync, Flush, Terminate, CopyDone, SSLRequest, Query2, Password, SASLResponse, CopyData, CopyFail, Describe, Close, Execute, Cancel, Startup, SASL, Parse, Bind, Run, largest, long, errorFields, text, u32, u16, field;
var init_protocol = __esm({
  "node_modules/postgres/src/protocol.js"() {
    Out = class {
      constructor(size) {
        this.size = size;
        this.b = Buffer.allocUnsafe(size);
        this.length = 0;
        this.at = 0;
      }
      type(x2) {
        this.fit(5);
        const i = this.at = this.length;
        this.b[i] = x2;
        this.length = i + 5;
        return this;
      }
      untyped() {
        this.fit(4);
        this.at = this.length;
        this.length += 4;
        return this;
      }
      end() {
        this.b.writeInt32BE(this.length - this.at - 1, this.at + 1);
        return this;
      }
      endUntyped() {
        this.b.writeInt32BE(this.length - this.at, this.at);
        return this;
      }
      str(x2) {
        this.fit(x2.length * 3 + 1);
        const i = this.length + this.b.write(x2, this.length);
        this.b[i] = 0;
        this.length = i + 1;
        return this;
      }
      bytes(x2) {
        if (typeof x2 === "string") {
          this.fit(x2.length * 3);
          this.length += this.b.write(x2, this.length);
        } else {
          this.fit(x2.length);
          this.b.set(x2, this.length);
          this.length += x2.length;
        }
        return this;
      }
      value(x2) {
        if (x2 === null || x2 === void 0)
          return this.i32(-1);
        const n = this.length;
        this.length = n + 4;
        this.bytes(x2);
        this.b.writeInt32BE(this.length - n - 4, n);
        return this;
      }
      u8(x2) {
        this.fit(1);
        this.b[this.length++] = x2;
        return this;
      }
      i16(x2) {
        this.fit(2);
        this.b.writeInt16BE(x2, this.length);
        this.length += 2;
        return this;
      }
      u16(x2) {
        this.fit(2);
        this.b.writeUInt16BE(x2, this.length);
        this.length += 2;
        return this;
      }
      i32(x2) {
        this.fit(4);
        this.b.writeInt32BE(x2, this.length);
        this.length += 4;
        return this;
      }
      truncate(n) {
        this.length = n;
        return this;
      }
      take() {
        const i = this.length, out = i < 4096 ? Buffer.from(this.b.subarray(0, i)) : this.b.subarray(0, i);
        i >= 4096 && (this.b = Buffer.allocUnsafe(this.size));
        this.length = this.at = 0;
        return out;
      }
      fit(n) {
        if (this.b.length - this.length >= n)
          return;
        const prev = this.b;
        this.b = Buffer.allocUnsafe(Math.max(this.size, prev.length * 2, this.length + n));
        prev.copy(this.b, 0, 0, this.length);
      }
    };
    own = Writer(1024);
    S = 83;
    H = 72;
    X = 88;
    c = 99;
    Q = 81;
    p = 112;
    d2 = 100;
    f = 102;
    D = 68;
    C = 67;
    E2 = 69;
    P = 80;
    B = 66;
    sync = (w) => w.type(S).end();
    flush = (w) => w.type(H).end();
    terminate = (w) => w.type(X).end();
    copyDone = (w) => w.type(c).end();
    sslRequest = (w) => w.untyped().i32(80877103).endUntyped();
    query = (w, text3) => w.type(Q).str(text3).end();
    password = (w, x2) => w.type(p).str(x2).end();
    saslResponse = (w, x2) => w.type(p).bytes(x2).end();
    copyData = (w, x2) => w.type(d2).bytes(x2).end();
    copyFail = (w, x2) => w.type(f).str(x2).end();
    describe = (w, kind, name) => w.type(D).u8(kind.charCodeAt(0)).str(name).end();
    close = (w, kind, name) => w.type(C).u8(kind.charCodeAt(0)).str(name).end();
    execute = (w, portal, rows = 0) => w.type(E2).str(portal).i32(rows).end();
    cancel = (w, pid, secret) => w.untyped().i32(80877102).i32(pid).i32(secret).endUntyped();
    Sync = one(sync);
    Flush = one(flush);
    Terminate = one(terminate);
    CopyDone = one(copyDone);
    SSLRequest = one(sslRequest);
    Query2 = one(query);
    Password = one(password);
    SASLResponse = one(saslResponse);
    CopyData = one(copyData);
    CopyFail = one(copyFail);
    Describe = one(describe);
    Close = one(close);
    Execute = one(execute);
    Cancel = one(cancel);
    Startup = one(startup);
    SASL = one(sasl);
    Parse = one(parse);
    Bind = one(bind);
    Run = one(run);
    largest = 1073741824;
    long = /* @__PURE__ */ new Set([68, 84, 116, 100, 69, 78, 65, 86]);
    errorFields = {
      83: "severity_local",
      86: "severity",
      67: "code",
      77: "message",
      68: "detail",
      72: "hint",
      80: "position",
      112: "internal_position",
      113: "internal_query",
      87: "where",
      115: "schema_name",
      116: "table_name",
      99: "column_name",
      100: "data_type_name",
      110: "constraint_name",
      70: "file",
      76: "line",
      82: "routine"
    };
    text = typeof Buffer.prototype.utf8Slice === "function" ? (x2, start2, end) => x2.utf8Slice(start2, end) : (x2, start2, end) => x2.toString("utf8", start2, end);
    u32 = (x2, i) => (x2[i] << 24 | x2[i + 1] << 16 | x2[i + 2] << 8 | x2[i + 3]) >>> 0;
    u16 = (x2, i) => x2[i] << 8 | x2[i + 1];
    field = (name, table, number2, type) => ({ name, table, number: number2, type });
  }
});

// node_modules/postgres/src/socket.js
import net from "net";
import tls from "tls";
async function Socket(options, host, port, track = noop2) {
  const raw = options.socket ? await options.socket(options, host, port) : await connect(options, host, port, track);
  return wrap(raw, host);
}
function secureOptions(ssl) {
  return ssl === "require" || ssl === "allow" || ssl === "prefer" ? workers ? {} : { rejectUnauthorized: false } : typeof ssl === "object" ? context3(ssl) : {};
}
function context3(ssl) {
  if (!node || ssl.secureContext || !ssl.ca)
    return ssl;
  const values2 = { ...ssl };
  let last = contexts.get(ssl);
  last && same(values2, last.values) || contexts.set(ssl, last = { values: values2, secureContext: tls.createSecureContext(values2) });
  return { ...values2, secureContext: last.secureContext };
}
function same(a2, b2) {
  return [...Object.keys(a2), ...Object.keys(b2)].every((k) => a2[k] === b2[k]);
}
function connect(options, host, port, track) {
  return new Promise((resolve, reject) => {
    const tlsNow = direct(options), plain3 = !secured(options), reads = (plain3 || tlsNow) && onreadSafe && options.onread !== false && {
      buffer: Buffer.allocUnsafe(65536),
      callback: (n, b2) => socket.ondata(b2.subarray(0, n))
    }, target = options.path ? { path: options.path } : { port, host }, socket = tlsNow ? tls.connect({
      ...target,
      servername: net.isIP(host || "") || options.path ? void 0 : host,
      ...secureOptions(options.ssl),
      ALPNProtocols: ["postgresql"],
      ...reads ? { onread: reads } : {}
    }) : net.connect({ ...target, ...reads ? { onread: reads } : {} });
    track(socket);
    socket.shared = !!reads;
    socket.secure = tlsNow;
    socket.ondata = noop2;
    socket.once("error", reject);
    socket.once(tlsNow ? "secureConnect" : "connect", () => {
      socket.off("error", reject);
      socket.setNoDelay(true);
      resolve(socket);
    });
  });
}
function wrap(socket, host) {
  let closed = false, failure = null;
  socket.shared && (socket.ondata = data);
  const x2 = {
    ondata: noop2,
    ondrain: noop2,
    onclose: noop2,
    get raw() {
      return socket;
    },
    get closed() {
      return closed;
    },
    get shared() {
      return !!socket.shared;
    },
    get negotiated() {
      return !!socket.secure || !!socket.negotiated;
    },
    get serial() {
      return workers || !!socket.serial;
    },
    certificate() {
      const x3 = typeof socket.getPeerCertificate === "function" && socket.getPeerCertificate();
      return x3 && x3.raw || null;
    },
    write: (data2) => !closed && socket.write(data2),
    upgrade,
    pause: () => socket.pause(),
    resume: () => socket.resume(),
    ref: () => socket.ref && socket.ref(),
    unref: () => socket.unref && socket.unref(),
    end(data2) {
      closed || (data2 ? socket.end(data2) : socket.end());
    },
    destroy(error3) {
      error3 && !failure && (failure = error3);
      socket.destroy();
    },
    keepAlive(seconds) {
      seconds && socket.setKeepAlive && socket.setKeepAlive(true, 1e3 * seconds);
    }
  };
  listen();
  return x2;
  function listen() {
    socket.on("data", data);
    socket.on("drain", drain);
    socket.on("error", error2);
    socket.on("close", close2);
  }
  function unlisten() {
    socket.off("data", data);
    socket.off("drain", drain);
    socket.off("error", error2);
    socket.off("close", close2);
  }
  function data(buffer) {
    x2.ondata(buffer);
  }
  function drain() {
    x2.ondrain();
  }
  function error2(err) {
    failure || (failure = err);
    socket.destroy();
    close2();
  }
  function close2() {
    if (closed)
      return;
    closed = true;
    x2.onclose(failure);
  }
  function upgrade(options = {}) {
    return new Promise((resolve, reject) => {
      unlisten();
      const secure = tls.connect({
        socket,
        host: host || void 0,
        servername: net.isIP(host || "") ? void 0 : host,
        ...options
      });
      const fail = (err) => {
        secure.off("secureConnect", ready);
        reject(err);
      };
      function ready() {
        secure.off("error", fail);
        socket = secure;
        listen();
        resolve(x2);
      }
      secure.once("secureConnect", ready);
      secure.once("error", fail);
    });
  }
}
var noop2, agent, workers, deno, onreadSafe, node, contexts, secured, direct;
var init_socket = __esm({
  "node_modules/postgres/src/socket.js"() {
    noop2 = () => {
    };
    agent = globalThis.navigator && globalThis.navigator.userAgent || "";
    workers = agent.startsWith("Cloudflare-Workers");
    deno = /^Deno\/(\d+)\.(\d+)/.exec(agent || "");
    onreadSafe = !agent || agent.startsWith("Node.js") || agent.startsWith("Bun") || !!deno && deno[1] * 1e3 + +deno[2] >= 2008;
    node = !agent || agent.startsWith("Node.js");
    contexts = /* @__PURE__ */ new WeakMap();
    secured = (options) => !!options.ssl && options.ssl !== "disable";
    direct = (options) => secured(options) && options.sslnegotiation === "direct";
  }
});

// node_modules/postgres/src/startup.js
import crypto2 from "crypto";
import fs2 from "fs";
async function open(options, signal = { aborted: false, sockets: /* @__PURE__ */ new Set() }, first = 0) {
  const hosts2 = options.path ? [null] : options.host, wanted = options.target_session_attrs, passes = wanted === "prefer-standby" ? ["standby", "any"] : [wanted || "any"];
  let last;
  for (const want of passes) {
    for (let n = 0; n < hosts2.length; n++) {
      const i = (first + n) % hosts2.length, host = hosts2[i], port = options.port[i] || options.port[0], [failed, error2, ready] = await traced2(options, host, port, signal).then((x2) => [false, null, x2], (x2) => [true, x2]);
      if (!failed && fits(want, ready.attributes))
        return ready.index = i, ready;
      failed || ready.socket.end(Terminate());
      last = failed ? error2 : Errors.connection("CONNECTION_DESTROYED", options, host, port);
      if (signal.aborted)
        throw last;
    }
  }
  throw last;
}
function traced2(options, host, port, signal) {
  if (!active(channels.connect))
    return attempt(options, host, port, signal);
  const context4 = {
    host: options.path ? null : host,
    port: options.path ? null : port,
    path: options.path || null,
    database: options.database,
    user: userName(options),
    ssl: secured(options),
    sslnegotiation: options.sslnegotiation || "postgres"
  };
  let promise;
  start(channels.connect, context4, () => promise = attempt(options, host, port, signal));
  return promise.then((ready) => {
    finish(channels.connect, context4, null, {
      pid: ready.backend.pid,
      status: ready.status,
      readOnly: ready.attributes.readOnly,
      standby: ready.attributes.standby
    });
    return ready;
  }, (error2) => {
    finish(channels.connect, context4, error2);
    throw error2;
  });
}
function fits(want, { readOnly, standby }) {
  return want === "any" || want === "read-write" && !readOnly || want === "read-only" && readOnly || want === "primary" && !standby || want === "standby" && standby;
}
function attempt(options, host, port, signal) {
  const { setTimeout: setTimeout2, clearTimeout: clearTimeout2 } = options.timers, fail = (code) => Errors.connection(code, options, host, port);
  return new Promise((resolve, reject) => {
    const timer = options.connect_timeout && setTimeout2(() => done2(true, fail("CONNECT_TIMEOUT")), options.connect_timeout * 1e3);
    let socket = null, raw = null, settled = false;
    session().then((x2) => done2(false, null, x2), (e) => done2(true, e));
    function done2(failed, error2, ready) {
      if (settled)
        return;
      settled = true;
      timer && clearTimeout2(timer);
      socket && signal.sockets.delete(socket);
      signal.aborted && !failed && (failed = true, error2 = fail("CONNECTION_DESTROYED"));
      if (failed) {
        socket ? socket.destroy() : raw && raw.destroy();
        return reject(error2);
      }
      ready.socket.onclose = () => {
      };
      resolve(ready);
    }
    async function session() {
      socket = await Socket(options, host, port, (x2) => raw = x2);
      if (settled || signal.aborted)
        return socket.destroy(), done2(true, fail("CONNECTION_DESTROYED"));
      signal.sockets.add(socket);
      socket.onclose = (error2) => done2(true, signal.aborted ? fail("CONNECTION_DESTROYED") : error2 && error2.code ? error2 : fail("CONNECTION_CLOSED"));
      socket.keepAlive(options.keep_alive);
      await negotiate(socket, options);
      const user = typeof options.user === "function" ? await options.user() : options.user;
      return startup2(user, options.database || user);
    }
    function startup2(user, database) {
      return new Promise((resolve2, reject2) => {
        const stored = () => pgpass(options.passfile, options.path ? "localhost" : host, port, database, user) || "", auth = Auth({ user, pass: options.pass || stored, binding: options.channel_binding, require: options.require_auth, socket }), parameters = {}, backend = { pid: null, secret: null }, frames = Frames(frame, false, reject2), rows = [];
        let probing = false, status = null, authing = Promise.resolve();
        socket.ondata = (x2) => frames.push(x2);
        socket.write(Startup({ user, database, client_encoding: "UTF8", ...options.connection }));
        function frame(type, x2, start2, end) {
          try {
            type === R ? authenticate(Buffer.from(x2.subarray(start2, end))) : type === S2 ? (([k, v2]) => parameters[k] = v2)(parameterStatus(x2, start2)) : type === K2 ? Object.assign(backend, backendKeyData(x2, start2)) : type === E3 ? reject2(Errors.postgres(error(x2, start2, end))) : type === N2 ? notice(error(x2, start2, end)) : type === D2 ? rows.push(x2.toString("utf8", start2 + 11, start2 + 11 + x2.readInt32BE(start2 + 7))) : type === Z && settled2(readyForQuery(x2, start2), Buffer.from(x2.subarray(end)));
          } catch (error2) {
            reject2(error2);
          }
        }
        function notice(x2) {
          try {
            options.onnotice ? options.onnotice(x2) : options.onnotice === false || console.log(x2);
          } catch (error2) {
            noop3(error2);
          }
        }
        function authenticate(x2) {
          authing = authing.then(() => auth(x2)).then((reply) => reply && socket.write(reply));
          authing.catch(reject2);
        }
        function settled2(x2, rest) {
          authing.then(() => ready(x2, rest), () => {
          });
        }
        function ready(x2, rest) {
          if (!auth.authenticated)
            return reject2(Errors.generic("AUTHENTICATION_INCOMPLETE", "The server was ready before it accepted the authentication"));
          status = x2;
          const known = "in_hot_standby" in parameters && "default_transaction_read_only" in parameters;
          if (options.target_session_attrs && !known && !probing) {
            probing = true;
            return socket.write(Query2("show transaction_read_only; select pg_catalog.pg_is_in_recovery()"));
          }
          const later = [];
          frames.pause();
          socket.ondata = (x3) => later.push(Buffer.from(x3));
          resolve2({
            socket,
            get rest() {
              return later.length ? Buffer.concat([rest, ...later]) : rest;
            },
            backend,
            parameters,
            status,
            attributes: {
              readOnly: (known ? parameters.default_transaction_read_only : rows[0]) === "on",
              standby: known ? parameters.in_hot_standby === "on" : rows[1] === "t"
            },
            host,
            port,
            cancel: () => cancel2(options, host, port, backend)
          });
        }
      });
    }
  });
}
async function negotiate(socket, options) {
  if (!secured(options) || socket.negotiated)
    return;
  const ssl = options.ssl, tls2 = secureOptions(ssl);
  if (options.sslnegotiation === "direct")
    return socket.upgrade({ ...tls2, ALPNProtocols: ["postgresql"] });
  const answer = new Promise((r) => socket.ondata = (x2) => r(x2[0]));
  socket.write(SSLRequest());
  if (await answer === S2)
    return socket.upgrade(tls2);
  if (ssl !== "prefer" && ssl !== "allow")
    throw Errors.generic("SSL_NOT_SUPPORTED", "The server does not support SSL connections");
}
function cancel2(options, host, port, { pid, secret }) {
  const { setTimeout: setTimeout2, clearTimeout: clearTimeout2 } = options.timers;
  return new Promise((resolve, reject) => {
    let socket = null, raw = null, written = false, settled = false;
    const limit3 = options.cancel_timeout || options.connect_timeout, timer = limit3 && setTimeout2(() => done2(!written && Errors.connection("CONNECT_TIMEOUT", options, host, port)), limit3 * 1e3);
    Socket(options, host, port, (x2) => raw = x2).then(async (x2) => {
      socket = x2;
      if (settled)
        return socket.destroy();
      await negotiate(socket, options);
      socket.onclose = () => done2(null, true);
      written = true;
      socket.end(Cancel(pid, secret));
    }).catch(done2);
    function done2(error2, closed) {
      if (settled)
        return;
      settled = true;
      timer && clearTimeout2(timer);
      socket ? socket.destroy() : raw && raw.destroy();
      error2 ? reject(error2) : resolve(!!closed);
    }
  });
}
function refuse(require2, method) {
  const list = require2.split(",").map((x2) => x2.trim()), negated = list[0][0] === "!", listed = list.includes(negated ? "!" + method : method);
  if (negated === listed)
    throw Errors.generic("AUTH_METHOD_REFUSED", 'authentication method requirement "' + require2 + '" failed: ' + requested[method]);
}
function Auth({ user, pass, binding: binding2 = "prefer", require: require2 = null, socket }) {
  let nonce, used = null, signature2, verified = true, bound = false, header = "n,,";
  respond.authenticated = false;
  return respond;
  async function respond(x2) {
    const type = x2.readInt32BE(5), method = type === 0 ? used === null && "none" : methods[type];
    require2 && method && refuse(require2, method);
    method && method !== "none" && (used = method);
    if ((type === 3 || type === 5) && binding2 === "require")
      throw unbound("the server asked for " + (type === 3 ? "a cleartext" : "an MD5") + " password");
    return type === 0 ? ok() : type === 3 ? Password(await password2()) : type === 5 ? Password("md5" + md5(Buffer.concat([Buffer.from(md5(await password2() + user)), x2.subarray(9, 13)]))) : type === 10 ? start2(x2) : type === 11 ? proceed(x2, await password2()) : type === 12 ? finish2(x2) : unsupported(type);
  }
  function start2(x2) {
    const offered = x2.toString("utf8", 9).split("\0"), certificate = binding2 !== "disable" && socket && socket.certificate && socket.certificate(), hash = certificate && endpoint(certificate), plus = !!hash && offered.includes("SCRAM-SHA-256-PLUS");
    if (binding2 === "require" && !plus)
      throw unbound(offered.includes("SCRAM-SHA-256-PLUS") ? "the server certificate could not be hashed for it" : "the server did not offer it");
    if (!plus && !offered.includes("SCRAM-SHA-256"))
      throw Errors.generic("SASL_MECHANISM_NOT_SUPPORTED", "The server offered no supported SASL mechanism");
    header = plus ? "p=tls-server-end-point,," : hash ? "y,," : "n,,";
    bound = plus ? hash : false;
    nonce = crypto2.randomBytes(18).toString("base64");
    verified = false;
    return SASL(plus ? "SCRAM-SHA-256-PLUS" : "SCRAM-SHA-256", header + "n=*,r=" + nonce);
  }
  function proceed(x2, pass2) {
    const res = x2.toString("utf8", 9).split(",").reduce((acc, x3) => (acc[x3[0]] = x3.slice(2), acc), {}), key2 = sha256(pass2 + "\0" + res.s + "\0" + res.i).toString("base64");
    if (!res.r.startsWith(nonce))
      throw Errors.generic("SASL_NONCE_MISMATCH", "The server nonce does not start with the client nonce");
    if (!salted.has(key2)) {
      salted.size >= 64 && salted.delete(salted.keys().next().value);
      salted.set(key2, crypto2.pbkdf2Sync(pass2, Buffer.from(res.s, "base64"), +res.i, 32, "sha256"));
    }
    const saltedPassword = salted.get(key2), clientKey = hmac(saltedPassword, "Client Key"), channel = (bound ? Buffer.concat([Buffer.from(header), bound]) : Buffer.from(header)).toString("base64"), auth = "n=*,r=" + nonce + ",r=" + res.r + ",s=" + res.s + ",i=" + res.i + ",c=" + channel + ",r=" + res.r;
    signature2 = hmac(hmac(saltedPassword, "Server Key"), auth).toString("base64");
    return SASLResponse("c=" + channel + ",r=" + res.r + ",p=" + xor(clientKey, hmac(sha256(clientKey), auth)).toString("base64"));
  }
  function finish2(x2) {
    if (!signature2 || x2.toString("utf8", 9).split("\0", 1)[0].slice(2) !== signature2)
      throw Errors.generic("SASL_SIGNATURE_MISMATCH", "The server did not return the correct signature");
    verified = true;
    return null;
  }
  function ok() {
    if (!verified)
      throw Errors.generic("SASL_SIGNATURE_MISMATCH", "The server ended SCRAM authentication without proving it knows the password");
    if (binding2 === "require" && !bound)
      throw unbound("the server authenticated without it");
    respond.authenticated = true;
    return null;
  }
  function unsupported(type) {
    throw Errors.generic("AUTH_TYPE_NOT_IMPLEMENTED", "Authentication type " + type + " is not supported");
  }
  function password2() {
    return Promise.resolve(typeof pass === "function" ? pass() : pass);
  }
}
function unbound(reason) {
  return Errors.generic("CHANNEL_BINDING_REQUIRED", "channel_binding is require, but " + reason);
}
function endpoint(certificate) {
  try {
    const x2 = Buffer.from(certificate), algorithm = signature(x2);
    return algorithm ? crypto2.createHash(algorithm).update(x2).digest() : null;
  } catch (_) {
    return null;
  }
}
function signature(x2) {
  const certificate = der(x2, 0), tbs = der(x2, certificate.body), algorithm = der(x2, tbs.end), oid = der(x2, algorithm.body), name = x2[oid.start] === 6 && x2.toString("hex", oid.body, oid.end);
  if (name !== "2a864886f70d01010a")
    return signatures[name];
  if (oid.end >= algorithm.end)
    return "sha256";
  const params = der(x2, oid.end), first = params.body < params.end && der(x2, params.body);
  if (!first || x2[first.start] !== 160)
    return "sha256";
  const hash = der(x2, der(x2, first.body).body);
  return digests[x2.toString("hex", hash.body, hash.end)];
}
function der(x2, start2) {
  let length = x2[start2 + 1], body2 = start2 + 2;
  if (length & 128) {
    const n = length & 127;
    length = 0;
    for (let i = 0; i < n; i++)
      length = length * 256 + x2[body2 + i];
    body2 += n;
  }
  if (body2 + length > x2.length)
    throw new Error("Truncated certificate");
  return { start: start2, body: body2, end: body2 + length };
}
function md5(x2) {
  return crypto2.createHash("md5").update(x2).digest("hex");
}
function hmac(key2, x2) {
  return crypto2.createHmac("sha256", key2).update(x2).digest();
}
function sha256(x2) {
  return crypto2.createHash("sha256").update(x2).digest();
}
function xor(a2, b2) {
  const x2 = Buffer.allocUnsafe(a2.length);
  for (let i = 0; i < a2.length; i++)
    x2[i] = a2[i] ^ b2[i];
  return x2;
}
function pgpass(file, host, port, database, user) {
  if (!file)
    return null;
  let text3;
  try {
    const stat = fs2.statSync(file);
    if (!stat.isFile() || process.platform !== "win32" && stat.mode & 63)
      return null;
    text3 = fs2.readFileSync(file, "utf8");
  } catch (_) {
    return null;
  }
  const wanted = [host, String(port), database, user];
  for (const line of text3.split(/\r?\n/)) {
    const fields = line && line[0] !== "#" ? split(line) : [];
    if (fields.length === 5 && wanted.every((x2, i) => fields[i] === "*" || fields[i] === x2))
      return fields[4];
  }
  return null;
}
function split(line) {
  const fields = [];
  let field2 = "";
  for (let i = 0; i < line.length; i++) {
    const c2 = line[i];
    if (c2 === "\\" && i + 1 < line.length)
      field2 += line[++i];
    else if (c2 === ":" && fields.length < 4)
      fields.push(field2), field2 = "";
    else
      field2 += c2;
  }
  fields.push(field2);
  return fields;
}
var noop3, R, S2, K2, E3, N2, D2, Z, salted, methods, requested, signatures, digests;
var init_startup = __esm({
  "node_modules/postgres/src/startup.js"() {
    init_protocol();
    init_socket();
    init_errors();
    init_diagnostics();
    noop3 = () => {
    };
    R = 82;
    S2 = 83;
    K2 = 75;
    E3 = 69;
    N2 = 78;
    D2 = 68;
    Z = 90;
    salted = /* @__PURE__ */ new Map();
    methods = { 3: "password", 5: "md5", 7: "gss", 9: "sspi", 10: "scram-sha-256" };
    requested = {
      none: "server did not complete authentication",
      password: "server requested a cleartext password",
      md5: "server requested a hashed password",
      gss: "server requested GSSAPI authentication",
      sspi: "server requested SSPI authentication",
      "scram-sha-256": "server requested SASL authentication"
    };
    signatures = {
      "2a864886f70d010104": "sha256",
      "2a864886f70d010105": "sha256",
      "2a864886f70d01010e": "sha224",
      "2a864886f70d01010b": "sha256",
      "2a864886f70d01010c": "sha384",
      "2a864886f70d01010d": "sha512",
      "2a8648ce3d0401": "sha256",
      "2a8648ce3d040301": "sha224",
      "2a8648ce3d040302": "sha256",
      "2a8648ce3d040303": "sha384",
      "2a8648ce3d040304": "sha512",
      "2a8648ce380403": "sha256",
      "608648016503040302": "sha256"
    };
    digests = {
      "2b0e03021a": "sha256",
      "608648016503040201": "sha256",
      "608648016503040202": "sha384",
      "608648016503040203": "sha512",
      "608648016503040204": "sha224"
    };
  }
});

// node_modules/postgres/src/connection.js
import Stream from "stream";
function Connection(ready, options, events) {
  const { socket } = ready, timers = options.timers, defer = timers.nextTick || process.nextTick, { transform } = options, sent = [], unflushed = [], pending = [], running = /* @__PURE__ */ new Set(), open2 = /* @__PURE__ */ new Set(), prepared = /* @__PURE__ */ new Map(), plains = /* @__PURE__ */ new WeakMap(), out = Writer(), frames = Frames(frame, socket.shared, (error2) => (connection2.fatal = error2, socket.destroy()));
  let stash = null, heard = timers.now(), at = heard, rolling = false, fence = null, drained = null, status = ready.status, flushing = false, closed = null, closing = null, portals = 0, traced3 = 0, epoch2 = 0;
  const connection2 = {
    id: ids++,
    host: ready.host,
    port: ready.port,
    backend: ready.backend,
    parameters: ready.parameters,
    prepared,
    sent,
    pending,
    status,
    closed: null,
    closing: false,
    blocker: null,
    cancelling: 0,
    headSince: 0,
    weight: 0,
    heavies: 0,
    notables: 0,
    lease: null,
    loading: false,
    typing: null,
    releasing: false,
    retiring: false,
    retired: null,
    index: 0,
    idleSince: 0,
    idleTimer: null,
    lifeTimer: null,
    fatal: null,
    uncertain: false,
    onended: null,
    send,
    batch,
    simple,
    describe: describe2,
    local,
    cancel: cancel3,
    close: close2,
    destroy,
    go,
    ref: () => socket.ref(),
    unref: () => socket.unref()
  };
  socket.ondata = (x2) => (heard = at = timers.now(), frames.push(x2));
  socket.ondrain = ondrain;
  socket.onclose = onclose;
  ready.rest && ready.rest.length && frames.push(ready.rest);
  socket.resume();
  return connection2;
  function ondrain() {
    const x2 = drained;
    drained = null;
    x2 && x2();
  }
  function schedule(now2) {
    if (now2 || out.length >= 65536)
      return flush2();
    flushing || (flushing = true, defer(flush2));
    return true;
  }
  function flush2() {
    flushing = false;
    unflushed.length && stamp();
    if (closed)
      return out.take(), true;
    return out.length ? socket.write(out.take()) : true;
  }
  function holds(x2) {
    return x2.describing || x2.described && socket.serial && !x2.nosync && !x2.done || x2.gate && x2.learn && !x2.error || !!x2.error && !x2.done || x2.flushing && !x2.synced || x2.streaming && x2.open || x2.alone && !x2.done;
  }
  function refresh() {
    connection2.blocker && !holds(connection2.blocker) && (connection2.blocker = null);
    release();
  }
  function queue(x2) {
    if (closed)
      return settleError(x2, copy(closed));
    if (connection2.blocker && connection2.blocker.streaming && connection2.blocker.open)
      return settleError(x2, Errors.generic("COPY_IN_PROGRESS", "You cannot execute queries during copy"));
    x2.query && (x2.query.state = connection2.backend);
    if (fence)
      pending.splice(pending.indexOf(fence), 0, x2);
    else if (x2.ends && open2.size)
      pending.push(fence = x2);
    else if (connection2.blocker || connection2.cancelling || pending.length)
      pending.push(x2);
    else
      return write(x2), schedule();
    release();
  }
  function release() {
    while (!connection2.blocker && !connection2.cancelling && pending.length && pending[0] !== fence)
      write(pending.shift());
    schedule();
  }
  function write(x2) {
    if (x2.kind === "local" && sent.length === 0)
      return queueMicrotask(() => settle(x2));
    const mark = out.length;
    let result;
    try {
      result = x2.write(x2);
    } catch (error2) {
      x2.own = error2;
      result = skip;
    }
    if (result === held) {
      out.truncate(mark);
      x2.loose = false;
      connection2.blocker = sent.find((y2) => y2.gate && holds(y2)) || null;
      connection2.blocker && connection2.blocker.nosync && !connection2.blocker.flushed && (connection2.blocker.flushed = true, flush(out), schedule());
      return pending.unshift(x2);
    }
    if (result === skip) {
      out.truncate(mark);
      x2.fresh = null;
      x2.parses = [];
      x2.portal = "";
      x2.describing = x2.synced = x2.flushing = x2.open = false;
      if (x2.batch) {
        x2.entry = null;
        parse(out, "", refused);
        x2.parses = [""];
        abort(x2);
      } else if (!x2.own || x2.kind === "step" || !connection2.lease) {
        x2.kind = "local";
        uncost(x2);
        x2.cost = void 0;
        return sent.length === 0 ? queueMicrotask(() => settle(x2)) : sent.push(x2);
      } else {
        x2.kind = "simple";
        x2.text = refused;
        x2.results = [];
        x2.entry = null;
        sync2(x2, true);
      }
    }
    x2.fresh && register(x2.fresh);
    x2.portal && x2.kind === "query" && open2.add(x2);
    x2.query && (x2.query.active = sent.length === 0);
    x2.ends && epoch2++;
    x2.epoch = epoch2;
    options.scheduler && sent.length === 0 && (connection2.headSince = timers.now());
    sent.push(x2);
    holds(x2) && (connection2.blocker = x2);
    x2.trace && wrote(x2);
  }
  function sync2(x2, refuse2) {
    if (x2.synced)
      return;
    x2.synced = true;
    refuse2 ? query(out, refused) : sync(out);
    schedule();
  }
  function register(entry) {
    const current = prepared.get(entry.name);
    current && prepared.delete(entry.name);
    prepared.set(entry.name, entry);
    entry.owner.entry = entry;
    entry.owner.fresh = null;
    if (prepared.size <= limit)
      return;
    for (const [name, x2] of prepared) {
      if (x2.state !== "parsing") {
        prepared.delete(name);
        close(out, "S", name);
        return;
      }
    }
  }
  function drop(entry) {
    prepared.get(entry.name) === entry && prepared.delete(entry.name);
  }
  function send(query2) {
    const { statement: statement2 } = query2.wire, x2 = Exchange("query", query2, connection2.lease, extended);
    x2.statement = statement2;
    x2.ends = statement2.ends === void 0 ? statement2.ends = ending.test(statement2.text) : statement2.ends;
    options.scheduler && cost(x2);
    queue(x2);
  }
  function batch(query2, parts2) {
    const b2 = {
      query: query2,
      parts: parts2,
      results: new Array(parts2.length),
      settled: new Array(parts2.length).fill(false),
      left: parts2.length,
      error: null,
      index: -1,
      aborted: null
    };
    parts2.forEach((part3, i) => {
      part3.resolve = (result) => batched(b2, i, null, result);
      part3.reject = (error2) => batched(b2, i, error2);
      if (b2.aborted)
        return batched(b2, i, skipped(b2.aborted, i));
      const x2 = Exchange("query", part3, connection2.lease, extended);
      x2.statement = part3.wire.statement;
      x2.ends = x2.statement.ends === void 0 ? x2.statement.ends = ending.test(x2.statement.text) : x2.statement.ends;
      x2.batch = b2;
      x2.nosync = i < parts2.length - 1;
      options.scheduler && cost(x2);
      queue(x2);
    });
  }
  function batched(b2, i, error2, result) {
    if (b2.settled[i])
      return;
    b2.settled[i] = true;
    b2.left--;
    error2 ? (b2.error === null || i < b2.index && !error2.skipped) && (b2.error = error2, b2.index = i) : b2.results[i] = result;
    if (b2.left)
      return;
    const { query: query2, parts: parts2, results } = b2;
    if (b2.error) {
      b2.error.index = b2.index;
      parts2.forEach((part3, j) => {
        Query.prototype.reject.call(part3, j === b2.index ? b2.error : skipped(b2.error, b2.index));
        part3.catch(noop4);
      });
      return query2.reject(b2.error);
    }
    parts2.forEach((part3, j) => Query.prototype.resolve.call(part3, results[j]));
    query2.resolve(results);
  }
  function skipped(error2, index) {
    const x2 = copy(error2);
    x2.index = index;
    x2.skipped = true;
    return x2;
  }
  function part2(x2) {
    sent.shift();
    options.scheduler && timed(x2);
    x2.done = true;
    x2.open = false;
    x2.trace && traced3--;
    connection2.blocker === x2 && (connection2.blocker = null);
    settle(x2);
    const next = sent[0];
    if (next && next.query) {
      next.query.active = true;
      next.cancel && turn(next);
    }
    release();
  }
  function abort(x2) {
    if (x2.aborted)
      return;
    x2.aborted = true;
    const b2 = x2.batch, error2 = x2.own || x2.error;
    b2.aborted = error2;
    let synced = !x2.nosync && x2.synced;
    const at2 = sent.indexOf(x2);
    for (let i = at2 === -1 ? sent.length : at2 + 1; i < sent.length; ) {
      const y2 = sent[i];
      if (y2.batch === b2) {
        sent.splice(i, 1);
        synced = synced || !y2.nosync && y2.synced;
        drop2(y2);
        connection2.blocker === y2 && (connection2.blocker = null);
      } else {
        i++;
      }
    }
    for (let i = 0; i < pending.length; ) {
      const y2 = pending[i];
      y2.batch === b2 ? (pending.splice(i, 1), drop2(y2)) : i++;
    }
    synced || sync(out);
    x2.nosync = false;
    x2.synced = true;
    schedule();
    function drop2(y2) {
      y2.entry && y2.entry.owner === y2 && y2.entry.state === "parsing" && (y2.entry.state = "stale");
      y2.done = true;
      y2.trace && traced3--;
      uncost(y2);
      settleError(y2, skipped(error2, b2.parts.indexOf(y2.query)));
    }
  }
  function cost(x2) {
    const { query: query2 } = x2;
    query2.cost && !query2.cursorFn && !query2.streaming && (x2.cost = query2.cost.est === void 0 ? unknown : query2.cost.est);
    if (x2.cost === void 0)
      return;
    connection2.weight += x2.cost;
    x2.cost >= slow && connection2.heavies++;
    x2.cost >= notable && connection2.notables++;
  }
  function uncost(x2) {
    if (x2.cost === void 0)
      return;
    connection2.weight -= x2.cost;
    x2.cost >= slow && connection2.heavies--;
    x2.cost >= notable && connection2.notables--;
  }
  function timed(x2) {
    const t = at;
    if (x2.cost !== void 0) {
      uncost(x2);
      const sample = t - connection2.headSince, c2 = x2.query.cost;
      c2.est = c2.est === void 0 || sample > c2.est ? sample : c2.est + (sample - c2.est) * 0.1;
      events.ontimed && events.ontimed(sample, t);
    }
    connection2.headSince = t;
  }
  function extended(x2) {
    const { query: query2 } = x2, { built } = query2.wire, statement2 = x2.statement, name = statement2.name, current = name ? prepared.get(name) : null;
    if (query2.cursorFn) {
      x2.rows = query2.cursorRows;
      x2.portal = transaction2() ? "c" + portals++ : "";
      x2.flushing = !x2.portal;
    }
    x2.streaming = x2.open = !!query2.streaming;
    if (current && current.state === "parsing" && current.oids === null && current.owner && !current.owner.error) {
      if (!current.owner.loose)
        throw Errors.generic("STATEMENT_PENDING", "A statement was used before its description arrived");
      current.owner.gate = true;
      return held;
    }
    if (current && current !== x2.previous && usable2(current, statement2)) {
      const b2 = query2.isRaw === true || query2.ownParsers ? null : binaries(current);
      x2.entry = current;
      x2.columns = b2 ? b2.columns : current.columns;
      x2.formats = b2 ? b2.formats : null;
      x2.values = serialize(current.oids, built, current);
      return run2(x2, name);
    }
    if (x2.retried) {
      x2.verify = true;
      parse(out, "", statement2.text, built.oids);
      describe(out, "S", "");
      flush(out);
      x2.describing = true;
      return;
    }
    const typed = !inferred(built);
    name && (x2.fresh = Entry(name, x2, typed ? built.oids : null));
    current && close(out, "S", name);
    parse3(x2, name, statement2.text, built.oids);
    describe(out, "S", name);
    if (!typed && !loose(x2, built)) {
      flush(out);
      x2.describing = true;
      return;
    }
    x2.learn = true;
    x2.values = typed ? serialize(built.oids, built, x2.fresh || {}) : untyped(x2, built);
    run2(x2, name);
  }
  function binaries(entry) {
    if (entry.binaryOf === entry.columns)
      return entry.binary;
    const columns2 = entry.columns, formats = new Array(columns2.length);
    let binary = null;
    for (let i = 0; i < columns2.length; i++) {
      const decode2 = events.binary(columns2[i].type);
      formats[i] = decode2 ? 1 : 0;
      decode2 && ((binary || (binary = columns2.slice()))[i] = { ...columns2[i], decode: decode2 });
    }
    entry.binaryOf = columns2;
    return entry.binary = binary && { columns: binary, formats };
  }
  function loose(x2, built) {
    if (!events.plain || x2.query.cursorFn || x2.streaming)
      return false;
    const { oids, values: values2 } = built, seen = x2.statement.seen.params;
    for (let i = 0; i < oids.length; i++) {
      if (!oids[i] && values2[i] !== null && !(seen && typeof values2[i] === "number" && isFinite(values2[i])))
        return false;
    }
    return x2.loose = true;
  }
  function untyped(x2, built) {
    const { oids, values: values2 } = built, seen = x2.statement.seen.params, out2 = new Array(values2.length);
    for (let i = 0; i < values2.length; i++) {
      out2[i] = values2[i] === null ? null : oids[i] ? events.serializer(oids[i])(values2[i]) : seen && dated(seen[i]) ? events.serializer(seen[i])(values2[i]) : "" + values2[i];
    }
    return out2;
  }
  function parse3(x2, name, text3, oids) {
    parse(out, name, text3, oids);
    x2.parses.push(name);
  }
  function run2(x2, name) {
    const mark = out.length;
    try {
      x2.nosync ? (bind(out, x2.portal, name, x2.values, void 0, x2.formats || void 0), execute(out, x2.portal, x2.rows)) : run(out, x2.portal, name, x2.values, x2.rows, x2.flushing, x2.formats);
    } catch (error2) {
      out.truncate(mark);
      throw error2;
    }
    x2.flushing || (x2.synced = true);
    const oids = x2.entry ? x2.entry.oids : x2.params || (x2.loose ? null : x2.query.wire.built.oids);
    oids ? debug(x2.statement.text, x2.values, oids) : x2.later = true;
  }
  function logged(item, oids) {
    item.later && oids && (item.later = false, debug(item.statement.text, item.values, oids));
  }
  function usable2(entry, statement2) {
    return entry.oids !== null && (entry.state === "parsing" || entry.state === "ready" && entry.version === statement2.version);
  }
  function learned(entry, statement2) {
    const shape = entry.oids.join() + ":" + entry.columns.map((x2) => x2.type).join();
    if (statement2.shape !== shape) {
      statement2.shape === void 0 || statement2.version++;
      statement2.shape = shape;
    }
    entry.version = statement2.version;
  }
  function inferred(built) {
    for (let i = 0; i < built.oids.length; i++) {
      if (!built.oids[i])
        return true;
    }
    return false;
  }
  function serialize(oids, built, cache) {
    const serializers = cache.serializers || (cache.serializers = oids.map((x2, i) => events.serializer(built.oids[i] || x2))), values2 = built.values, out2 = new Array(values2.length);
    for (let i = 0; i < values2.length; i++) {
      out2[i] = values2[i] === null ? null : serializers[i](values2[i]);
      out2[i] === null || out2[i] === void 0 || typeof out2[i] === "string" || out2[i] instanceof Uint8Array || Buffer.byteLength(out2[i]);
    }
    return out2;
  }
  function transaction2() {
    return !!connection2.lease && connection2.lease.kind === "transaction";
  }
  function described(x2) {
    x2.describing = false;
    x2.described = true;
    if (x2.halted)
      return x2.own = x2.halted, sync2(x2, !!connection2.lease);
    const { built } = x2.query.wire, name = x2.statement.name, params = x2.params || [], columns2 = x2.columns || [];
    try {
      if (x2.verify) {
        const previous2 = x2.previous;
        if (previous2 && same2(previous2, params, columns2)) {
          if (x2.original) {
            x2.own = x2.original;
            return sync2(x2);
          }
        } else if (previous2) {
          stale(previous2);
          x2.statement.version++;
        }
        x2.values = serialize(params, built, {});
        return run2(x2, "");
      }
      const entry = x2.entry;
      entry && (entry.oids = params, entry.columns = columns2, learned(entry, x2.statement));
      x2.values = serialize(params, built, entry || {});
      run2(x2, name);
    } catch (error2) {
      x2.own = error2;
      x2.batch ? (parse(out, "", refused), x2.parses.push(""), abort(x2)) : sync2(x2, !!connection2.lease);
    }
  }
  function same2(entry, params, columns2) {
    const a2 = entry.oids || [], b2 = entry.columns;
    return !!b2 && a2.length === params.length && params.every((x2, i) => x2 === a2[i]) && b2.length === columns2.length && columns2.every((x2, i) => x2.type === b2[i].type);
  }
  function describe2(statement2, oids, query2) {
    return new Promise((resolve, reject) => {
      const x2 = Exchange("describe", null, connection2.lease, (x3) => {
        parse(out, "", statement2.text, oids);
        describe(out, "S", "");
        sync2(x3);
      });
      x2.for = query2 || null;
      x2.resolve = resolve;
      x2.reject = reject;
      queue(x2);
    });
  }
  function simple(query2, sql) {
    const x2 = Exchange("simple", query2, connection2.lease, (x3) => {
      debug(sql, [], []);
      query(out, sql);
      x3.synced = true;
    });
    x2.text = sql;
    x2.results = [];
    x2.ends = ending.test(sql);
    x2.streaming = x2.open = !!query2.streaming;
    options.scheduler && cost(x2);
    queue(x2);
  }
  function local(query2, error2) {
    queue(Exchange("query", query2, connection2.lease, () => {
      throw error2;
    }));
  }
  function cancel3(query2) {
    if (query2.parts)
      return cancelBatch(query2);
    if (stash && sent[0] && sent[0].query === query2) {
      sent[0].own = Errors.generic("57014", "canceling statement due to user request");
      go();
      return Promise.resolve();
    }
    if (running.has(query2) || sent[0] && sent[0].query === query2 && sent[0].awaiting)
      return query2.aborted = Errors.generic("57014", "canceling statement due to user request"), Promise.resolve();
    const i = pending.findIndex((x3) => x3.query === query2 || x3.for === query2);
    if (i !== -1) {
      const [x3] = pending.splice(i, 1);
      x3 === fence && (fence = null);
      uncost(x3);
      settleError(x3, Errors.generic("57014", "canceling statement due to user request"));
      release();
      return Promise.resolve();
    }
    const x2 = sent.find((x3) => x3.query === query2 || x3.for === query2);
    if (!x2)
      return Promise.resolve();
    if (x2.describing && (x2 === sent[0] || !query2.timedOut))
      return x2.halted = Errors.generic("57014", "canceling statement due to user request"), x2 === sent[0] ? cancelling(x2) : Promise.resolve();
    if (x2 === sent[0] && x2.completed)
      return expect(x2), Promise.resolve();
    if (x2 === sent[0] && (query2.active || x2.for))
      return cancelling(x2);
    quiet(x2);
    return new Promise((resolve, reject) => x2.cancel = { resolve, reject });
  }
  function turn(x2) {
    x2.silence && (timers.clearTimeout(x2.silence), x2.silence = null);
    const go2 = () => {
      x2.silence = null;
      if (closed || x2.done || sent[0] !== x2)
        return x2.cancel.resolve();
      if (x2.completed)
        return expect(x2), x2.cancel.resolve();
      cancelling(x2).then(x2.cancel.resolve, x2.cancel.reject);
    };
    x2.query && x2.query.timedOut && options.query_timeout ? x2.silence = timers.setTimeout(go2, options.query_timeout * 1e3) : defer(go2);
  }
  function quiet(x2) {
    if (!options.cancel_timeout || x2.silence)
      return;
    const ms = options.cancel_timeout * 1e3, check = () => {
      x2.silence = null;
      const query2 = x2.query || x2.for;
      if (closed || x2.done || !query2 || query2.settled)
        return;
      const idle2 = timers.now() - heard;
      idle2 >= ms ? destroy(Errors.generic("CANCEL_UNANSWERED", "The server sent nothing within cancel_timeout (" + options.cancel_timeout + " seconds) while a canceled query waited, so whether it ran is unknown")) : x2.silence = timers.setTimeout(check, ms - idle2);
    };
    x2.silence = timers.setTimeout(check, ms);
  }
  function cancelling(x2) {
    expect(x2);
    connection2.cancelling++;
    return ready.cancel().then(landed, (error2) => {
      landed(true);
      throw error2;
    });
  }
  function landed(done2) {
    connection2.cancelling--;
    if (closed)
      return;
    if (!done2) {
      destroy(Errors.generic(
        "CANCEL_UNANSWERED",
        "The server did not close a cancel request in time, so the connection was closed rather than reused"
      ));
    } else if (!connection2.cancelling) {
      release();
      events.onready(connection2);
    }
  }
  function expect(x2) {
    options.cancel_timeout && !x2.unanswered && (x2.unanswered = timers.setTimeout(() => unanswered(x2), options.cancel_timeout * 1e3));
  }
  function unanswered(x2) {
    x2.unanswered = null;
    const query2 = x2.batch ? x2.batch.query : x2.query || x2.for;
    if (closed || x2.done && !x2.batch || !query2 || query2.settled)
      return;
    destroy(Errors.generic(
      "CANCEL_UNANSWERED",
      "The server did not answer within cancel_timeout (" + options.cancel_timeout + " seconds) after a query was canceled, so whether it ran is unknown"
    ));
  }
  function answered(x2) {
    x2.silence && (timers.clearTimeout(x2.silence), x2.silence = null);
    x2.unanswered && (!x2.batch || x2.batch.query.settled) && (timers.clearTimeout(x2.unanswered), x2.unanswered = null);
  }
  function cancelBatch(query2) {
    const x2 = sent.find((x3) => x3.batch && x3.batch.query === query2);
    if (x2) {
      if (x2 === sent[0])
        return cancelling(x2);
      quiet(x2);
      return new Promise((resolve, reject) => x2.cancel = { resolve, reject });
    }
    const first2 = pending.find((x3) => x3.batch && x3.batch.query === query2);
    if (first2) {
      first2.own = Errors.generic("57014", "canceling statement due to user request");
      first2.write = () => {
        throw first2.own;
      };
    }
    return Promise.resolve();
  }
  function close2() {
    closing || (connection2.closing = true, closing = new Promise((r) => {
      connection2.onended = r;
      idle() && terminate2();
    }));
    return closing;
  }
  function idle() {
    return sent.length === 0 && pending.length === 0;
  }
  function terminate2() {
    if (closed)
      return connection2.onended && connection2.onended();
    flush2();
    socket.end(Terminate());
  }
  function destroy(error2) {
    closing || (connection2.closing = true, closing = Promise.resolve());
    socket.destroy(error2);
  }
  function onclose(error2) {
    if (closed)
      return;
    out.take();
    connection2.blocker = null;
    fence = null;
    connection2.notables = 0;
    connection2.weight = 0;
    connection2.heavies = 0;
    const head = sent[0], failed2 = head && head.error && head.error.severity === "FATAL" ? head.error : null, fatal = connection2.fatal || failed2;
    connection2.uncertain = !!(fatal && head && head.ends);
    connection2.closed = closed = Errors.connection(closing ? "CONNECTION_DESTROYED" : "CONNECTION_CLOSED", options, ready.host, ready.port);
    closed.cause = fatal || error2 || void 0;
    sent.concat(pending).forEach((x2) => x2.cancel && x2.cancel.resolve());
    sent.splice(0).forEach((x2) => {
      x2.stream && x2.stream.destroy(closed);
      x2.own ? settle(x2) : failed2 ? settleError(x2, x2 === head ? failed2 : copy(failed2)) : settleError(x2, copy(closed));
    });
    pending.splice(0).forEach((x2) => x2.own ? settle(x2) : settleError(x2, copy(closed)));
    running.forEach((query2) => query2.settled || query2.reject(decorate(query2, copy(closed))));
    running.clear();
    open2.clear();
    connection2.onended && connection2.onended();
    events.onclose(connection2, closed);
  }
  function decorate(query2, error2) {
    return queryError(error2, query2, options.debug);
  }
  function settleError(x2, error2) {
    answered(x2);
    x2.kind === "describe" ? x2.reject(error2) : x2.query && !x2.query.settled && x2.query.reject(decorate(x2.query, error2));
  }
  function debug(text3, values2, oids) {
    typeof options.debug === "function" && options.debug(connection2.id, text3, values2, oids);
  }
  function wrote(x2) {
    const trace = x2.trace;
    traced3++;
    trace.query = x2.text || x2.statement.text;
    trace.statement = x2.statement ? x2.statement.name : "";
    trace.parameters = options.debug ? x2.query.parameters : void 0;
    trace.connection = connection2.id;
    trace.host = connection2.host;
    trace.port = connection2.port;
    unflushed.push(trace);
  }
  function stamp() {
    const at2 = now();
    for (const trace of unflushed)
      trace.sent = at2;
    unflushed.length = 0;
  }
  function first() {
    const x2 = sent[0];
    x2 && x2.trace && x2.trace.firstByte === null && (x2.trace.firstByte = now());
  }
  function frame(type, x2, start2, end) {
    if (!events.typed && stash === null && (type === 84 || type === 116) && events.unknown(type === 84 ? rowDescription(x2, start2, end, oidOf) : parameterDescription(x2, start2))) {
      stash = { type, x: Buffer.from(x2.subarray(start2, end)) };
      frames.pause();
      return events.need(connection2);
    }
    dispatch(type, x2, start2, end);
  }
  function go() {
    if (!stash)
      return;
    const { type, x: x2 } = stash;
    at = timers.now();
    dispatch(type, x2, 0, x2.length);
    stash = null;
    wake();
  }
  function wake() {
    at = timers.now();
    frames.resume();
  }
  function dispatch(type, x2, start2, end) {
    traced3 && first();
    try {
      type === 68 ? DataRow(x2, start2) : type === 100 ? CopyData2(x2, start2, end) : type === 90 ? ReadyForQuery(x2, start2) : type === 67 ? CommandComplete(x2, start2, end) : type === 50 ? BindComplete() : type === 49 ? ParseComplete() : type === 51 ? null : type === 116 ? ParameterDescription(x2, start2) : type === 84 ? RowDescription(x2, start2) : type === 110 ? NoData() : type === 69 ? ErrorResponse(x2, start2, end) : type === 115 ? PortalSuspended() : type === 73 ? EmptyQueryResponse() : type === 65 ? NotificationResponse(x2, start2) : type === 78 ? NoticeResponse(x2, start2, end) : type === 83 ? ParameterStatus(x2, start2) : type === 71 ? CopyInResponse() : type === 72 ? CopyOutResponse() : type === 87 ? CopyBothResponse() : type === 99 ? CopyDone2() : type === 86 ? unsupported("FunctionCallResponse") : type === 118 ? unsupported("NegotiateProtocolVersion") : null;
    } catch (error2) {
      const x3 = sent[0];
      x3 ? fail(x3, error2) : destroy(error2);
    }
    connection2.blocker && !holds(connection2.blocker) && (connection2.blocker = null, release());
    out.length && schedule();
  }
  function fail(x2, error2) {
    x2.error = x2.error || error2;
    x2.describing = false;
    x2.open = false;
    x2.batch ? abort(x2) : sync2(x2);
  }
  function unsupported(x2) {
    sent[0] && fail(sent[0], Errors.notSupported(x2));
  }
  function ParseComplete() {
    const x2 = sent[0], name = x2.parses.shift();
    name && x2.entry && x2.entry.name === name && x2.entry.owner === x2 && x2.entry.state === "parsing" && (x2.entry.state = "ready");
  }
  function BindComplete() {
    const x2 = sent[0];
    x2.bound = true;
    if (!x2.columns && x2.entry) {
      x2.columns = x2.entry.columns;
      x2.result.columns = shown(x2, x2.columns);
    }
  }
  function ParameterDescription(x2, start2) {
    const item = sent[0];
    item.params = parameterDescription(x2, start2);
    item.statement && item.statement.seen && (item.statement.seen.params = item.params);
    item.loose && item.entry && item.entry.owner === item && item.entry.oids === null && (item.entry.oids = item.params);
    logged(item, item.params);
  }
  function RowDescription(x2, start2) {
    received(sent[0], rowDescription(x2, start2, 0, column2));
  }
  function NoData() {
    received(sent[0], []);
  }
  function received(x2, columns2) {
    if (x2.kind === "simple" && x2.result.command !== null) {
      x2.results.push(x2.result);
      x2.result = new Result();
    }
    x2.columns = columns2;
    x2.result.columns = shown(x2, columns2);
    if (x2.learn) {
      x2.learn = false;
      x2.entry && x2.entry.owner === x2 && (x2.entry.columns = columns2, learned(x2.entry, x2.statement));
    }
    x2.describing && described(x2);
  }
  function column2(name, table, number2, type) {
    const parser = events.parser(type), x2 = {
      name: transform.column.from ? transform.column.from(name) : name,
      parser: parser.identity ? null : parser,
      decode: events.decoder(type, parser),
      table,
      number: number2,
      type
    };
    transform.column.from && (x2._name = name);
    return x2;
  }
  function shown(x2, columns2) {
    if (!x2.query || !x2.query.untransformed || !columns2)
      return columns2;
    let plain3 = plains.get(columns2);
    plain3 || plains.set(columns2, plain3 = transform.column.from ? columns2.map((c2) => ({ ...c2, name: c2._name })) : columns2.slice());
    return plain3;
  }
  function DataRow(x2, start2) {
    const item = sent[0], { query: query2 } = item, raw = query2.isRaw, from = raw !== true && !query2.untransformed ? transform.value.from : null, shape = item.shaped === item.columns ? item.reader : (item.shaped = item.columns, item.reader = query2.ownParsers && raw !== true ? Parsed(shown(item, item.columns), query2.ownParsers, events.decoder) : Rows(shown(item, item.columns))), columns2 = shape.columns, fast = raw !== true && read(shape, !!raw, text2, from), n = columns2.length, result = item.result;
    let row;
    if (fast) {
      row = fast(x2, start2 + 7);
    } else {
      row = raw ? new Array(n) : {};
      let i = start2 + 7;
      for (let j = 0; j < n; j++) {
        const length = x2[i] << 24 | x2[i + 1] << 16 | x2[i + 2] << 8 | x2[i + 3], column3 = columns2[j];
        i += 4;
        let value2 = null;
        if (length !== -1) {
          value2 = raw === true ? Buffer.from(x2.subarray(i, i + length)) : column3.decode ? column3.decode(x2, i, i + length) : column3.parser ? column3.parser(text2(x2, i, i + length)) : text2(x2, i, i + length);
          i += length;
        }
        from && (value2 = from(value2, column3));
        raw ? row[j] = value2 : column3.name === "__proto__" ? own2(row, column3.name, value2) : row[column3.name] = value2;
      }
    }
    const out2 = transform.row.from && !query2.untransformed ? transform.row.from(row) : row;
    query2.forEachFn ? query2.forEachFn(out2, result) : result[result.length] = out2;
  }
  function CommandComplete(x2, start2, end) {
    const item = sent[0], { command, count } = commandComplete(x2, start2, end), result = item.result;
    result.command = command;
    result.count = count;
    result.state = connection2.backend;
    result.statement = item;
    item.query && (item.query.source = item);
    item.kind === "simple" || (result.columns = result.columns || shown(item, item.columns));
    item.final && (item.stream && Object.assign(item.stream, { count, command }), item.final(), item.final = null);
    item.kind !== "simple" && (item.completed = true);
    if (item.kind === "simple") {
      item.results.push(item.result);
      item.result = new Result();
      return;
    }
    if (item.rows) {
      item.finished = true;
      item.flushing && sync2(item);
      if (result.count || result.length)
        (item.last = new Promise((r) => r(item.query.cursorFn(result)))).catch(noop4);
    }
    item.nosync && !item.error && part2(item);
  }
  function unsafe(item) {
    const error2 = () => Errors.generic("UNSAFE_TRANSACTION", "Only use sql.begin, sql.reserved or max: 1");
    rolling = true;
    item.own = error2();
    sent.forEach((x2) => x2.kind !== "local" && (x2.own = error2()));
    pending.unshift(Exchange("internal", null, null, (x2) => (query(out, "rollback"), x2.synced = true)));
  }
  function EmptyQueryResponse() {
    const item = sent[0];
    item.kind === "simple" && (item.results.push(item.result), item.result = new Result());
    item.nosync && !item.error && part2(item);
  }
  async function PortalSuspended() {
    const item = sent[0];
    if (!item.flushing)
      return item.suspended = true;
    try {
      item.awaiting = true;
      const next = await item.query.cursorFn(item.result);
      item.awaiting = false;
      item.result = new Result();
      if (closed || item.synced || sent[0] !== item)
        return;
      if (item.query.aborted)
        throw item.query.aborted;
      next === CLOSE ? (close(out, "P", ""), sync2(item)) : (execute(out, "", item.rows), flush(out), schedule());
    } catch (error2) {
      item.awaiting = false;
      if (closed || item.synced || sent[0] !== item)
        return;
      fail(item, error2);
    }
    refresh();
  }
  function ErrorResponse(x2, start2, end) {
    const item = sent[0], error2 = Errors.postgres(error(x2, start2, end));
    if (!item)
      return connection2.fatal = error2;
    const stream = item.stream;
    item.stream = null;
    stream && timers.setImmediate(() => stream.destroy(error2));
    item.final && (item.final(error2), item.final = null);
    fail(item, error2);
  }
  function ReadyForQuery(x2, start2) {
    connection2.status = status = readyForQuery(x2, start2);
    frames.own(false);
    const item = sent.shift();
    options.scheduler && timed(item);
    item.done = true;
    item.open = false;
    item.trace && traced3--;
    item.kind === "internal" && (rolling = false);
    status !== "I" && !rolling && !item.lease && !connection2.lease && options.max !== 1 && unsafe(item);
    connection2.blocker === item && (connection2.blocker = null);
    settle(item);
    item.entry && item.entry.owner === item && (item.entry.owner = null);
    while (sent.length && sent[0].kind === "local")
      settle(sent.shift());
    release();
    const next = sent[0];
    if (next && next.query) {
      next.query.active = true;
      next.cancel && turn(next);
    }
    closing && idle() && terminate2();
    events.onready(connection2);
  }
  function settle(x2) {
    answered(x2);
    settling(x2);
    x2.batch && answered(x2);
  }
  function settling(x2) {
    if (x2.kind === "internal")
      return;
    if (x2.kind === "describe") {
      return x2.error ? x2.reject(x2.error) : x2.resolve({ params: x2.params || [], columns: x2.columns });
    }
    const { query: query2 } = x2, cursor = x2.origin || (x2.portal ? x2 : null);
    cursor && (x2.own || x2.error || !x2.suspended) && unfence(cursor);
    if (x2.own)
      return query2.reject(decorate(query2, x2.own));
    if (x2.error)
      return failed(x2);
    if (x2.suspended)
      return suspended(x2);
    x2.last ? x2.last.then(() => query2.settled || finish2(x2), (error2) => query2.settled || query2.reject(decorate(query2, error2))) : query2.settled || finish2(x2);
  }
  function unfence(cursor) {
    if (!open2.delete(cursor) || open2.size || !fence)
      return;
    fence = null;
    release();
  }
  function failed(x2) {
    const entry = x2.kind === "query" ? x2.entry : null;
    const parsing = x2.fresh || entry && entry.owner === x2 && entry.state === "parsing";
    if (x2.error.code === "42P05" && x2.kind === "query" && x2.statement.name && parsing) {
      entry && drop(entry);
      x2.statement.name += "_";
      return retryable(x2) ? again(x2, null) : settleError(x2, x2.error);
    }
    if (!entry)
      return settleError(x2, x2.error);
    if (entry.owner === x2 && entry.state === "parsing")
      return drop(entry), settleError(x2, x2.error);
    if (x2.bound)
      return settleError(x2, x2.error);
    if (x2.error.code === "26000") {
      drop(entry);
      return retryable(x2) ? again(x2, null) : settleError(x2, x2.error);
    }
    if (retryable(x2))
      return again(x2, x2.error);
    stale(entry);
    settleError(x2, x2.error);
  }
  function stale(entry) {
    prepared.get(entry.name) === entry && (entry.state = "stale");
  }
  function retryable(x2) {
    return !x2.retried && !x2.batch && !x2.cancel && !x2.query.cancelled && !x2.query.cursorFn && !x2.streaming && x2.lease === connection2.lease && status === "I" && !closing && (sent.length === 0 || !x2.lease && options.max !== 1);
  }
  function again(x2, original) {
    const retry = Exchange("query", x2.query, x2.lease, extended);
    retry.statement = x2.statement;
    retry.ends = x2.ends;
    retry.retried = true;
    retry.original = original;
    retry.previous = x2.entry;
    retry.trace = x2.trace;
    retry.cost = x2.cost;
    if (sent.length)
      return queue(retry);
    pending.unshift(retry);
    release();
  }
  function suspended(x2) {
    const cursor = x2.origin || x2, { query: query2 } = x2;
    running.add(query2);
    new Promise((r) => r(query2.cursorFn(x2.result))).then((next) => {
      running.delete(query2);
      if (query2.settled)
        return unfence(cursor);
      queue(step(cursor, next === CLOSE || !!query2.aborted, query2.aborted || null));
    }, (error2) => {
      running.delete(query2);
      if (query2.settled)
        return unfence(cursor);
      queue(step(cursor, true, error2));
    });
  }
  function step(cursor, end, failure) {
    const x2 = Exchange("step", cursor.query, cursor.lease, stepped);
    x2.origin = cursor;
    x2.statement = cursor.statement;
    x2.entry = cursor.entry;
    x2.columns = cursor.columns;
    x2.portal = cursor.portal;
    x2.rows = cursor.rows;
    x2.end = end;
    x2.failure = failure;
    return x2;
  }
  function stepped(x2) {
    const cursor = x2.origin;
    if (connection2.lease !== cursor.lease || cursor.epoch !== epoch2) {
      if (x2.failure)
        throw x2.failure;
      if (!x2.end)
        throw outlived();
      return skip;
    }
    x2.own = x2.failure;
    x2.end ? close(out, "P", x2.portal) : execute(out, x2.portal, x2.rows);
    sync2(x2);
  }
  function outlived() {
    return Errors.generic("UNSAFE_TRANSACTION", "The cursor outlived its transaction");
  }
  function finish2(x2) {
    const { query: query2 } = x2;
    if (x2.kind === "simple") {
      x2.result.command !== null && x2.results.push(x2.result);
      const results = x2.results;
      return query2.resolve(results.length > 1 ? results : results[0] || x2.result);
    }
    query2.resolve(x2.result);
  }
  function NotificationResponse(x2, start2) {
    const { pid, channel, payload } = notification(x2, start2);
    events.onnotify && guard(events.onnotify, channel, payload, pid);
  }
  function guard(fn, ...xs2) {
    try {
      fn(...xs2);
    } catch (error2) {
      noop4(error2);
    }
  }
  function NoticeResponse(x2, start2, end) {
    const notice = error(x2, start2, end);
    listened(channels.notice) && channels.notice.publish({
      notice,
      connection: connection2.id,
      host: connection2.host,
      port: connection2.port,
      database: options.database
    });
    options.onnotice ? guard(options.onnotice, notice) : options.onnotice === false || console.log(notice);
  }
  function ParameterStatus(x2, start2) {
    const [k, v2] = parameterStatus(x2, start2);
    connection2.parameters[k] = v2;
    events.onparameter && guard(events.onparameter, k, v2);
  }
  function writeData(chunk, callback) {
    const mark = out.length;
    try {
      copyData(out, chunk);
    } catch (error2) {
      out.truncate(mark);
      return callback(error2);
    }
    flush2() ? callback() : drained = callback;
  }
  function writable(item) {
    return {
      autoDestroy: true,
      write(chunk, encoding, callback) {
        writeData(chunk, callback);
      },
      destroy(error2, callback) {
        callback(error2);
        item.stream = null;
        if (!item.copied && !closed && !item.error) {
          copyFail(out, (error2 || "The COPY stream was destroyed") + "");
          item.copied = true;
          item.open = false;
          schedule(true);
          refresh();
        }
      },
      final(callback) {
        copyDone(out);
        item.copied = true;
        item.open = false;
        item.final = callback;
        schedule(true);
        refresh();
      }
    };
  }
  function CopyInResponse() {
    const item = sent[0];
    item.stream = new Stream.Writable(writable(item));
    item.query.resolve(item.stream);
  }
  function readable(item) {
    return () => {
      item.wanted = true;
      if (!frames.paused())
        return;
      wake();
      frames.paused() || socket.resume();
    };
  }
  function abandoned(item) {
    return (error2, callback) => {
      callback(error2);
      if (!item.stream)
        return;
      item.stream = null;
      if (frames.paused()) {
        wake();
        frames.paused() || socket.resume();
      }
    };
  }
  function CopyOutResponse() {
    const item = sent[0];
    item.stream = new Stream.Readable({ read: readable(item), destroy: abandoned(item) });
    item.open = false;
    frames.own(true);
    item.query.resolve(item.stream);
  }
  function CopyBothResponse() {
    const item = sent[0];
    item.stream = new Stream.Duplex({ ...writable(item), read: readable(item) });
    frames.own(true);
    item.query.resolve(item.stream);
  }
  function CopyData2(x2, start2, end) {
    const item = sent[0];
    if (!item.stream)
      return;
    item.wanted = false;
    if (!item.stream.push(frames.owns(x2) ? x2.subarray(start2 + 5, end) : Buffer.from(x2.subarray(start2 + 5, end))) && !item.wanted) {
      frames.pause();
      socket.pause();
    }
  }
  function CopyDone2() {
    frames.own(false);
    const item = sent[0];
    item.stream && item.stream.push(null);
    item.stream = null;
  }
}
function oidOf(name, table, number2, type) {
  return type;
}
function copy(error2) {
  const x2 = Object.create(Object.getPrototypeOf(error2), Object.getOwnPropertyDescriptors(error2));
  Object.defineProperty(x2, "stack", { value: error2.stack, writable: true, configurable: true });
  ["query", "parameters", "args", "types"].forEach((k) => delete x2[k]);
  return x2;
}
function key(name) {
  const x2 = JSON.stringify(String(name));
  return name === "__proto__" ? "[" + x2 + "]" : x2;
}
function own2(row, name, value2) {
  Object.defineProperty(row, name, { value: value2, writable: true, enumerable: true, configurable: true });
}
function Exchange(kind, query2, lease, write) {
  return {
    kind,
    query: query2,
    lease,
    write,
    trace: query2 && query2.trace || null,
    statement: null,
    text: "",
    entry: null,
    fresh: null,
    previous: null,
    parses: [],
    values: null,
    params: null,
    columns: null,
    shaped: null,
    reader: null,
    result: new Result(),
    results: null,
    origin: null,
    portal: "",
    rows: 0,
    end: false,
    failure: null,
    flushing: false,
    streaming: false,
    open: false,
    alone: !!(query2 && query2.alone),
    describing: false,
    learn: false,
    batch: null,
    nosync: false,
    aborted: false,
    flushed: false,
    loose: false,
    gate: false,
    later: false,
    formats: null,
    verify: false,
    synced: false,
    bound: false,
    suspended: false,
    finished: false,
    done: false,
    ends: false,
    epoch: 0,
    retried: false,
    original: null,
    error: null,
    own: null,
    cancel: null,
    halted: null,
    unanswered: null,
    silence: null,
    completed: false,
    for: null,
    stream: null,
    copied: false,
    wanted: false,
    final: null,
    resolve: null,
    reject: null,
    cost: void 0
  };
}
function dated(oid) {
  return oid === 1184 || oid === 1114 || oid === 1082;
}
function Entry(name, owner, oids) {
  return { name, owner, oids, columns: null, serializers: null, binary: null, binaryOf: null, state: "parsing", version: -1 };
}
function Rows(columns2) {
  let state = states.get(columns2);
  if (state === void 0) {
    state = {
      columns: columns2,
      seen: 0,
      object: null,
      array: null,
      variants: null,
      compilable: compiles && columns2.length <= 512 && !columns2.some((x2) => String(x2.name) === "__proto__")
    };
    states.set(columns2, state);
  }
  return state;
}
function Parsed(columns2, parsers, decoder) {
  const state = Rows(columns2), list = columns2.map(
    typeof parsers === "function" ? (c2, i) => parsers(c2, i) || null : (c2) => c2.type in parsers ? parsers[c2.type] || null : c2.parser
  );
  if (list.every((x2, i) => x2 === columns2[i].parser))
    return state;
  const variants = state.variants || (state.variants = []), found = variants.find((v2) => v2.list.every((x2, i) => x2 === list[i]));
  if (found)
    return found.state;
  const variant = { list, state: Rows(columns2.map((c2, i) => list[i] === c2.parser ? c2 : { ...c2, parser: list[i], decode: list[i] && decoder(c2.type, list[i]) })) };
  variants.length === variety && variants.shift();
  variants.push(variant);
  return variant.state;
}
function read(state, array, text3, from) {
  const key2 = array ? "array" : "object";
  if (state[key2] !== null)
    return state[key2];
  if (!state.compilable || ++state.seen < after)
    return null;
  try {
    return state[key2] = compile(state.columns, array, text3, from);
  } catch (_) {
    compiles = state.compilable = false;
    return null;
  }
}
function compile(columns2, array, text3, from) {
  const locals = [], body2 = ["let l = 0"], at = "x, i, i + l";
  columns2.forEach((c2, j) => {
    c2.decode ? locals.push("d" + j + " = c[" + j + "].decode") : c2.parser && locals.push("p" + j + " = c[" + j + "].parser");
    const value2 = c2.decode ? "d" + j + "(" + at + ")" : c2.parser ? "p" + j + "(text(" + at + "))" : "text(" + at + ")";
    body2.push(
      "l = (x[i] << 24) | (x[i + 1] << 16) | (x[i + 2] << 8) | x[i + 3]",
      "i += 4",
      "let v" + j + " = null",
      "l !== -1 && (v" + j + " = " + value2 + ", i += l)",
      from ? "v" + j + " = from(v" + j + ", c[" + j + "])" : ""
    );
  });
  body2.push(
    array ? "return [" + columns2.map((c2, j) => "v" + j).join(",") + "]" : "return {" + columns2.map((c2, j) => key(c2.name) + ":v" + j).join(",") + "}"
  );
  return new Function(
    "c",
    "text",
    "from",
    // eslint-disable-line
    (locals.length ? "const " + locals.join(", ") + "\n" : "") + "return function row(x, i) {\n" + body2.filter(Boolean).join("\n") + "\n}"
  )(columns2, text3, from);
}
var slow, notable, text2, noop4, ending, limit, refused, skip, held, unknown, states, after, variety, ids, compiles;
var init_connection = __esm({
  "node_modules/postgres/src/connection.js"() {
    init_protocol();
    init_errors();
    init_result();
    init_query();
    init_diagnostics();
    slow = 100;
    notable = 5;
    text2 = text;
    noop4 = () => {
    };
    ending = /^\s*(commit|end|abort|rollback(?!\s+to\b)|prepare\s+transaction)\b/i;
    limit = 1e3;
    refused = "postgres.js: query could not be built";
    skip = /* @__PURE__ */ Symbol("skip");
    held = /* @__PURE__ */ Symbol("held");
    unknown = 100;
    states = /* @__PURE__ */ new WeakMap();
    after = 16;
    variety = 16;
    ids = 1;
    compiles = true;
  }
});

// node_modules/postgres/src/pool.js
function Pool(options, types2) {
  const { setTimeout: setTimeout2, clearTimeout: clearTimeout2, now: now2 } = options.timers, statements = Statements(options.scheduler), connections = /* @__PURE__ */ new Set(), list = [], waiting = Queue(), events = {
    parser: types2.parser,
    decoder: types2.decoder,
    binary: types2.binary,
    serializer: types2.serializer,
    plain: types2.plain,
    onready,
    onclose,
    onnotify: options.onnotify,
    onparameter,
    ontimed,
    typed: options.fetch_types === false,
    unknown: (oids) => !typesLoaded && types2.unknown(oids),
    need
  }, work = { fast: 0, slow: 0, at: 0 };
  const signal = { aborted: false, sockets: /* @__PURE__ */ new Set() }, replacing = [], eager = types2.named || !!options.eager_types, paused = /* @__PURE__ */ new Set();
  let opening = 0, ending2 = null, used = false, endTimer = null, retries = 0, failingSince = null, nextAttempt = 0, retryTimer = null, typesLoaded = options.fetch_types === false, typesError = null, typesFailed = 0, failure = null, typesLoading = false, retryTypes = null, typeRetries = 0, typesFailing = null;
  const pool = {
    query: query2,
    lease,
    withdraw,
    cancel: cancel3,
    end,
    close: close2,
    stats() {
      return {
        connections: connections.size,
        opening,
        idle: [...connections].filter((x2) => inflight(x2) === 0 && !x2.lease).length,
        leased: [...connections].filter((x2) => x2.lease).length,
        waiting: waiting.length
      };
    }
  };
  return pool;
  function query2(q, lease2) {
    options.query_timeout && !q.timer && !q.settled && !q.cursorFn && !q.streaming && deadline(q);
    if (ending2 && !lease2)
      return q.reject(queryError(Errors.connection("CONNECTION_ENDED", options, options.host[0], options.port[0]), q, options.debug));
    if (q.parts)
      return batch(q, lease2);
    let built;
    try {
      built = q.build();
    } catch (error2) {
      return unbuilt(q, error2, lease2);
    }
    const free = !lease2 && options.max !== 1;
    if (q.options.simple && !built.values.length) {
      const known = (free || options.scheduler) && statements.known(built.text);
      q.alone = free && alone(known);
      options.scheduler && (q.cost = known);
      return place({ q, simple: built.text, exclusive: !!q.streaming || q.alone }, lease2);
    }
    if (q.onlyDescribe)
      return describeOnly(q, built, lease2);
    const statement2 = statements.get(built, options.prepare && q.options.prepare !== false);
    q.alone = free && alone(statement2.live ? statement2 : statements.known(built.text));
    q.wire = { statement: statement2, built };
    options.scheduler && (q.cost = statement2.cost);
    place({ q, statement: statement2, typed: !typesLoaded && unknown2(built.oids), exclusive: !!q.cursorFn || !!q.streaming || q.alone }, lease2);
  }
  function unknown2(oids) {
    for (let i = 0; i < oids.length; i++) {
      if (oids[i] && !types2.known(oids[i]))
        return true;
    }
    return false;
  }
  function deadline(q) {
    q.timer = setTimeout2(() => {
      q.timer = null;
      q.settled || (q.timedOut = true, cancel3(q).catch(noop5));
    }, options.query_timeout * 1e3);
  }
  function batch(q, lease2) {
    const parts2 = q.parts;
    if (!parts2.length)
      return q.resolve([]);
    for (let i = 0; i < parts2.length; i++) {
      try {
        parts2[i].build();
      } catch (error2) {
        error2 && typeof error2 === "object" && (error2.index = i);
        return unbuilt(q, error2, lease2);
      }
    }
    parts2.forEach((x2) => {
      const built = x2.built;
      x2.wire = { statement: statements.get(built, options.prepare && x2.options.prepare !== false), built };
    });
    const run3 = (c2) => (q.connection = c2, c2.batch(q, parts2), q.onwrite && q.onwrite());
    place({ q, run: run3, typed: !typesLoaded && parts2.some((x2) => unknown2(x2.built.oids)) }, lease2);
  }
  function describeOnly(q, built, lease2) {
    const statement2 = { name: "", text: built.text, oids: built.oids, columns: null }, run3 = (c2) => (q.connection = c2, c2.describe(statement2, built.oids, q).then(
      ({ params, columns: columns2 }) => q.resolve({ string: built.text, types: params, name: "", columns: columns2 }),
      (error2) => q.reject(queryError(error2, q, options.debug))
    ), q.onwrite && q.onwrite());
    lease2 ? run3(lease2.connection) : place({ run: run3, q, reject: (error2) => q.reject(queryError(error2, q, options.debug)) });
  }
  function unbuilt(q, error2, lease2) {
    error2 = queryError(error2, q, options.debug);
    if (!lease2 || lease2.released || lease2.connection.closed)
      return q.reject(error2);
    q.connection = lease2.connection;
    lease2.connection.local(q, error2);
    q.onwrite && q.onwrite();
  }
  function place(job, lease2) {
    used = true;
    const missing = !lease2 && retype();
    if (missing)
      return reject(job, missing);
    if (job.q && job.q.cancelled)
      return job.q.reject(queryError(Errors.generic("57014", "canceling statement due to user request"), job.q, options.debug));
    if (lease2) {
      return lease2.connection.closed ? job.q.reject(queryError(lease2.connection.closed, job.q, options.debug)) : lease2.released ? job.q.reject(queryError(ended(lease2), job.q, options.debug)) : run2(lease2.connection, job);
    }
    if (signal.aborted)
      return reject(job, Errors.connection("CONNECTION_DESTROYED", options, options.host[0], options.port[0]));
    if (failingFast())
      return reject(job, copy2(failure.error));
    const c2 = waiting.length === 0 && pick(job);
    if (c2)
      return run2(c2, job);
    waiting.push(wait(job));
    drain();
  }
  function wait(job) {
    if (!options.queue_timeout)
      return job;
    job.timer = setTimeout2(() => {
      job.timer = null;
      waiting.remove((x2) => x2 === job) && reject(job, Errors.generic(
        "QUEUE_TIMEOUT",
        "Waited more than " + options.queue_timeout + " seconds for a connection"
      ));
    }, options.queue_timeout * 1e3);
    typeof job.timer.unref === "function" && job.timer.unref();
    return job;
  }
  function started(job) {
    job.timer && (clearTimeout2(job.timer), job.timer = null);
  }
  function run2(c2, job) {
    started(job);
    hold(c2);
    if (job.run)
      return job.run(c2);
    job.q.connection = c2;
    job.simple !== void 0 ? c2.simple(job.q, job.simple) : c2.send(job.q);
    job.q.onwrite && job.q.onwrite();
  }
  function drain() {
    while (waiting.length) {
      const job = waiting.peek(), c2 = pick(job);
      if (!c2 && !copying(job))
        break;
      waiting.shift();
      !c2 ? reject(job, Errors.generic("COPY_IN_PROGRESS", "You cannot execute queries during copy")) : job.lease ? grant(c2, job) : run2(c2, job);
    }
    waiting.length && listened(channels.pool) && event("wait", null, { waiting: waiting.length });
    grow();
  }
  function plain3(job) {
    return !!job.q && !job.lease && !job.exclusive && !job.run;
  }
  function copying(job) {
    if (!job.q || connections.size + opening < options.max || connections.size === 0)
      return false;
    for (let i = 0; i < list.length; i++) {
      const x2 = list[i].blocker;
      if (!(x2 && x2.streaming && x2.open))
        return false;
    }
    return true;
  }
  function pick(job) {
    const statement2 = job.statement, any = !statement2 || !statement2.name, pipelined = !job.lease && !job.exclusive;
    if (!typesLoaded && (eager ? job.lease || job.typed : job.typed))
      return eager || need(), null;
    let best = null, load = 0, free = false, soon = false, notables = false;
    for (let i = 0; i < list.length; i++) {
      const c2 = list[i];
      c2.loading && !c2.closed && (soon = true);
      c2.notables > 0 && (notables = true);
      const n = usable(c2) ? inflight(c2) : -1;
      if (n === 0 || n === 1 && typing(c2)) {
        if (any || c2.prepared.has(statement2.name))
          return c2;
        free || (best = c2, load = n, free = true);
      } else if (n > 0 && pipelined && n < options.max_pipeline && (!best || n < load)) {
        best = c2;
        load = n;
      }
    }
    if (free)
      return best;
    if (soon || connections.size + opening < options.max && !failingSince)
      return null;
    best && options.scheduler && job.q && (notables || needed(job)) && (best = scheduled(job) || best);
    return best && opening && inflight(best) >= Math.ceil(waiting.length / (opening + 1)) ? null : best;
  }
  function needed(job) {
    return !job.q.cost || job.q.cost.est === void 0 || job.q.cost.est >= notable;
  }
  function scheduled(job) {
    const t = now2(), e = job.q.cost ? job.q.cost.est : void 0;
    if (e === void 0 || e < slow)
      return soonest(t, Infinity, false);
    let heavy = 0;
    for (let i = 0; i < list.length; i++)
      list[i].heavies > 0 && inflight(list[i]) && heavy++;
    decay(t);
    const reserve = Math.max(1, Math.min(Math.ceil(work.fast / 2e3 * 1.5) + 1, connections.size - Math.ceil(work.slow / 2e3)));
    return heavy < connections.size - reserve ? soonest(t, Infinity, false) : soonest(t, 2 * e, true) || soonest(t, Infinity, false);
  }
  function soonest(t, most, heavy) {
    let best = null, value2 = Infinity, ties = 0;
    for (let i = 0; i < list.length; i++) {
      const c2 = list[i], v2 = usable(c2) && inflight(c2) < options.max_pipeline && (!heavy || c2.heavies > 0) ? backlog(c2, t) : Infinity;
      if (v2 <= most && v2 < value2)
        best = c2, value2 = v2, ties = 1;
      else if (v2 <= most && v2 === value2 && v2 !== Infinity && Math.random() * ++ties < 1)
        best = c2;
    }
    return best;
  }
  function ontimed(sample, t) {
    decay(t);
    sample < slow ? work.fast += sample : work.slow += sample;
  }
  function decay(t) {
    const d3 = Math.exp((work.at - t) / 2e3);
    work.fast *= d3;
    work.slow *= d3;
    work.at = t;
  }
  function grow() {
    if (ending2 && waiting.length === 0)
      return;
    if (failingSince !== null) {
      if (opening || !waiting.length || retryTimer || [...connections].some((x2) => x2.loading))
        return;
      const wait2 = nextAttempt - now2();
      return wait2 > 0 ? retryTimer = setTimeout2(() => (retryTimer = null, grow()), wait2) : connect2();
    }
    let loading = 0;
    for (const c2 of connections)
      c2.loading && loading++;
    const wanted = Math.max(
      Math.min(waiting.length - opening - loading, options.max - connections.size - opening),
      used && !ending2 ? Math.min(options.min, options.max) - connections.size - opening : 0
    );
    for (let i = 0; i < wanted; i++)
      connect2();
  }
  function connect2() {
    opening++;
    retryTimer && (clearTimeout2(retryTimer), retryTimer = null);
    (options.open || open)(options, signal, replacing.length ? replacing.shift() : 0).then(opened, failed);
  }
  function copy2(error2) {
    if (!error2 || typeof error2 !== "object")
      return error2;
    const x2 = Object.create(Object.getPrototypeOf(error2), Object.getOwnPropertyDescriptors(error2));
    Object.defineProperty(x2, "stack", { value: error2.stack, writable: true, configurable: true });
    ["query", "parameters", "args", "types"].forEach((k) => delete x2[k]);
    return x2;
  }
  function failingFast() {
    return !!failure && retries > 1 && opening === 0 && now2() < nextAttempt && stuck();
  }
  function stuck() {
    for (const c2 of connections) {
      if (!c2.lease)
        return false;
    }
    return true;
  }
  function opened(ready) {
    opening--;
    if (signal.aborted || ending2 && waiting.length === 0) {
      ready.socket.destroy();
      return finishing();
    }
    Object.entries(ready.parameters).forEach(([k, v2]) => onparameter(k, v2));
    const c2 = Connection(ready, options, events);
    c2.index = ready.index || 0;
    connections.add(c2);
    list.push(c2);
    lifetime(c2);
    listened(channels.pool) && event("open", c2);
    typesLoaded || !eager || (typesLoading ? c2.loading = true : loadTypes(c2));
    c2.loading || c2.typing || eager && typesLoading || recovered();
    drain();
  }
  function recovered() {
    retries = 0;
    failingSince = null;
    failure = null;
  }
  function need(c2) {
    c2 && paused.add(c2);
    if (typesLoaded)
      return resume();
    if (typesLoading)
      return;
    typesLoading = true;
    const idle2 = [...connections].find((x2) => !paused.has(x2) && usable(x2) && inflight(x2) === 0);
    idle2 ? fetched(types2.load(runner(idle2))) : (options.open || open)(options, signal, 0).then((ready) => {
      const c3 = Connection(ready, options, { ...events, onready: () => {
      }, onclose: () => {
      }, onparameter: () => {
      }, ontimed: () => {
      }, need: () => {
      } });
      fetched(types2.load(runner(c3)).finally(() => c3.close()));
    }, (error2) => fetched(Promise.reject(error2)));
  }
  function fetched(loading) {
    let failure2 = null;
    loading.then(() => typesLoaded = true, (error2) => answered(error2) ? typesLoaded = true : failure2 = error2).then(() => {
      typesLoading = false;
      events.typed = typesLoaded;
      if (typesLoaded) {
        typeRetries = 0;
        typesFailing = null;
        return resume();
      }
      typesFailing === null && (typesFailing = now2());
      typeRetries++;
      if (options.connect_timeout && now2() - typesFailing >= options.connect_timeout * 1e3) {
        typeRetries = 0;
        typesFailing = null;
        return [...paused].forEach((x2) => {
          paused.delete(x2);
          x2.destroy(failure2 || Errors.connection("CONNECTION_CLOSED", options, x2.host, x2.port));
        });
      }
      const wait2 = 1e3 * (typeof options.backoff === "function" ? options.backoff(typeRetries) : options.backoff);
      paused.size && (retryTypes = setTimeout2(() => (retryTypes = null, need()), wait2));
    });
  }
  function answered(error2) {
    return error2 instanceof PostgresError && !/^(08|57P)/.test(error2.code);
  }
  function resume() {
    const xs2 = [...paused];
    paused.clear();
    xs2.forEach((x2) => x2.closed || x2.go());
    drain();
  }
  function runner(c2) {
    return (text3) => new Promise((resolve, reject2) => {
      const q = new Query([text3], [], Object.assign(() => {
      }, { options }), { simple: true });
      q.executed = true;
      q.watch(resolve, reject2);
      bound(c2, q);
      c2.simple(q, text3);
    });
  }
  function bound(c2, q) {
    if (!options.query_timeout)
      return;
    const timer = setTimeout2(() => q.settled || c2.cancel(q).catch(noop5), options.query_timeout * 1e3);
    q.watch(() => clearTimeout2(timer), () => clearTimeout2(timer));
  }
  function retype() {
    if (!typesError)
      return null;
    if (now2() - typesFailed < 1e3)
      return copy2(typesError);
    typesError = null;
    connections.forEach((x2) => x2.loading = true);
    [...connections].some((x2) => !x2.closed && (loadTypes(x2), true));
    return null;
  }
  function loadTypes(c2) {
    hold(c2);
    typesLoading = true;
    c2.loading = types2.named;
    c2.typing = null;
    types2.load((text3) => new Promise((resolve, reject2) => {
      const q = new Query([text3], [], Object.assign(() => {
      }, { options }), { simple: true });
      q.executed = true;
      q.watch(resolve, reject2);
      types2.named || (c2.typing = q);
      bound(c2, q);
      c2.simple(q, text3);
    })).then(
      () => typesLoaded = true,
      (error2) => answered(error2) ? typesLoaded = true : error2 && error2.code === "TYPE_NOT_FOUND" && (typesError = error2, typesFailed = now2())
    ).then(() => {
      typesLoading = false;
      events.typed = typesLoaded;
      c2.typing = null;
      connections.forEach((x2) => x2.loading = !typesLoaded && !typesError);
      (typesLoaded || typesError) && recovered();
      typesError ? waiting.take().forEach((job) => reject(job, copy2(typesError))) : typesLoaded || [...connections].some((x2) => !x2.closed && !x2.typing && (loadTypes(x2), true));
      drain();
    });
  }
  function failed(error2) {
    opening--;
    if (signal.aborted)
      return finishing();
    attempted(error2);
    ending2 ? finishing() : grow();
  }
  function attempted(error2) {
    failingSince === null && (failingSince = now2());
    retries++;
    nextAttempt = now2() + 1e3 * (typeof options.backoff === "function" ? options.backoff(retries) : options.backoff);
    const transient = !!error2 && (error2.code === "CONNECTION_CLOSED" || error2.code === "53300"), expired = options.connect_timeout && now2() - failingSince >= options.connect_timeout * 1e3;
    failure = !transient || expired ? { error: error2 } : null;
    stuck() && opening === 0 && (failure || ending2) && waiting.take().forEach((job, i) => reject(job, i ? copy2(error2) : error2));
  }
  function reject(job, error2) {
    started(job);
    job.lease ? job.reject(error2) : job.q ? job.q.reject(queryError(error2, job.q, options.debug)) : job.reject(error2);
  }
  function lifetime(c2) {
    const life = typeof options.max_lifetime === "function" ? options.max_lifetime() : options.max_lifetime;
    life && (c2.lifeTimer = unref(setTimeout2(() => {
      c2.retiring = true;
      inflight(c2) === 0 && !c2.lease && c2.close();
    }, life * 1e3)));
    idle(c2);
  }
  function event(name, c2, extra) {
    channels.pool.publish({
      event: name,
      connection: c2 ? c2.id : null,
      host: c2 ? c2.host : null,
      port: c2 ? c2.port : null,
      database: options.database,
      stats: pool.stats(),
      ...extra
    });
  }
  function idle(c2) {
    listened(channels.pool) && event("idle", c2);
    if (inflight(c2) || c2.lease)
      return;
    options.unref_sockets && !c2.loading && waiting.length === 0 && c2.unref();
    if (!options.idle_timeout)
      return;
    c2.idleSince = now2();
    c2.idleTimer || (c2.idleTimer = unref(setTimeout2(() => idled(c2), options.idle_timeout * 1e3)));
  }
  function hold(c2) {
    options.unref_sockets && c2.ref();
  }
  function unref(timer) {
    options.unref_sockets && timer && typeof timer.unref === "function" && timer.unref();
    return timer;
  }
  function idled(c2) {
    c2.idleTimer = null;
    if (inflight(c2) || c2.lease || c2.closed)
      return;
    if (connections.size <= options.min)
      return;
    const left = options.idle_timeout * 1e3 - (now2() - c2.idleSince);
    left >= 1 ? c2.idleTimer = unref(setTimeout2(() => idled(c2), left)) : c2.close();
  }
  function onready(c2) {
    if (c2.releasing) {
      if (inflight(c2))
        return;
      c2.releasing = false;
      if (c2.status !== "I")
        return c2.close();
    }
    if (inflight(c2) === 0 && !c2.lease && (c2.retiring || ending2 && waiting.length === 0))
      return c2.close();
    idle(c2);
    while (waiting.length > connections.size + opening && usable(c2) && inflight(c2) < options.max_pipeline && plain3(waiting.peek()))
      run2(c2, waiting.shift());
    waiting.length && !c2.lease && inflight(c2) < options.max_pipeline && drain();
    ending2 && waiting.length === 0 && finishing();
  }
  function onclose(c2, error2) {
    connections.delete(c2) && list.splice(list.indexOf(c2), 1);
    (c2.loading || c2.typing) && !signal.aborted && attempted(copy2(error2));
    paused.delete(c2);
    ending2 || replacing.push((c2.index + 1) % (options.path ? 1 : options.host.length));
    replacing.length > options.max && replacing.shift();
    c2.retired && c2.retired.forEach((r) => r());
    c2.idleTimer && clearTimeout2(c2.idleTimer);
    c2.lifeTimer && clearTimeout2(c2.lifeTimer);
    c2.lease && c2.lease.onclose && c2.lease.onclose(
      error2.cause && error2.cause.severity === "FATAL" && !c2.uncertain ? error2.cause : error2.code === "CONNECTION_DESTROYED" ? Errors.connection("CONNECTION_CLOSED", options, c2.host, c2.port) : error2
    );
    options.onclose && options.onclose(c2.id, error2);
    listened(channels.pool) && event("close", c2, { error: error2 });
    connections.size === 0 && opening === 0 && statements.clear();
    drain();
    ending2 && finishing();
  }
  function onparameter(k, v2) {
    options.parameters[k] !== v2 && (options.parameters[k] = v2, options.onparameter && options.onparameter(k, v2));
  }
  async function lease(kind, handle) {
    used = true;
    await 1;
    if (handle && handle.cancelled)
      throw withdrawn(kind);
    if (ending2)
      throw Errors.connection("CONNECTION_ENDED", options, options.host[0], options.port[0]);
    if (failingFast())
      throw copy2(failure.error);
    const missing = retype();
    if (missing)
      throw missing;
    return new Promise((resolve, reject2) => {
      const job = wait({ lease: true, kind, resolve, reject: reject2, queued: listened(channels.pool) ? now2() : 0 });
      handle && (handle.job = job);
      waiting.push(job);
      drain();
    });
  }
  function grant(c2, job) {
    started(job);
    hold(c2);
    c2.idleTimer && (clearTimeout2(c2.idleTimer), c2.idleTimer = null);
    let chain = Promise.resolve(), released = false, lost;
    const closed = new Promise((_, reject2) => lost = reject2);
    closed.catch(() => {
    });
    const x2 = {
      kind: job.kind,
      error: null,
      connection: c2,
      closed,
      released: false,
      send(q) {
        if (c2.closed)
          return q.reject(queryError(c2.closed, q, options.debug));
        if (released)
          return q.reject(queryError(ended(x2), q, options.debug));
        chain = chain.then(() => new Promise((resolve) => {
          q.onwrite = resolve;
          q.watch(resolve, resolve);
          query2(q, x2);
        }));
      },
      release() {
        if (released)
          return;
        x2.released = released = true;
        c2.lease === x2 && (c2.lease = null);
        listened(channels.pool) && event("release", c2, { kind: job.kind });
        if (c2.closed)
          return;
        if (inflight(c2))
          return c2.releasing = true;
        c2.status === "I" ? onready(c2) : c2.close();
      },
      onclose(error2) {
        x2.error = error2;
        lost(error2);
      }
    };
    c2.lease = x2;
    listened(channels.pool) && event("lease", c2, { kind: job.kind, waited: job.queued ? now2() - job.queued : 0 });
    job.resolve(x2);
  }
  function ended(lease2) {
    return Errors.generic("UNSAFE_TRANSACTION", "The " + lease2.kind + " has ended");
  }
  function withdraw(handle) {
    handle.cancelled = true;
    const job = handle.job;
    job && waiting.remove((x2) => x2 === job) && reject(job, withdrawn(job.kind));
    return Promise.resolve();
  }
  function withdrawn(kind) {
    return Errors.generic("57014", "canceling the " + kind + " waiting for a connection due to user request");
  }
  function cancel3(q) {
    if (waiting.remove((x2) => x2.q === q && (started(x2), true))) {
      q.reject(queryError(Errors.generic("57014", "canceling statement due to user request"), q, options.debug));
      return Promise.resolve();
    }
    if (q.connection)
      return q.connection.cancel(q);
    q.cancelled = true;
    return Promise.resolve();
  }
  function end({ timeout = null } = {}) {
    if (ending2)
      return ending2;
    ending2 = new Promise((resolve) => {
      pool.ended = resolve;
      timeout !== null && (endTimer = setTimeout2(destroy, timeout * 1e3));
      retryTimer && (clearTimeout2(retryTimer), retryTimer = null);
      Promise.resolve().then(finishing);
    });
    return ending2;
  }
  function finishing() {
    if (!pool.ended)
      return;
    if (waiting.length === 0)
      connections.forEach((c2) => inflight(c2) === 0 && !c2.lease && c2.close());
    if (connections.size === 0 && opening === 0 && waiting.length) {
      const error2 = Errors.connection("CONNECTION_ENDED", options, options.host[0], options.port[0]);
      waiting.take().forEach((job) => reject(job, error2));
    }
    if (connections.size === 0 && (opening === 0 || signal.aborted) && waiting.length === 0) {
      endTimer && clearTimeout2(endTimer);
      retryTimer && clearTimeout2(retryTimer);
      retryTypes && clearTimeout2(retryTypes);
      const resolve = pool.ended;
      pool.ended = null;
      resolve();
    }
  }
  function destroy() {
    endTimer = null;
    signal.aborted = true;
    signal.sockets.forEach((x2) => x2.destroy());
    const error2 = Errors.connection("CONNECTION_DESTROYED", options, options.host[0], options.port[0]);
    waiting.take().forEach((job) => reject(job, error2));
    connections.forEach((c2) => c2.destroy());
    connections.size === 0 && finishing();
  }
  function close2() {
    used = false;
    return Promise.all([...connections].map(
      (c2) => c2.lease ? new Promise((r) => (c2.retiring = true, (c2.retired || (c2.retired = [])).push(r))) : c2.close()
    ));
  }
}
function Queue() {
  return new Waiting();
}
function alone(x2) {
  return x2.alone === void 0 ? x2.alone = opens(x2.text) : x2.alone;
}
function opens(text3) {
  if (begins.test(text3))
    return true;
  starts.lastIndex = 0;
  let match;
  while (match = starts.exec(text3)) {
    const from = match.index + 5;
    let i = from;
    while (true) {
      while (i < text3.length && /\s/.test(text3[i]))
        i++;
      if (text3[i] !== "/" || text3[i + 1] !== "*")
        break;
      const end = text3.indexOf("*/", i + 2);
      if (end === -1)
        return false;
      i = end + 2;
    }
    if (i > from && transaction.test(text3.slice(i, i + 12)))
      return true;
    starts.lastIndex = Math.max(starts.lastIndex, i);
  }
  return false;
}
function Statements(scheduler) {
  const prefix = Math.random().toString(36).slice(2, 10), map = /* @__PURE__ */ new Map(), templates = /* @__PURE__ */ new WeakMap();
  let counter = 1, clock2 = 0;
  const texts = /* @__PURE__ */ new Map();
  return { get, clear, known };
  function known(text3) {
    let x2 = texts.get(text3);
    if (x2)
      return x2;
    texts.set(text3, x2 = { text: text3, est: void 0, alone: void 0, params: void 0 });
    texts.size > limit2 && texts.delete(texts.keys().next().value);
    return x2;
  }
  function get(built, prepare) {
    if (!prepare)
      return unnamed(built.text);
    const tagged = !built.dynamic && (templates.get(built.strings) || set(built.strings)), oids = built.oids;
    if (tagged && tagged.last && tagged.last.live && same2(tagged.oids, oids))
      return tagged.last.used = clock2++, tagged.last;
    const types2 = oids.join(), cached = tagged && tagged.map.get(types2);
    if (cached && cached.live)
      return cached.used = clock2++, tagged.oids = oids, tagged.last = cached;
    const key2 = types2 + "\0" + built.text;
    let statement2 = map.get(key2);
    statement2 ? statement2.used = clock2++ : statement2 = add(key2, built.text);
    tagged && (tagged.map.set(types2, statement2), tagged.oids = oids, tagged.last = statement2);
    return statement2;
  }
  function same2(a2, b2) {
    if (a2.length !== b2.length)
      return false;
    for (let i = 0; i < a2.length; i++) {
      if (a2[i] !== b2[i])
        return false;
    }
    return true;
  }
  function unnamed(text3) {
    return {
      key: null,
      live: false,
      name: "",
      text: text3,
      ends: void 0,
      shape: void 0,
      version: 0,
      used: 0,
      cost: scheduler ? known(text3) : null,
      seen: known(text3)
    };
  }
  function add(key2, text3) {
    const statement2 = {
      key: key2,
      live: true,
      name: prefix + counter++,
      text: text3,
      ends: void 0,
      shape: void 0,
      version: 0,
      used: clock2++,
      cost: { est: void 0 },
      alone: void 0,
      seen: known(text3)
    };
    map.set(key2, statement2);
    map.size > limit2 && evict();
    return statement2;
  }
  function evict() {
    let oldest = null;
    for (const x2 of map.values())
      (!oldest || x2.used < oldest.used) && (oldest = x2);
    oldest.live = false;
    map.delete(oldest.key);
  }
  function set(strings) {
    const x2 = { map: /* @__PURE__ */ new Map(), oids: null, last: null };
    templates.set(strings, x2);
    return x2;
  }
  function clear() {
    map.forEach((x2) => x2.live = false);
    map.clear();
  }
}
function inflight(c2) {
  return c2.sent.length + c2.pending.length;
}
function typing(c2) {
  return !!c2.typing && !c2.typing.settled;
}
function exclusive(c2) {
  const x2 = c2.blocker;
  return x2 !== null && !!(x2.flushing || x2.streaming || x2.alone);
}
function usable(c2) {
  return !c2.closed && !c2.closing && !c2.cancelling && !c2.lease && !c2.releasing && !c2.retiring && !c2.loading && !exclusive(c2);
}
function backlog(c2, t) {
  const sent = c2.sent;
  if (sent.length === 0)
    return c2.pending.length === 0 ? (c2.weight = 0, c2.heavies = 0, 0) : c2.weight;
  const e = sent[0].cost || 0, elapsed = t - c2.headSince;
  return c2.weight - e + (elapsed < e ? e - elapsed : elapsed);
}
var begins, noop5, starts, transaction, Waiting, limit2;
var init_pool = __esm({
  "node_modules/postgres/src/pool.js"() {
    init_startup();
    init_connection();
    init_query();
    init_errors();
    init_diagnostics();
    begins = /\bbegin\b/i;
    noop5 = () => {
    };
    starts = /\bstart\b/gi;
    transaction = /^transaction\b/i;
    Waiting = class {
      constructor() {
        this.xs = [];
        this.head = 0;
      }
      get length() {
        return this.xs.length - this.head;
      }
      push(x2) {
        return this.xs.push(x2);
      }
      peek() {
        return this.xs[this.head];
      }
      shift() {
        const xs2 = this.xs, x2 = xs2[this.head];
        xs2[this.head++] = void 0;
        this.head === xs2.length ? (this.xs = [], this.head = 0) : this.head > 1024 && this.head * 2 > xs2.length && (this.xs = xs2.slice(this.head), this.head = 0);
        return x2;
      }
      take() {
        const all = this.xs.slice(this.head);
        this.xs = [];
        this.head = 0;
        return all;
      }
      remove(fn) {
        for (let i = this.head; i < this.xs.length; i++) {
          if (fn(this.xs[i]))
            return this.xs.splice(i, 1), true;
        }
        return false;
      }
    };
    limit2 = 2e3;
  }
});

// node_modules/postgres/src/subscribe.js
function Subscribe(postgres2, options) {
  const subscribers = /* @__PURE__ */ new Map(), persistent = !!options.slot, slot = options.slot || "postgresjs_" + Math.random().toString(36).slice(2), state = {}, timers = options.timers;
  let connection2, current = null, ended = false, retries = 0;
  const sql = subscribe.sql = postgres2({
    ...options,
    query_timeout: 0,
    transform: { column: {}, value: {}, row: {} },
    max: 1,
    idle_timeout: null,
    max_lifetime: null,
    connection: {
      ...options.connection,
      replication: "database"
    },
    onclose: () => {
      current && current.stop();
      current = null;
      state.pid = state.secret = void 0;
      ended || restart();
    },
    no_subscribe: true,
    eager_types: true
  });
  const end = sql.end, close2 = sql.close;
  sql.end = async () => {
    ended = true;
    current && await current.finish();
    return end();
  };
  sql.close = async () => {
    current && await current.finish();
    return close2();
  };
  return subscribe;
  async function subscribe(event, fn, onsubscribe = noop6, onerror) {
    event = parseEvent(event);
    connection2 || (connection2 = init());
    const subscriber = { fn, onsubscribe, onerror };
    const fns = subscribers.has(event) ? subscribers.get(event).add(subscriber) : subscribers.set(event, /* @__PURE__ */ new Set([subscriber])).get(event);
    const unsubscribe = () => {
      fns.delete(subscriber);
      fns.size === 0 && subscribers.delete(event);
    };
    return connection2.then(() => {
      onsubscribe();
      return { unsubscribe, state, sql };
    }, (error2) => {
      unsubscribe();
      connection2 = null;
      throw error2;
    });
  }
  function restart() {
    const delay = Math.min(100 * 2 ** retries++, 1e4);
    connection2 = new Promise((r) => timers.setTimeout(r, retries === 1 ? 0 : delay)).then(() => ended || init()).then(
      (x2) => {
        retries = 0;
        ended || subscribers.forEach((event) => event.forEach(({ onsubscribe }) => onsubscribe()));
        return x2;
      },
      (error2) => {
        report(error2);
        ended || restart();
      }
    );
    connection2.catch(noop6);
  }
  async function init() {
    if (!options.publications)
      throw new Error("Missing publication names");
    await sql.unsafe(`CREATE_REPLICATION_SLOT ${slot}${persistent ? "" : " TEMPORARY"} LOGICAL pgoutput NOEXPORT_SNAPSHOT`).catch((error2) => {
      if (!persistent || error2.code !== "42710")
        throw error2;
    });
    const query2 = sql.unsafe(`START_REPLICATION SLOT ${slot} LOGICAL 0/0 (proto_version '1', publication_names '${options.publications}')`);
    query2.watch(null, noop6);
    const stream = await query2.writable();
    current = Stream3(stream);
    state.pid = query2.state && query2.state.pid;
    state.secret = query2.state && query2.state.secret;
    return current;
  }
  function Stream3(stream) {
    const relations = {};
    let acked = 0n, received = 0n, transaction2 = null, queue = null, failed = false, stopped = false, timer = timers.setTimeout(tick, statusInterval), soon = null;
    stream.on("data", data);
    stream.on("error", (error2) => failed || report(error2));
    stream.on("close", () => {
      const unexpected = !stopped;
      stop();
      unexpected && close2();
    });
    return { stop, finish: finish2 };
    function data(x2) {
      if (x2[0] === 119) {
        received = max(received, x2.readBigUInt64BE(9));
        parse2(x2.subarray(25), relations, sql.options.parsers, message, options.transform);
      } else if (x2[0] === 107) {
        received = max(received, x2.readBigUInt64BE(1));
        idle() && (acked = max(acked, received));
        x2[17] && status();
      }
    }
    function message(kind, x2, info) {
      if (kind === "begin")
        return transaction2 = { lsn: x2.lsn, end: null, time: x2.time, xid: x2.xid };
      if (kind === "commit") {
        const done2 = transaction2;
        done2.end = x2.end;
        transaction2 = null;
        return run2(() => commit(done2));
      }
      const at = transaction2 || {};
      info.lsn = at.lsn && lsnToString(at.lsn);
      info.time = at.time;
      info.xid = at.xid;
      run2(() => handle(x2, info));
    }
    function run2(fn) {
      if (failed || stopped)
        return;
      if (queue) {
        queue = queue.then(() => failed || stopped ? null : fn());
        return;
      }
      const result = fn();
      if (result && typeof result.then === "function") {
        queue = result;
        stream.pause();
        drain();
      }
    }
    function drain() {
      const at = queue;
      at.then(() => {
        if (queue !== at)
          return queue && drain();
        queue = null;
        stopped || failed || stream.resume();
      }, noop6);
    }
    function commit(done2) {
      acked = max(acked, done2.end);
      persistent && !soon && (soon = timers.setImmediate(() => (soon = null, status())));
    }
    function handle(row, info) {
      const path = info.relation.schema + "." + info.relation.table, key2 = row && info.relation.keys.length ? "=" + info.relation.keys.map((x2) => row[x2.name]) : "", pending = [];
      call2(pending, "*", row, info);
      call2(pending, "*:" + path, row, info);
      key2 && call2(pending, "*:" + path + key2, row, info);
      call2(pending, info.command, row, info);
      call2(pending, info.command + ":" + path, row, info);
      key2 && call2(pending, info.command + ":" + path + key2, row, info);
      return pending.length ? Promise.all(pending) : null;
    }
    function call2(pending, event, row, info) {
      subscribers.has(event) && subscribers.get(event).forEach((subscriber) => {
        let result;
        try {
          result = subscriber.fn(row, info, event);
        } catch (error2) {
          return fail(error2, subscriber);
        }
        result && typeof result.then === "function" && pending.push(result.catch((error2) => fail(error2, subscriber)));
      });
    }
    function fail(error2, subscriber) {
      report(error2, subscriber);
      if (!persistent || failed)
        return;
      failed = true;
      queue = null;
      stop();
      stream.destroy(new Error("A subscriber failed, so the transaction is delivered again"));
      close2();
    }
    function idle() {
      return !transaction2 && !queue;
    }
    function tick() {
      timer = null;
      if (stopped)
        return;
      status();
      timer = timers.setTimeout(tick, statusInterval);
    }
    function status() {
      if (stopped || stream.destroyed || !stream.writable)
        return;
      const x2 = Buffer.alloc(34);
      x2[0] = 114;
      x2.writeBigUInt64BE(acked, 1);
      x2.writeBigUInt64BE(acked, 9);
      x2.writeBigUInt64BE(acked, 17);
      x2.writeBigInt64BE(BigInt(Date.now()) * 1000n - epoch, 25);
      stream.write(x2);
    }
    async function finish2() {
      queue && await queue.catch(noop6);
      if (!failed) {
        idle() && (acked = max(acked, received));
        status();
      }
      stop();
      stream.destroyed || await new Promise((r) => (stream.once("close", r), stream.end()));
    }
    function stop() {
      if (stopped)
        return;
      stopped = true;
      timer && timers.clearTimeout(timer);
      soon && timers.clearImmediate(soon);
      timer = soon = null;
    }
  }
  function report(error2, subscriber) {
    const handlers = subscriber ? [subscriber.onerror] : [...subscribers.values()].flatMap((x2) => [...x2].map((x3) => x3.onerror));
    const listeners = handlers.filter(Boolean);
    listeners.length ? listeners.forEach((fn) => fn(error2)) : console.error("postgres.js: logical replication error", error2);
  }
}
function max(a2, b2) {
  return a2 > b2 ? a2 : b2;
}
function Time(x2) {
  return new Date(Date.UTC(2e3, 0, 1) + Number(x2 / 1000n));
}
function parse2(x2, relations, parsers, message, transform) {
  const type = x2[0];
  if (type === 82) {
    let i = 1;
    const r = relations[x2.readUInt32BE(i)] = {
      schema: x2.toString("utf8", i += 4, i = x2.indexOf(0, i)) || "pg_catalog",
      table: x2.toString("utf8", i + 1, i = x2.indexOf(0, i + 1)),
      columns: Array(x2.readUInt16BE(i += 2)),
      keys: []
    };
    i += 2;
    let columnIndex = 0, column2;
    while (i < x2.length) {
      column2 = r.columns[columnIndex++] = {
        key: x2[i++],
        name: transform.column.from ? transform.column.from(x2.toString("utf8", i, i = x2.indexOf(0, i))) : x2.toString("utf8", i, i = x2.indexOf(0, i)),
        type: x2.readUInt32BE(i += 1),
        parser: parsers[x2.readUInt32BE(i)],
        atttypmod: x2.readUInt32BE(i += 4)
      };
      column2.key && r.keys.push(column2);
      i += 4;
    }
  } else if (type === 66) {
    message("begin", { lsn: x2.readBigUInt64BE(1), time: Time(x2.readBigInt64BE(9)), xid: x2.readUInt32BE(17) });
  } else if (type === 67) {
    message("commit", { lsn: x2.readBigUInt64BE(2), end: x2.readBigUInt64BE(10) });
  } else if (type === 73) {
    const relation = relations[x2.readUInt32BE(1)];
    message("change", tuples(x2, relation.columns, 8, transform).row, { command: "insert", relation });
  } else if (type === 68) {
    let i = 1;
    const relation = relations[x2.readUInt32BE(i)];
    i += 4;
    const key2 = x2[i] === 75;
    message(
      "change",
      key2 || x2[i] === 79 ? tuples(x2, relation.columns, i += 3, transform).row : null,
      { command: "delete", relation, key: key2 }
    );
  } else if (type === 85) {
    let i = 1;
    const relation = relations[x2.readUInt32BE(i)];
    i += 4;
    const key2 = x2[i] === 75;
    const xs2 = key2 || x2[i] === 79 ? tuples(x2, relation.columns, i += 3, transform) : null;
    xs2 && (i = xs2.i);
    const { row } = tuples(x2, relation.columns, i + 3, transform);
    message("change", row, { command: "update", relation, key: key2, old: xs2 && xs2.row });
  } else if (type === 84) {
    const count = x2.readUInt32BE(1), flags = x2[5];
    for (let i = 0; i < count; i++) {
      message("change", null, {
        command: "truncate",
        relation: relations[x2.readUInt32BE(6 + i * 4)],
        cascade: (flags & 1) === 1,
        restartIdentity: (flags & 2) === 2
      });
    }
  }
}
function tuples(x2, columns2, xi, transform) {
  let type, column2, value2;
  const row = {};
  for (let i = 0; i < columns2.length; i++) {
    type = x2[xi++];
    column2 = columns2[i];
    value2 = type === 110 ? null : type === 117 ? void 0 : column2.parser(x2.toString("utf8", xi + 4, xi += 4 + x2.readUInt32BE(xi)));
    value2 = transform.value.from ? transform.value.from(value2, column2) : value2;
    column2.name === "__proto__" ? own2(row, column2.name, value2) : row[column2.name] = value2;
  }
  return { i: xi, row: transform.row.from ? transform.row.from(row) : row };
}
function parseEvent(x2) {
  const [, command, path, key2] = x2.match(/^(\*|insert|update|delete|truncate)?:?([^.]+?\.?[^=]+)?=?(.+)?/i);
  return (command ? command.toLowerCase() : "*") + (path ? ":" + (path.indexOf(".") === -1 ? "public." + path : path) : "") + (key2 ? "=" + key2 : "");
}
var noop6, statusInterval, epoch, lsnToString;
var init_subscribe = __esm({
  "node_modules/postgres/src/subscribe.js"() {
    init_connection();
    noop6 = () => {
    };
    statusInterval = 1e4;
    epoch = BigInt(Date.UTC(2e3, 0, 1)) * 1000n;
    lsnToString = (x2) => (x2 >> 32n).toString(16).toUpperCase() + "/" + (x2 & 0xFFFFFFFFn).toString(16).toUpperCase();
  }
});

// node_modules/postgres/src/large.js
import Stream2 from "stream";
function largeObject(sql, oid, mode = 131072 | 262144) {
  return new Promise(async (resolve, reject) => {
    await sql.begin(async (sql2) => {
      let finish2, fail;
      !oid && ([{ oid }] = await sql2`select lo_creat(-1) as oid`);
      const [{ fd }] = await sql2`select lo_open(${oid}, ${mode}) as fd`;
      const lo = {
        writable,
        readable,
        close: () => sql2`select lo_close(${fd})`.then(finish2, (error2) => (fail(error2), Promise.reject(error2))),
        tell: () => sql2`select lo_tell64(${fd})`,
        read: (x2) => sql2`select loread(${fd}, ${x2}) as data`,
        write: (x2) => sql2`select lowrite(${fd}, ${x2})`,
        truncate: (x2) => sql2`select lo_truncate64(${fd}, ${x2})`,
        seek: (x2, whence = 0) => sql2`select lo_lseek64(${fd}, ${x2}, ${whence})`,
        size: () => sql2`
          select
            lo_lseek64(${fd}, location, 0) as position,
            seek.size
          from (
            select
              lo_lseek64($1, 0, 2) as size,
              tell.location
            from (select lo_tell64($1) as location) tell
          ) seek
        `
      };
      resolve(lo);
      return new Promise((resolve2, reject2) => (finish2 = resolve2, fail = reject2));
      async function readable({
        highWaterMark = 2048 * 8,
        start: start2 = 0,
        end = Infinity
      } = {}) {
        let max2 = end - start2;
        start2 && await lo.seek(start2);
        return new Stream2.Readable({
          highWaterMark,
          read(size) {
            const l = Math.min(size, max2);
            max2 -= l;
            lo.read(l).then(([{ data }]) => {
              data.length && this.push(data);
              if (data.length < l || max2 === 0)
                this.push(null);
            }, (error2) => this.destroy(error2));
          }
        });
      }
      async function writable({
        highWaterMark = 2048 * 8,
        start: start2 = 0
      } = {}) {
        start2 && await lo.seek(start2);
        return new Stream2.Writable({
          highWaterMark,
          write(chunk, encoding, callback) {
            lo.write(chunk).then(() => callback(), callback);
          }
        });
      }
    }).catch(reject);
  });
}
var init_large = __esm({
  "node_modules/postgres/src/large.js"() {
  }
});

// node_modules/postgres/src/index.js
import os2 from "os";
import fs3 from "fs";
function Postgres(a2, b2) {
  const options = parseOptions(a2, b2), types2 = options.shared_types || Types(options), pool = Pool(options, types2), subscribe = options.no_subscribe || Subscribe(Postgres, { ...options, shared_types: types2 }), listener = Listen(options);
  if (types2.named && options.fetch_types === false)
    throw Errors.generic("TYPE_NOT_FOUND", "Custom types given by name need fetch_types to look them up");
  options.resolve = types2.resolve;
  options.parsers = view(types2.parsers, types2.parser);
  options.serializers = view(types2.serializers, types2.serializer);
  const sql = Sql(handler);
  Object.defineProperties(sql, {
    parameters: { get: () => options.parameters, enumerable: true },
    stats: { get: () => pool.stats(), enumerable: true }
  });
  Object.assign(sql, {
    largeObject: largeObject.bind(null, sql),
    subscribe,
    CLOSE,
    END: CLOSE,
    PostgresError,
    options,
    reserve,
    listen: listener.listen,
    begin,
    close: close2,
    end
  });
  Symbol.asyncDispose && (sql[Symbol.asyncDispose] = () => end());
  return sql;
  function handler(q) {
    pool.query(q);
  }
  function Sql(handler2) {
    handler2.debug = options.debug;
    handler2.options = options;
    handler2.cancel = handler2.cancel || pool.cancel;
    const typed = (value2, type) => new Parameter(value2, type);
    Object.entries(options.types).forEach(([name, type]) => typed[name] = (x2) => new Parameter(x2, type.to));
    Object.assign(sql2, {
      types: typed,
      typed,
      unsafe,
      identifier: (...parts2) => {
        if (!parts2.length)
          throw Errors.generic("NO_PARTS", "sql.identifier needs at least one part");
        return new Identifier(parts2.map(identifier).join("."));
      },
      batch,
      notify,
      array,
      json: json2,
      file
    });
    return sql2;
    function sql2(strings, ...args) {
      return Array.isArray(strings) && Array.isArray(strings.raw) ? new Query(strings, args, handler2) : typeof strings === "string" && !args.length ? new Identifier(escapeIdentifier(options.transform.column.to ? options.transform.column.to(strings) : strings)) : new Builder(strings, args);
    }
    function unsafe(string2, args = [], options2 = {}) {
      arguments.length === 2 && !Array.isArray(args) && (options2 = args, args = []);
      return new Query([string2], args, handler2, {
        prepare: false,
        ...options2,
        simple: "simple" in options2 ? options2.simple : args.length === 0
      });
    }
    function batch(queries) {
      if (!Array.isArray(queries))
        throw Errors.generic("BATCH_NOT_ARRAY", "sql.batch takes an array of queries");
      const seen = /* @__PURE__ */ new Set();
      queries.forEach((x2, i) => {
        if (!(x2 instanceof Query))
          throw Errors.generic("BATCH_NOT_QUERY", "Item " + i + " of the batch is not a query");
        if (x2.executed)
          throw Errors.generic("BATCH_EXECUTED", "Item " + i + " of the batch has already run");
        if (seen.has(x2))
          throw Errors.generic("BATCH_EXECUTED", "Item " + i + " of the batch is listed twice");
        seen.add(x2);
        if (x2.cursorFn || x2.cursorRows || x2.streaming || x2.forEachFn || x2.onlyDescribe || !x2.strings.length)
          throw Errors.generic("BATCH_UNSUPPORTED", "Item " + i + " of the batch is a cursor, stream, forEach, describe, file or batch");
      });
      const q = new Query([], [], handler2, {});
      q.parts = queries;
      queries.forEach((x2) => (x2.executed = true, x2.cancel = () => q.cancel()));
      return q;
    }
    async function notify(channel, payload) {
      return await sql2`select pg_notify(${channel}, ${"" + payload})`;
    }
    function file(path, args = [], options2 = {}) {
      arguments.length === 2 && !Array.isArray(args) && (options2 = args, args = []);
      const fileHandler = (query2) => fs3.readFile(path, "utf8", (err, string2) => {
        if (err)
          return query2.reject(err);
        query2.strings = [string2];
        handler2(query2);
      });
      Object.assign(fileHandler, handler2);
      return new Query([], args, fileHandler, {
        ...options2,
        simple: "simple" in options2 ? options2.simple : args.length === 0
      });
    }
  }
  function json2(x2) {
    return new Parameter(x2, 3802);
  }
  function array() {
    throw Errors.generic("ARRAY_REMOVED", "sql.array() is removed in v4, pass the array as it is");
  }
  function reserve() {
    const handle = {};
    return cancellable(pool.lease("reserve", handle).then((lease) => {
      const reserved = Sql(Object.assign((q) => lease.send(q), { cancel: pool.cancel }));
      reserved.release = () => lease.release();
      Symbol.dispose && (reserved[Symbol.dispose] = reserved.release);
      Symbol.asyncDispose && (reserved[Symbol.asyncDispose] = async () => reserved.release());
      return reserved;
    }, chained), handle);
  }
  function cancellable(promise, handle) {
    promise.cancel = () => pool.withdraw(handle);
    promise.signal = (signal) => {
      if (!signal)
        return promise;
      if (signal.aborted)
        return promise.cancel(), promise;
      const abort = () => promise.cancel(), remove = () => signal.removeEventListener("abort", abort);
      signal.addEventListener("abort", abort, { once: true });
      promise.then(remove, remove);
      return promise;
    };
    return promise;
  }
  function begin(mode, fn) {
    !fn && (fn = mode, mode = "");
    const handle = {};
    if (!active(channels.transaction))
      return cancellable(transaction2(mode, fn, null, handle), handle);
    const context4 = {
      mode,
      database: options.database,
      user: userName(options),
      connection: null,
      host: null,
      port: null,
      outcome: null
    };
    let promise;
    start(channels.transaction, context4, () => promise = transaction2(mode, fn, context4, handle));
    return cancellable(promise.then(
      (result) => (finish(channels.transaction, context4, null, result), result),
      (error2) => {
        finish(channels.transaction, context4, error2);
        throw error2;
      }
    ), handle);
  }
  async function transaction2(mode, fn, context4, handle) {
    const lease = await pool.lease("transaction", handle).catch(chained);
    let savepoints = 0, prepare = null;
    context4 && Object.assign(context4, {
      connection: lease.connection.id,
      host: lease.connection.host,
      port: lease.connection.port
    });
    try {
      await control(lease, "begin " + mode.replace(/[^a-z ]/ig, ""));
      return await new Promise((resolve, reject) => {
        scope(fn).then(resolve, reject);
        lease.closed.then(null, reject);
      });
    } finally {
      lease.release();
    }
    async function scope(fn2, name, inside, above = () => false, outer = () => false) {
      let uncaught, result, rolled = null, after2 = null, ending2 = false;
      if (above())
        throw rolledBack();
      const stopped = () => !!rolled || above(), over = () => ending2 || outer(), scoped = Sql(Object.assign((q) => {
        if (stopped())
          return q.reject(after2 || (after2 = rolledBack()));
        if (over())
          return q.reject(Errors.generic("UNSAFE_TRANSACTION", "The transaction has ended"));
        q.watch(null, (e) => uncaught || (uncaught = e));
        lease.send(q);
      }, { cancel: pool.cancel }));
      scoped.savepoint = savepoint;
      scoped.begin = nested;
      scoped.rollback = () => rolled || (rolled = control(lease, name ? "rollback to " + identifier(name) : "rollback").then(() => {
      }));
      scoped.prepare = (x2) => {
        if (inside)
          throw Errors.generic("NESTED_TRANSACTION_MODE", "A nested transaction can not be prepared, only the outermost one");
        prepare = x2.replace(/[^a-z0-9$\-_. ]/gi, "");
      };
      name && await control(lease, "savepoint " + identifier(name));
      try {
        result = await new Promise((resolve, reject) => {
          const x2 = fn2(scoped);
          Promise.resolve(Array.isArray(x2) ? Promise.all(x2) : x2).then(resolve, reject);
        });
        if (uncaught && !stopped())
          throw uncaught;
        if (lease.connection.closed)
          throw lease.error || lease.connection.closed;
      } catch (error2) {
        ending2 = true;
        context4 && !name && (context4.outcome = "rollback");
        stopped() ? rolled && await rolled.catch(() => {
        }) : lease.connection.closed || await control(lease, name ? "rollback to " + identifier(name) : "rollback");
        throw error2 instanceof PostgresError && error2.code === "25P02" && uncaught || error2;
      }
      if (stopped()) {
        rolled && await rolled;
        context4 && !name && (context4.outcome = "rollback");
        if (after2)
          throw after2;
        return result;
      }
      if (!name) {
        ending2 = true;
        const done2 = await control(lease, prepare ? "prepare transaction '" + prepare.replace(/'/g, "''") + "'" : "commit");
        context4 && (context4.outcome = prepare ? "prepare" : done2.command === "COMMIT" ? "commit" : "rollback");
        if (!prepare && done2.command !== "COMMIT")
          throw Errors.generic("TRANSACTION_ROLLED_BACK", "The server rolled back the transaction instead of committing it");
      }
      return result;
      function savepoint(name2, fn3) {
        if (Array.isArray(name2) && Array.isArray(name2.raw))
          return savepoint((sql2) => sql2.apply(sql2, arguments));
        arguments.length === 1 && (fn3 = name2, name2 = null);
        return scope(fn3, "s" + savepoints++ + (name2 ? "_" + name2 : ""), false, stopped, over);
      }
      async function nested(inner, fn3) {
        !fn3 && (fn3 = inner, inner = "");
        if (normal(inner) && normal(inner) !== normal(mode))
          throw Errors.generic("NESTED_TRANSACTION_MODE", "A nested transaction runs in a savepoint, which can not change the transaction mode");
        return scope(fn3, "s" + savepoints++, true, stopped, over);
      }
    }
  }
  function rolledBack() {
    return Errors.generic("TRANSACTION_ROLLED_BACK", "The query was not sent, the transaction was rolled back with sql.rollback()");
  }
  function normal(x2) {
    return (x2 || "").toLowerCase().replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
  }
  function identifier(x2) {
    return '"' + x2.replace(/"/g, '""') + '"';
  }
  function control(lease, text3) {
    const q = new Query([text3], [], Object.assign((q2) => lease.send(q2), { options, cancel: pool.cancel }), { simple: true });
    return q.execute();
  }
  async function end(options2) {
    await Promise.all([
      listener.end(),
      subscribe.sql ? subscribe.sql.end({ timeout: 0 }) : null
    ]);
    return pool.end(options2);
  }
  function close2() {
    return pool.close();
  }
}
function Listen(options) {
  const channels2 = /* @__PURE__ */ new Map();
  let sql = null, closing = null, alive = null, open2 = false;
  return {
    listen,
    end: () => {
      release();
      channels2.forEach((channel) => channel.timer && options.timers.clearTimeout(channel.timer));
      return closing || (sql ? closing = sql.end({ timeout: 0 }) : Promise.resolve());
    }
  };
  function connection2() {
    return sql || (sql = Postgres({
      ...options,
      query_timeout: 0,
      max: 1,
      idle_timeout: null,
      max_lifetime: null,
      unref_sockets: true,
      fetch_types: false,
      types: {},
      no_subscribe: true,
      onclose(id, error2) {
        open2 = false;
        if (closing)
          return;
        channels2.forEach((channel) => failed(channel, error2));
        channels2.forEach((channel, name) => relisten(channel, name));
      },
      onnotify(channel, payload) {
        channels2.has(channel) && [...channels2.get(channel).listeners].forEach((l) => l.fn(payload));
      }
    }));
  }
  function failed(channel, error2) {
    channel.listeners.forEach((l) => l.onerror && l.onerror(error2));
  }
  function relisten(channel, name, retries = 0) {
    const listeners = [...channel.listeners];
    channel.timer = null;
    channel.result = start2(name);
    channel.result.then((result) => {
      open2 = true;
      if (!channels2.has(name))
        return sql`unlisten ${sql.identifier(name)}`.catch(() => {
        });
      Object.assign(channel.state, result.state);
      listeners.forEach((l) => channel.listeners.has(l) && l.onlisten && l.onlisten());
    }, (error2) => {
      if (closing || channels2.get(name) !== channel)
        return;
      failed(channel, error2);
      retries++;
      const seconds = typeof options.backoff === "function" ? options.backoff(retries) : options.backoff;
      channel.timer = options.timers.setTimeout(() => !closing && channels2.get(name) === channel && relisten(channel, name, retries), seconds * 1e3);
    });
  }
  function hold() {
    alive || (alive = setInterval(() => {
    }, 1 << 30));
  }
  function release() {
    alive && (clearInterval(alive), alive = null);
  }
  function start2(name) {
    const x2 = connection2();
    return x2`listen ${x2.identifier(name)}`;
  }
  async function listen(name, fn, onlisten, onerror) {
    const listener = { fn, onlisten, onerror };
    if (!channels2.has(name))
      channels2.set(name, { listeners: /* @__PURE__ */ new Set(), result: start2(name), state: {} });
    const channel = channels2.get(name);
    channel.listeners.add(listener);
    hold();
    let result;
    try {
      result = await channel.result;
    } catch (error2) {
      channel.listeners.delete(listener);
      channel.listeners.size || channels2.delete(name);
      channels2.size || release();
      throw error2;
    }
    open2 = true;
    Object.assign(channel.state, result.state);
    listener.onlisten && listener.onlisten();
    return { state: channel.state, unlisten };
    async function unlisten() {
      if (!channel.listeners.delete(listener) || channel.listeners.size)
        return;
      if (channels2.get(name) === channel) {
        channels2.delete(name);
        channel.timer && options.timers.clearTimeout(channel.timer);
      }
      channels2.size || release();
      const x2 = sql;
      if (closing || !x2 || !open2)
        return;
      await x2`unlisten ${x2.identifier(name)}`.catch(() => {
      });
    }
  }
}
function parseOptions(a2, b2) {
  if (a2 && a2.shared)
    return a2;
  const env = process.env, o = (!a2 || typeof a2 === "string" ? b2 : a2) || {}, url = parseUrl(a2), query2 = [...url.url.searchParams].reduce((a3, [b3, c2]) => (a3[b3] = c2, a3), {}), targets = hosts(o, query2, url, env), port = o.port || query2.port || env.PGPORT || 5432, user = o.user || o.username || query2.user || url.url.username || env.PGUSERNAME || env.PGUSER || osUsername();
  o.no_prepare && (o.prepare = false);
  query2.sslmode && (query2.ssl = query2.sslmode, delete query2.sslmode);
  "timeout" in o && (console.log("The timeout option is deprecated, use idle_timeout instead"), o.idle_timeout = o.timeout);
  const files = certificates(query2);
  const ints = [
    "idle_timeout",
    "connect_timeout",
    "max_lifetime",
    "max_pipeline",
    "backoff",
    "keep_alive",
    "max",
    "min",
    "queue_timeout",
    "query_timeout",
    "cancel_timeout"
  ];
  const defaults = {
    max: globalThis.Cloudflare ? 3 : 10,
    min: 0,
    ssl: false,
    sslnegotiation: null,
    channel_binding: "prefer",
    require_auth: null,
    idle_timeout: null,
    connect_timeout: 30,
    queue_timeout: 0,
    query_timeout: 0,
    cancel_timeout: 5,
    max_lifetime,
    max_pipeline: 100,
    scheduler: true,
    backoff,
    keep_alive: 60,
    prepare: true,
    debug: false,
    fetch_types: true,
    infer: false,
    publications: "alltables",
    slot: null,
    target_session_attrs: null
  };
  const options = {
    host: targets.map((x2) => x2[0]),
    port: ports(port, targets, o.port || query2.port),
    path: o.path || targets[0][0].indexOf("/") > -1 && targets[0][0] + "/.s.PGSQL." + (targets[0][1] || String(port).split(",")[0]),
    database: o.database || o.db || query2.dbname || (url.url.pathname || "").slice(1) || env.PGDATABASE || (typeof user === "function" ? null : user),
    user,
    pass: o.pass || o.password || query2.password || url.url.password || env.PGPASSWORD || "",
    ...Object.entries(defaults).reduce(
      (acc, [k, d3]) => {
        const fromEnv = k === "ssl" && env.PGSSLMODE || env["PG" + k.toUpperCase()];
        const raw = k in query2 ? query2[k] : fromEnv;
        const value2 = k in o && o[k] !== void 0 ? o[k] : k in query2 || fromEnv ? raw === "disable" || raw === "false" ? false : raw : d3;
        acc[k] = typeof value2 === "string" && ints.includes(k) ? +value2 : value2;
        return acc;
      },
      {}
    ),
    connection: {
      application_name: env.PGAPPNAME || "postgres.js",
      ...o.connection,
      ...Object.entries(query2).reduce((acc, [k, v2]) => (k in defaults || ["host", "port", "user", "password", "dbname"].includes(k) || (acc[k] = v2), acc), {})
    },
    types: o.types || {},
    target_session_attrs: tsa(o, url.url, env),
    channel_binding: binding(o, url.url, env),
    require_auth: requireAuth(o, url.url, env),
    onnotice: o.onnotice,
    onnotify: o.onnotify,
    onclose: o.onclose,
    onparameter: o.onparameter,
    socket: o.socket,
    onread: o.onread !== false,
    open: o.open,
    no_subscribe: o.no_subscribe,
    unref_sockets: !!o.unref_sockets,
    passfile: passfile(env),
    shared_types: o.shared_types,
    eager_types: !!o.eager_types,
    transform: parseTransform(o.transform || { undefined: void 0 }),
    parameters: {},
    shared: { retries: 0 },
    timers: o.timers || {
      setTimeout,
      clearTimeout,
      setImmediate,
      clearImmediate,
      now: () => performance.now()
    }
  };
  options.ssl = withCertificates(options.ssl, files);
  options.infer = options.infer === true || options.infer === "true";
  options.max === 1 && (options.scheduler = false);
  options.max_pipeline >= 1 || (options.max_pipeline = 1);
  return options;
}
function certificates(query2) {
  const { sslrootcert, sslcert, sslkey } = query2, files = {};
  delete query2.sslrootcert;
  delete query2.sslcert;
  delete query2.sslkey;
  sslrootcert === "system" && (query2.ssl = "verify-full");
  sslrootcert && sslrootcert !== "system" && (files.ca = fs3.readFileSync(sslrootcert));
  sslcert && (files.cert = fs3.readFileSync(sslcert));
  sslkey && (files.key = fs3.readFileSync(sslkey));
  Object.keys(files).length && !query2.ssl && (query2.ssl = process.env.PGSSLMODE || process.env.PGSSL || "require");
  return files;
}
function withCertificates(ssl, files) {
  if (!ssl || ssl === "disable" || !Object.keys(files).length)
    return ssl;
  return typeof ssl === "object" ? { ...files, ...ssl } : ssl === true || ssl === "true" || ssl === "verify-full" ? files : files.ca ? { ...files, checkServerIdentity: () => void 0 } : { ...files, rejectUnauthorized: false };
}
function tsa(o, url, env) {
  const x2 = o.target_session_attrs || url.searchParams.get("target_session_attrs") || env.PGTARGETSESSIONATTRS;
  if (!x2 || ["read-write", "read-only", "primary", "standby", "prefer-standby"].includes(x2))
    return x2;
  throw new Error("target_session_attrs " + x2 + " is not supported");
}
function binding(o, url, env) {
  const x2 = o.channel_binding || url.searchParams.get("channel_binding") || env.PGCHANNELBINDING || "prefer";
  if (["disable", "prefer", "require"].includes(x2))
    return x2;
  throw new Error("channel_binding " + x2 + " is not supported");
}
function requireAuth(o, url, env) {
  const x2 = o.require_auth || url.searchParams.get("require_auth") || env.PGREQUIREAUTH || null;
  if (!x2)
    return null;
  const methods2 = x2.split(",").map((x3) => x3.trim()), negated = methods2[0][0] === "!";
  if (methods2.every((m) => m[0] === "!" === negated && authMethods.includes(negated ? m.slice(1) : m)))
    return x2;
  throw new Error("require_auth " + x2 + " is not supported");
}
function backoff(retries) {
  return (0.5 + Math.random() / 2) * Math.min(3 ** retries / 100, 20);
}
function max_lifetime() {
  return 60 * (30 + Math.random() * 30);
}
function parseTransform(x2) {
  const value2 = typeof x2.value === "function" ? x2.value : x2.value && x2.value.from;
  return {
    undefined: x2.undefined,
    json: x2.json === true || (x2.json === false ? false : void 0),
    column: {
      from: typeof x2.column === "function" ? x2.column : x2.column && x2.column.from,
      to: x2.column && x2.column.to
    },
    value: {
      from: x2.json === false && value2 && value2.keys ? void 0 : value2,
      to: x2.value && x2.value.to
    },
    row: {
      from: typeof x2.row === "function" ? x2.row : x2.row && x2.row.from,
      to: x2.row && x2.row.to
    }
  };
}
function parseUrl(url) {
  if (!url || typeof url !== "string")
    return { url: { searchParams: /* @__PURE__ */ new Map() }, targets: [] };
  const rest = url.slice(url.indexOf("://") + 3), end = rest.search(/[/?]/), authority = end === -1 ? rest : rest.slice(0, end), at = authority.lastIndexOf("@"), userinfo = at === -1 ? "" : authority.slice(0, at), colon = userinfo.indexOf(":"), tail = new URL("postgres://x" + (end === -1 ? "" : rest.slice(end)));
  return {
    url: {
      username: decode(colon === -1 ? userinfo : userinfo.slice(0, colon)),
      password: colon === -1 ? "" : decode(userinfo.slice(colon + 1)),
      pathname: decode(tail.pathname),
      searchParams: tail.searchParams
    },
    targets: authority.slice(at + 1) ? split2(authority.slice(at + 1), decode) : []
  };
}
function decode(x2) {
  try {
    return decodeURIComponent(x2);
  } catch (_) {
    return x2;
  }
}
function ports(port, targets, given) {
  if (Array.isArray(port))
    return port;
  const list = String(port).split(",").map((x2) => +x2);
  if (list.length > 1 && list.length !== targets.length)
    throw new Error("could not match " + list.length + " port numbers to " + targets.length + " hosts");
  return targets.map((x2, i) => {
    const p2 = list.length > 1 ? list[i] : list[0];
    return given ? p2 : x2[1] || p2;
  });
}
function hosts(o, query2, url, env) {
  const given = o.hostname || o.host || query2.host;
  if (given)
    return Array.isArray(given) ? given.map((x2) => [x2, null]) : split2(given);
  if (url.targets.some(([x2]) => x2))
    return url.targets;
  return split2(env.PGHOST || "localhost").map(([x2, p2], i) => [x2, p2 || url.targets[i] && url.targets[i][1] || null]);
}
function split2(x2, decoded = (x3) => x3) {
  return x2.split(",").filter(Boolean).map((x3) => {
    const m = x3.match(/^\[([^\]]*)\](?::(\d*))?$/) || x3.match(/^([^:]*)(?::(\d*))?$/) || [x3, x3];
    return [decoded(m[1]), m[2] ? +m[2] : null];
  });
}
function passfile(env) {
  try {
    return env.PGPASSFILE || (process.platform === "win32" ? (env.APPDATA || "") + "\\postgresql\\pgpass.conf" : os2.homedir() + "/.pgpass");
  } catch (_) {
    return null;
  }
}
function osUsername() {
  try {
    return os2.userInfo().username;
  } catch (_) {
    return process.env.USERNAME || process.env.USER || process.env.LOGNAME;
  }
}
function view(known, get) {
  return new Proxy(known, {
    get: (x2, oid) => typeof oid === "symbol" ? x2[oid] : get(+oid)
  });
}
var src_default, authMethods;
var init_src = __esm({
  "node_modules/postgres/src/index.js"() {
    init_types();
    init_build();
    init_query();
    init_pool();
    init_errors();
    init_subscribe();
    init_large();
    init_diagnostics();
    Object.assign(Postgres, {
      PostgresError,
      toPascal,
      pascal,
      toCamel,
      camel,
      toKebab,
      kebab,
      fromPascal,
      fromCamel,
      fromKebab,
      BigInt: {
        to: 20,
        from: [20],
        parse: (x2) => BigInt(x2),
        serialize: (x2) => x2.toString()
      }
    });
    src_default = Postgres;
    authMethods = ["password", "md5", "gss", "sspi", "scram-sha-256", "none"];
  }
});

// src/db/pgSql.ts
function pendingQuery(client, first, rest) {
  if (typeof first === "string") {
    const values2 = Array.isArray(rest[0]) ? rest[0] : rest;
    return new PgQuery(client, first, values2);
  }
  let text3 = "";
  for (let i = 0; i < first.length; i++) {
    text3 += first[i];
    if (i < rest.length) text3 += `$${i + 1}`;
  }
  return new PgQuery(client, text3, rest);
}
function buildPgSql(client) {
  const sql = ((first, ...rest) => pendingQuery(client, first, rest));
  sql.transaction = async (queries) => {
    return await client.begin(async (tx) => {
      const out = [];
      for (const q of queries) {
        if (q instanceof PgQuery) {
          const rows = await tx.unsafe(q.text, q.values);
          out.push(rows);
        } else {
          throw new Error("sql.transaction() only accepts queries created by the same driver");
        }
      }
      return out;
    });
  };
  return sql;
}
function createPgClient(url) {
  return src_default(url, {
    // Workers 里连接不能跨请求共享；每个 isolate 保留 1 条连接，空闲 20s 关闭。
    // 高并发/低延迟场景建议在 Cloudflare 控制台配 Hyperdrive，把连接池交给边缘。
    max: 1,
    idle_timeout: 20,
    connect_timeout: 15,
    // Supabase 事务池化（6543）、Prisma pooled 等 PgBouncer 形态不支持
    // 命名预处理语句，必须关掉。
    prepare: false,
    onnotice: () => {
    }
  });
}
var PgQuery;
var init_pgSql = __esm({
  "src/db/pgSql.ts"() {
    "use strict";
    init_src();
    PgQuery = class {
      constructor(client, text3, values2) {
        this.client = client;
        this.text = text3;
        this.values = values2;
      }
      client;
      text;
      values;
      run() {
        return this.client.unsafe(this.text, this.values).then((rows) => rows);
      }
      then(onfulfilled, onrejected) {
        return this.run().then(onfulfilled, onrejected);
      }
      catch(onrejected) {
        return this.run().catch(onrejected);
      }
      finally(onfinally) {
        return this.run().finally(onfinally);
      }
      get [Symbol.toStringTag]() {
        return "Promise";
      }
    };
  }
});

// src/db/index.ts
import { AsyncLocalStorage } from "node:async_hooks";
function setDefaultProvider(provider) {
  defaultProvider = provider;
}
function providerFromEnv() {
  const g = globalThis;
  const v2 = (g.process?.env?.DB_PROVIDER ?? "").trim().toLowerCase();
  if (v2 === "neon") return "neon";
  if (v2 === "postgres") return "postgres";
  return null;
}
function providerOfUrl(url) {
  return defaultProvider ?? providerFromEnv() ?? (/neon\.tech|neon\.build/i.test(url) ? "neon" : "postgres");
}
function resolveProvider(env) {
  const explicit = (env.DB_PROVIDER ?? "").trim().toLowerCase();
  if (explicit === "neon") return "neon";
  if (explicit === "postgres") return "postgres";
  if (env.HYPERDRIVE?.connectionString) return "postgres";
  const url = primaryDatabaseUrl(env) ?? "";
  return /neon\.tech|neon\.build/i.test(url) ? "neon" : "postgres";
}
function primaryRuntimeUrl(env) {
  if (resolveProvider(env) === "postgres") {
    const hyper = env.HYPERDRIVE?.connectionString?.trim();
    if (hyper) return hyper;
  }
  return primaryDatabaseUrl(env);
}
function sqlForUrl(url, provider) {
  if (!url) throw new Error("\u6570\u636E\u5E93\u8FDE\u63A5\u4E32\u4E3A\u7A7A");
  const p2 = provider ?? providerOfUrl(url);
  const key2 = `${p2}\0${url}`;
  if (p2 === "neon") {
    const cached2 = clients.get(key2);
    if (cached2) return cached2;
    installRetryingFetch();
    const raw = ys(url);
    const sql2 = ((first, ...rest) => {
      if (typeof first === "string") return raw.query(first, rest[0]);
      return raw(first, ...rest);
    });
    sql2.transaction = (queries) => raw.transaction(queries);
    clients.set(key2, sql2);
    return sql2;
  }
  const scope = pgScope.getStore();
  if (scope) {
    const hit = scope.conns.get(key2);
    if (hit) return hit.sql;
    const client = createPgClient(url);
    const sql2 = buildPgSql(client);
    scope.conns.set(key2, { client, sql: sql2 });
    return sql2;
  }
  const cached = clients.get(key2);
  if (cached) return cached;
  const sql = buildPgSql(createPgClient(url));
  clients.set(key2, sql);
  return sql;
}
function databaseUrls(env) {
  const raw = env;
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const name of DB_SECRET_NAMES) {
    const v2 = raw[name]?.trim();
    if (!v2 || seen.has(v2)) continue;
    seen.add(v2);
    out.push(v2);
  }
  return out;
}
function primaryDatabaseUrl(env) {
  return databaseUrls(env)[0];
}
function backupDatabaseUrls(env) {
  const names = /* @__PURE__ */ new Map();
  for (const name of DB_SECRET_NAMES.slice(1)) {
    const v2 = env[name]?.trim();
    if (v2) names.set(v2, name);
  }
  return databaseUrls(env).slice(1).map((u) => ({ url: u, name: names.get(u) ?? "DATABASE_URL_?" }));
}
function failoverEnabled(env) {
  return /^(1|true|yes)$/i.test(env.DB_FAILOVER?.trim() ?? "");
}
function getSql(env) {
  const provider = resolveProvider(env);
  const url = primaryRuntimeUrl(env);
  if (!url) throw new Error("DATABASE_URL is not configured");
  setDefaultProvider(provider);
  return sqlForUrl(url, provider);
}
function isRetryableStatus(status) {
  return status === 408 || status === 429 || status >= 500 && status <= 599;
}
function installRetryingFetch() {
  if (fetchInstalled) return;
  fetchInstalled = true;
  const realFetch = de.fetchFunction ?? globalThis.fetch.bind(globalThis);
  const ATTEMPTS = 4;
  de.fetchFunction = async (input, init) => {
    let lastRes;
    let lastErr;
    for (let i = 0; i < ATTEMPTS; i++) {
      try {
        lastRes = await realFetch(input, init);
      } catch (err) {
        lastErr = err;
        if (i === ATTEMPTS - 1) throw err;
        await sleep(300 * 2 ** i + Math.floor(Math.random() * 200));
        continue;
      }
      if (!isRetryableStatus(lastRes.status)) return lastRes;
      if (i === ATTEMPTS - 1) return lastRes;
      try {
        await lastRes.text();
      } catch {
      }
      await sleep(300 * 2 ** i + Math.floor(Math.random() * 200));
    }
    if (lastErr) throw lastErr;
    return lastRes;
  };
}
function isRateLimitError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b429\b|rate.?limit|too many/i.test(msg);
}
function isUpstream5xxError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  const m = /HTTP status (\d{3})/.exec(msg);
  if (m) {
    const status = Number(m[1]);
    return status >= 500 && status <= 599;
  }
  return false;
}
function isNetworkError(err) {
  if (!(err instanceof Error)) return false;
  return err.name === "TypeError" || /network|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up|connection/i.test(err.message);
}
function isTransientError(err) {
  if (isRateLimitError(err)) return true;
  if (isUpstream5xxError(err)) return true;
  if (isNetworkError(err)) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.trim().length === 0;
}
async function withRetry(fn, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientError(err) || i === attempts - 1) throw err;
      await sleep(400 * 2 ** i + Math.floor(Math.random() * 250));
    }
  }
  throw lastErr;
}
function toJson(v2, fallback) {
  if (v2 === null || v2 === void 0) return fallback;
  if (typeof v2 === "string") {
    try {
      return JSON.parse(v2);
    } catch {
      return fallback;
    }
  }
  if (typeof v2 === "object") return v2;
  return fallback;
}
var defaultProvider, DB_SECRET_NAMES, clients, pgScope, sleep, fetchInstalled;
var init_db = __esm({
  "src/db/index.ts"() {
    "use strict";
    init_serverless();
    init_pgSql();
    defaultProvider = null;
    DB_SECRET_NAMES = [
      "DATABASE_URL",
      "DATABASE_URL_2",
      "DATABASE_URL_3",
      "DATABASE_URL_4",
      "DATABASE_URL_5"
    ];
    clients = /* @__PURE__ */ new Map();
    pgScope = new AsyncLocalStorage();
    sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    fetchInstalled = false;
  }
});

// src/db/kvStore.ts
async function ensureTable(sql) {
  if (!readyPromise) {
    readyPromise = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS key_values (
            key       TEXT PRIMARY KEY,
            value     TEXT NOT NULL,
            metadata  TEXT,
            expire_at TIMESTAMPTZ
        )
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_key_values_expire ON key_values (expire_at)
      `;
    })().catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  await readyPromise;
}
function createDbKv(sql) {
  return {
    async get(key2, type = "text") {
      await ensureTable(sql);
      const rows = await sql`
        SELECT value FROM key_values
        WHERE key = ${key2} AND (expire_at IS NULL OR expire_at > now())
        LIMIT 1
      `;
      const value2 = rows[0]?.value;
      if (value2 === void 0 || value2 === null) return null;
      if (type === "json") {
        try {
          return JSON.parse(value2);
        } catch {
          return null;
        }
      }
      return value2;
    },
    async put(key2, value2, opts) {
      await ensureTable(sql);
      const ttl = opts?.expirationTtl;
      const expireAt = ttl && ttl > 0 ? new Date(Date.now() + ttl * 1e3).toISOString() : null;
      const metadata = opts?.metadata !== void 0 ? JSON.stringify(opts.metadata) : null;
      await sql`
        INSERT INTO key_values (key, value, metadata, expire_at)
        VALUES (${key2}, ${value2}, ${metadata}, ${expireAt})
        ON CONFLICT (key) DO UPDATE SET
          value = EXCLUDED.value,
          metadata = EXCLUDED.metadata,
          expire_at = EXCLUDED.expire_at
      `;
    },
    async delete(key2) {
      await ensureTable(sql);
      await sql`DELETE FROM key_values WHERE key = ${key2}`;
    },
    async list(opts = {}) {
      await ensureTable(sql);
      const limit3 = Math.min(1e3, Math.max(1, opts.limit ?? 1e3));
      const cursor = opts.cursor ?? "";
      const prefix = opts.prefix ?? "";
      const rows = await sql`
        SELECT key, metadata, expire_at FROM key_values
        WHERE key > ${cursor}
          AND (${prefix} = '' OR key LIKE ${prefix + "%"})
          AND (expire_at IS NULL OR expire_at > now())
        ORDER BY key ASC
        LIMIT ${limit3 + 1}
      `;
      const hasMore = rows.length > limit3;
      const page = hasMore ? rows.slice(0, limit3) : rows;
      return {
        keys: page.map((r) => ({
          name: r.key,
          metadata: r.metadata ? JSON.parse(r.metadata) : void 0,
          expiration: r.expire_at ? Math.floor(new Date(r.expire_at).getTime() / 1e3) : void 0
        })),
        list_complete: !hasMore,
        ...hasMore ? { cursor: page[page.length - 1].key } : {}
      };
    }
  };
}
var readyPromise;
var init_kvStore = __esm({
  "src/db/kvStore.ts"() {
    "use strict";
    readyPromise = null;
  }
});

// src/lib/kvRouter.ts
function kvFor(env, role) {
  const bindings = env;
  for (const name of ROLE_BINDINGS[role]) {
    const ns = bindings[name];
    if (ns) return withPrefixGuard(ns, role, name);
  }
  const sql = getSql(env);
  return withPrefixGuard(createDbKv(sql), role, "db-key-values");
}
function defaultKv(env) {
  return kvFor(env, "session");
}
function defaultKvBundle(env) {
  return {
    site: kvFor(env, "site"),
    session: kvFor(env, "session"),
    upload: kvFor(env, "upload"),
    cred: kvFor(env, "cred"),
    flag: kvFor(env, "flag")
  };
}
function withPrefixGuard(ns, role, bindingName) {
  let byRole = wrapped.get(ns);
  if (!byRole) {
    byRole = /* @__PURE__ */ new Map();
    wrapped.set(ns, byRole);
  }
  const hit = byRole.get(role);
  if (hit) return hit;
  const prefix = `${role}:`;
  const p2 = (key2) => `${prefix}${key2}`;
  const pIdem = (key2) => key2.startsWith(prefix) ? key2 : `${prefix}${key2}`;
  const proxy = new Proxy(ns, {
    get(target, prop, receiver) {
      switch (prop) {
        case "__kvRole":
          return role;
        case "__kvBinding":
          return bindingName;
        case "get":
          return (key2, ...rest) => target.get(pIdem(key2), ...rest);
        case "put":
          return (key2, ...rest) => target.put(pIdem(key2), ...rest);
        case "delete":
          return (key2) => {
            if (Array.isArray(key2)) {
              throw new TypeError(
                "kvFor(...).delete() \u4E0D\u63A5\u53D7\u6570\u7EC4\uFF1AKV \u7ED1\u5B9A\u6CA1\u6709\u6279\u91CF\u5220\u3002\u9010\u952E\u5220\uFF0C\u6216\u6539\u7528 wrangler CLI \u7684 bulk delete\u3002"
              );
            }
            return target.delete(pIdem(key2));
          };
        case "list": {
          return (opts) => {
            const next = { ...opts ?? {} };
            next.prefix = p2(next.prefix ?? "");
            return target.list(next);
          };
        }
        default:
          return Reflect.get(target, prop, receiver);
      }
    }
  });
  byRole.set(role, proxy);
  return proxy;
}
function listKvBindings(env) {
  const bindings = env;
  return Object.keys(bindings).filter((k) => /^KV(_\d+)?$/.test(k)).sort();
}
var ROLE_BINDINGS, wrapped;
var init_kvRouter = __esm({
  "src/lib/kvRouter.ts"() {
    "use strict";
    init_db();
    init_kvStore();
    ROLE_BINDINGS = {
      flag: ["KV_5", "KV"],
      site: ["KV_1", "KV"],
      session: ["KV_2", "KV"],
      upload: ["KV_3", "KV"],
      cred: ["KV_4", "KV"]
    };
    wrapped = /* @__PURE__ */ new WeakMap();
  }
});

// src/settings/mail-templates.ts
function body(opts) {
  return [
    `<html lang="${opts.lang}">`,
    `<body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2329;">`,
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;">',
    '<tr><td style="padding:32px 32px 8px 32px;">',
    '<img src="{{ .CommonContext.Logo.Normal }}" alt="{{ .CommonContext.SiteBasic.Name }}" style="height:36px;">',
    "</td></tr>",
    '<tr><td style="padding:8px 32px 0 32px;">',
    `<h1 style="margin:0 0 12px 0;font-size:20px;line-height:1.4;">${opts.heading}</h1>`,
    `<p style="margin:0 0 8px 0;font-size:14px;line-height:1.7;color:#4e5969;">${opts.description}</p>`,
    "</td></tr>",
    '<tr><td style="padding:16px 32px 24px 32px;">',
    `<a href="{{ .Url }}" style="display:inline-block;padding:10px 22px;border-radius:6px;background:#1976d2;color:#ffffff;font-size:14px;text-decoration:none;">${opts.button}</a>`,
    "</td></tr>",
    '<tr><td style="padding:0 32px 32px 32px;border-top:1px solid #e5e6eb;">',
    `<p style="margin:16px 0 0 0;font-size:12px;line-height:1.7;color:#86909c;">${opts.autoSend}<br>`,
    '<a href="{{ .CommonContext.SiteUrl }}" style="color:#86909c;">{{ .CommonContext.SiteBasic.Name }}</a>',
    "</p></td></tr>",
    "</table>",
    "</body></html>"
  ].join("");
}
function noticeBody(opts) {
  return [
    `<html lang="${opts.lang}">`,
    `<body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2329;">`,
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;">',
    '<tr><td style="padding:32px 32px 8px 32px;">',
    '<img src="{{ .CommonContext.Logo.Normal }}" alt="{{ .CommonContext.SiteBasic.Name }}" style="height:36px;">',
    "</td></tr>",
    '<tr><td style="padding:8px 32px 0 32px;">',
    `<h1 style="margin:0 0 12px 0;font-size:20px;line-height:1.4;">${opts.heading}</h1>`,
    opts.lines.map((l) => `<p style="margin:0 0 8px 0;font-size:14px;line-height:1.7;color:#4e5969;">${l}</p>`).join(""),
    "</td></tr>",
    '<tr><td style="padding:0 32px 32px 32px;border-top:1px solid #e5e6eb;">',
    `<p style="margin:16px 0 0 0;font-size:12px;line-height:1.7;color:#86909c;">${opts.autoSend}<br>`,
    '<a href="{{ .CommonContext.SiteUrl }}" style="color:#86909c;">{{ .CommonContext.SiteBasic.Name }}</a>',
    "</p></td></tr>",
    "</table>",
    "</body></html>"
  ].join("");
}
var WORDINGS, TITLE_PREFIX, NOTICE_WORDINGS, DEFAULT_MAIL_TEMPLATES;
var init_mail_templates = __esm({
  "src/settings/mail-templates.ts"() {
    "use strict";
    WORDINGS = [
      {
        language: "en-US",
        autoSend: "This email is sent automatically.",
        activeTitle: "Confirm your account",
        activeDes: "Please click the button below to confirm your email address and finish setting up your account. This link is valid for 24 hours.",
        activeButton: "Confirm",
        resetTitle: "Reset your password",
        resetDes: "Please click the button below to reset your password. This link is valid for 1 hour.",
        resetButton: "Reset"
      },
      {
        language: "zh-CN",
        autoSend: "\u6B64\u90AE\u4EF6\u7531\u7CFB\u7EDF\u81EA\u52A8\u53D1\u9001\u3002",
        activeTitle: "\u6FC0\u6D3B\u4F60\u7684\u8D26\u53F7",
        activeDes: "\u8BF7\u70B9\u51FB\u4E0B\u65B9\u6309\u94AE\u786E\u8BA4\u4F60\u7684\u7535\u5B50\u90AE\u7BB1\u5E76\u5B8C\u6210\u8D26\u53F7\u6CE8\u518C\uFF0C\u6B64\u94FE\u63A5\u6709\u6548\u671F\u4E3A 24 \u5C0F\u65F6\u3002",
        activeButton: "\u786E\u8BA4\u6FC0\u6D3B",
        resetTitle: "\u91CD\u8BBE\u5BC6\u7801",
        resetDes: "\u8BF7\u70B9\u51FB\u4E0B\u65B9\u6309\u94AE\u91CD\u8BBE\u4F60\u7684\u5BC6\u7801\uFF0C\u6B64\u94FE\u63A5\u6709\u6548\u671F\u4E3A 1 \u5C0F\u65F6\u3002",
        resetButton: "\u91CD\u8BBE\u5BC6\u7801"
      },
      {
        language: "zh-TW",
        autoSend: "\u6B64\u90F5\u4EF6\u7531\u7CFB\u7D71\u81EA\u52D5\u767C\u9001\u3002",
        activeTitle: "\u6FC0\u6D3B\u4F60\u7684\u5E33\u865F",
        activeDes: "\u8ACB\u9EDE\u64CA\u4E0B\u65B9\u6309\u9215\u78BA\u8A8D\u4F60\u7684\u96FB\u5B50\u90F5\u7BB1\u4E26\u5B8C\u6210\u5E33\u865F\u8A3B\u518A\uFF0C\u6B64\u9023\u7D50\u6709\u6548\u671F\u70BA 24 \u5C0F\u6642\u3002",
        activeButton: "\u78BA\u8A8D\u6FC0\u6D3B",
        resetTitle: "\u91CD\u8A2D\u5BC6\u78BC",
        resetDes: "\u8ACB\u9EDE\u64CA\u4E0B\u65B9\u6309\u9215\u91CD\u8A2D\u4F60\u7684\u5BC6\u78BC\uFF0C\u6B64\u9023\u7D50\u6709\u6548\u671F\u70BA 1 \u5C0F\u6642\u3002",
        resetButton: "\u91CD\u8A2D\u5BC6\u78BC"
      },
      {
        language: "de-DE",
        autoSend: "Diese E-Mail wird automatisch vom System gesendet.",
        activeTitle: "Best\xE4tigen Sie Ihr Konto",
        activeDes: "Bitte klicken Sie auf die Schaltfl\xE4che unten, um Ihre E-Mail-Adresse zu best\xE4tigen und Ihr Konto einzurichten. Dieser Link ist 24 Stunden lang g\xFCltig.",
        activeButton: "Best\xE4tigen",
        resetTitle: "Passwort zur\xFCcksetzen",
        resetDes: "Bitte klicken Sie auf die Schaltfl\xE4che unten, um Ihr Passwort zur\xFCckzusetzen. Dieser Link ist 1 Stunde lang g\xFCltig.",
        resetButton: "Passwort zur\xFCcksetzen"
      },
      {
        language: "es-ES",
        autoSend: "Este correo electr\xF3nico se env\xEDa autom\xE1ticamente.",
        activeTitle: "Confirma tu cuenta",
        activeDes: "Por favor, haz clic en el bot\xF3n de abajo para confirmar tu direcci\xF3n de correo electr\xF3nico y completar la configuraci\xF3n de tu cuenta. Este enlace es v\xE1lido por 24 horas.",
        activeButton: "Confirmar",
        resetTitle: "Restablecer tu contrase\xF1a",
        resetDes: "Por favor, haz clic en el bot\xF3n de abajo para restablecer tu contrase\xF1a. Este enlace es v\xE1lido por 1 hora.",
        resetButton: "Restablecer"
      },
      {
        language: "fr-FR",
        autoSend: "Cet e-mail est envoy\xE9 automatiquement.",
        activeTitle: "Confirmer votre compte",
        activeDes: "Veuillez cliquer sur le bouton ci-dessous pour confirmer votre adresse e-mail et terminer la configuration de votre compte. Ce lien est valable 24 heures.",
        activeButton: "Confirmer",
        resetTitle: "R\xE9initialiser votre mot de passe",
        resetDes: "Veuillez cliquer sur le bouton ci-dessous pour r\xE9initialiser votre mot de passe. Ce lien est valable 1 heure.",
        resetButton: "R\xE9initialiser"
      },
      {
        language: "it-IT",
        autoSend: "Questa email \xE8 inviata automaticamente.",
        activeTitle: "Conferma il tuo account",
        activeDes: "Per favore, clicca sul pulsante qui sotto per confermare il tuo indirizzo email e completare la configurazione del tuo account. Questo link \xE8 valido per 24 ore.",
        activeButton: "Conferma",
        resetTitle: "Reimposta la tua password",
        resetDes: "Per favore, clicca sul pulsante qui sotto per reimpostare la tua password. Questo link \xE8 valido per 1 ora.",
        resetButton: "Reimposta"
      },
      {
        language: "ja-JP",
        autoSend: "\u3053\u306E\u30E1\u30FC\u30EB\u306F\u30B7\u30B9\u30C6\u30E0\u306B\u3088\u3063\u3066\u81EA\u52D5\u7684\u306B\u9001\u4FE1\u3055\u308C\u307E\u3057\u305F\u3002",
        activeTitle: "\u30A2\u30AB\u30A6\u30F3\u30C8\u3092\u78BA\u8A8D\u3059\u308B",
        activeDes: "\u30A2\u30AB\u30A6\u30F3\u30C8\u306E\u8A2D\u5B9A\u3092\u5B8C\u4E86\u3059\u308B\u305F\u3081\u306B\u3001\u4EE5\u4E0B\u306E\u30DC\u30BF\u30F3\u3092\u30AF\u30EA\u30C3\u30AF\u3057\u3066\u30E1\u30FC\u30EB\u30A2\u30C9\u30EC\u30B9\u3092\u78BA\u8A8D\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u3053\u306E\u30EA\u30F3\u30AF\u306F24\u6642\u9593\u6709\u52B9\u3067\u3059\u3002",
        activeButton: "\u78BA\u8A8D\u3059\u308B",
        resetTitle: "\u30D1\u30B9\u30EF\u30FC\u30C9\u3092\u30EA\u30BB\u30C3\u30C8\u3059\u308B",
        resetDes: "\u4EE5\u4E0B\u306E\u30DC\u30BF\u30F3\u3092\u30AF\u30EA\u30C3\u30AF\u3057\u3066\u30D1\u30B9\u30EF\u30FC\u30C9\u3092\u30EA\u30BB\u30C3\u30C8\u3057\u3066\u304F\u3060\u3055\u3044\u3002\u3053\u306E\u30EA\u30F3\u30AF\u306F1\u6642\u9593\u6709\u52B9\u3067\u3059\u3002",
        resetButton: "\u30EA\u30BB\u30C3\u30C8\u3059\u308B"
      },
      {
        language: "ko-KR",
        autoSend: "\uC774 \uC774\uBA54\uC77C\uC740 \uC2DC\uC2A4\uD15C\uC5D0 \uC758\uD574 \uC790\uB3D9\uC73C\uB85C \uC804\uC1A1\uB429\uB2C8\uB2E4.",
        activeTitle: "\uACC4\uC815 \uD655\uC778",
        activeDes: "\uC544\uB798 \uBC84\uD2BC\uC744 \uD074\uB9AD\uD558\uC5EC \uC774\uBA54\uC77C \uC8FC\uC18C\uB97C \uD655\uC778\uD558\uACE0 \uACC4\uC815\uC744 \uC124\uC815\uD558\uC138\uC694. \uC774 \uB9C1\uD06C\uB294 24\uC2DC\uAC04 \uB3D9\uC548 \uC720\uD6A8\uD569\uB2C8\uB2E4.",
        activeButton: "\uD655\uC778",
        resetTitle: "\uBE44\uBC00\uBC88\uD638 \uC7AC\uC124\uC815",
        resetDes: "\uC544\uB798 \uBC84\uD2BC\uC744 \uD074\uB9AD\uD558\uC5EC \uBE44\uBC00\uBC88\uD638\uB97C \uC7AC\uC124\uC815\uD558\uC138\uC694. \uC774 \uB9C1\uD06C\uB294 1\uC2DC\uAC04 \uB3D9\uC548 \uC720\uD6A8\uD569\uB2C8\uB2E4.",
        resetButton: "\uBE44\uBC00\uBC88\uD638 \uC7AC\uC124\uC815"
      },
      {
        language: "pt-BR",
        autoSend: "Este e-mail \xE9 enviado automaticamente.",
        activeTitle: "Confirme sua conta",
        activeDes: "Por favor, clique no bot\xE3o abaixo para confirmar seu endere\xE7o de e-mail e concluir a configura\xE7\xE3o da sua conta. Este link \xE9 v\xE1lido por 24 horas.",
        activeButton: "Confirmar",
        resetTitle: "Redefinir sua senha",
        resetDes: "Por favor, clique no bot\xE3o abaixo para redefinir sua senha. Este link \xE9 v\xE1lido por 1 hora.",
        resetButton: "Redefinir"
      },
      {
        language: "ru-RU",
        autoSend: "\u042D\u0442\u043E \u043F\u0438\u0441\u044C\u043C\u043E \u043E\u0442\u043F\u0440\u0430\u0432\u043B\u0435\u043D\u043E \u0430\u0432\u0442\u043E\u043C\u0430\u0442\u0438\u0447\u0435\u0441\u043A\u0438.",
        activeTitle: "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435 \u0432\u0430\u0448\u0443 \u0443\u0447\u0435\u0442\u043D\u0443\u044E \u0437\u0430\u043F\u0438\u0441\u044C",
        activeDes: "\u041F\u043E\u0436\u0430\u043B\u0443\u0439\u0441\u0442\u0430, \u043D\u0430\u0436\u043C\u0438\u0442\u0435 \u043A\u043D\u043E\u043F\u043A\u0443 \u043D\u0438\u0436\u0435, \u0447\u0442\u043E\u0431\u044B \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u044C \u0432\u0430\u0448 \u0430\u0434\u0440\u0435\u0441 \u044D\u043B\u0435\u043A\u0442\u0440\u043E\u043D\u043D\u043E\u0439 \u043F\u043E\u0447\u0442\u044B \u0438 \u0437\u0430\u0432\u0435\u0440\u0448\u0438\u0442\u044C \u043D\u0430\u0441\u0442\u0440\u043E\u0439\u043A\u0443 \u0432\u0430\u0448\u0435\u0439 \u0443\u0447\u0435\u0442\u043D\u043E\u0439 \u0437\u0430\u043F\u0438\u0441\u0438. \u042D\u0442\u0430 \u0441\u0441\u044B\u043B\u043A\u0430 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0442\u0435\u043B\u044C\u043D\u0430 \u0432 \u0442\u0435\u0447\u0435\u043D\u0438\u0435 24 \u0447\u0430\u0441\u043E\u0432.",
        activeButton: "\u041F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u044C",
        resetTitle: "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C \u0432\u0430\u0448 \u043F\u0430\u0440\u043E\u043B\u044C",
        resetDes: "\u041F\u043E\u0436\u0430\u043B\u0443\u0439\u0441\u0442\u0430, \u043D\u0430\u0436\u043C\u0438\u0442\u0435 \u043A\u043D\u043E\u043F\u043A\u0443 \u043D\u0438\u0436\u0435, \u0447\u0442\u043E\u0431\u044B \u0441\u0431\u0440\u043E\u0441\u0438\u0442\u044C \u0432\u0430\u0448 \u043F\u0430\u0440\u043E\u043B\u044C. \u042D\u0442\u0430 \u0441\u0441\u044B\u043B\u043A\u0430 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0442\u0435\u043B\u044C\u043D\u0430 \u0432 \u0442\u0435\u0447\u0435\u043D\u0438\u0435 1 \u0447\u0430\u0441\u0430.",
        resetButton: "\u0421\u0431\u0440\u043E\u0441\u0438\u0442\u044C \u043F\u0430\u0440\u043E\u043B\u044C"
      }
    ];
    TITLE_PREFIX = "[{{ .CommonContext.SiteBasic.Name }}] ";
    NOTICE_WORDINGS = [
      {
        language: "en-US",
        autoSend: "This email is sent automatically.",
        receiptTitle: "Payment receipt",
        receiptHeading: "Payment confirmed",
        receiptLines: [
          "Dear {{ .User.Nick }}, your payment has been confirmed.",
          "Order: {{ .Order.No }}",
          "Product: {{ .Order.ProductName }}",
          "Amount: {{ .Order.Amount }}",
          "Paid at: {{ .Order.PaidAt }}",
          "Thank you for your support!"
        ],
        quotaTitle: "Storage quota exceeded",
        quotaHeading: "Storage quota exceeded",
        quotaLines: [
          "Dear {{ .User.Nick }}, your storage usage ({{ .User.Storage }} bytes) has exceeded your plan's quota.",
          "Some operations (e.g. uploading) may fail until you free up space or upgrade your storage plan."
        ]
      },
      {
        language: "zh-CN",
        autoSend: "\u6B64\u90AE\u4EF6\u7531\u7CFB\u7EDF\u81EA\u52A8\u53D1\u9001\u3002",
        receiptTitle: "\u652F\u4ED8\u6536\u636E",
        receiptHeading: "\u652F\u4ED8\u5DF2\u786E\u8BA4",
        receiptLines: [
          "\u5C0A\u656C\u7684 {{ .User.Nick }}\uFF0C\u60A8\u7684\u652F\u4ED8\u5DF2\u786E\u8BA4\u6210\u529F\u3002",
          "\u8BA2\u5355\u53F7\uFF1A{{ .Order.No }}",
          "\u5546\u54C1\uFF1A{{ .Order.ProductName }}",
          "\u91D1\u989D\uFF1A{{ .Order.Amount }}",
          "\u652F\u4ED8\u65F6\u95F4\uFF1A{{ .Order.PaidAt }}",
          "\u611F\u8C22\u60A8\u7684\u652F\u6301\uFF01"
        ],
        quotaTitle: "\u5B58\u50A8\u914D\u989D\u5DF2\u8D85\u51FA",
        quotaHeading: "\u5B58\u50A8\u914D\u989D\u5DF2\u8D85\u51FA",
        quotaLines: [
          "\u5C0A\u656C\u7684 {{ .User.Nick }}\uFF0C\u60A8\u7684\u5DF2\u7528\u5BB9\u91CF\uFF08{{ .User.Storage }} \u5B57\u8282\uFF09\u5DF2\u8D85\u51FA\u5F53\u524D\u5957\u9910\u7684\u914D\u989D\u4E0A\u9650\u3002",
          "\u5728\u6E05\u7406\u7A7A\u95F4\u6216\u5347\u7EA7\u5BB9\u91CF\u4E4B\u524D\uFF0C\u90E8\u5206\u64CD\u4F5C\uFF08\u5982\u4E0A\u4F20\uFF09\u53EF\u80FD\u4F1A\u5931\u8D25\u3002"
        ]
      }
    ];
    DEFAULT_MAIL_TEMPLATES = {
      activation: WORDINGS.map((w) => ({
        language: w.language,
        title: TITLE_PREFIX + w.activeTitle,
        body: body({
          lang: w.language,
          heading: w.activeTitle,
          description: w.activeDes,
          button: w.activeButton,
          autoSend: w.autoSend
        })
      })),
      reset: WORDINGS.map((w) => ({
        language: w.language,
        title: TITLE_PREFIX + w.resetTitle,
        body: body({
          lang: w.language,
          heading: w.resetTitle,
          description: w.resetDes,
          button: w.resetButton,
          autoSend: w.autoSend
        })
      })),
      receipt: NOTICE_WORDINGS.map((w) => ({
        language: w.language,
        title: TITLE_PREFIX + w.receiptTitle,
        body: noticeBody({
          lang: w.language,
          heading: w.receiptHeading,
          lines: w.receiptLines,
          autoSend: w.autoSend
        })
      })),
      exceedQuota: NOTICE_WORDINGS.map((w) => ({
        language: w.language,
        title: TITLE_PREFIX + w.quotaTitle,
        body: noticeBody({
          lang: w.language,
          heading: w.quotaHeading,
          lines: w.quotaLines,
          autoSend: w.autoSend
        })
      }))
    };
  }
});

// src/settings/fileViewers.ts
var DEFAULT_FILE_VIEWERS, DEFAULT_FILE_VIEWERS_ARRAY;
var init_fileViewers = __esm({
  "src/settings/fileViewers.ts"() {
    "use strict";
    DEFAULT_FILE_VIEWERS = JSON.stringify([
      {
        viewers: [
          {
            id: "music",
            type: "builtin",
            display_name: "fileManager.musicPlayer",
            exts: ["mp3", "ogg", "wav", "flac", "m4a"]
          },
          {
            id: "epub",
            type: "builtin",
            display_name: "fileManager.epubViewer",
            exts: ["epub"]
          },
          {
            id: "googledocs",
            type: "custom",
            display_name: "fileManager.googledocs",
            icon: "/static/img/viewers/gdrive.png",
            url: "https://docs.google.com/gview?url={$src}&embedded=true",
            exts: [
              "jpeg",
              "png",
              "gif",
              "tiff",
              "bmp",
              "webm",
              "mpeg4",
              "3gpp",
              "mov",
              "avi",
              "mpegps",
              "wmv",
              "flv",
              "txt",
              "css",
              "html",
              "php",
              "c",
              "cpp",
              "h",
              "hpp",
              "js",
              "doc",
              "docx",
              "xls",
              "xlsx",
              "ppt",
              "pptx",
              "pdf",
              "pages",
              "ai",
              "psd",
              "tiff",
              "dxf",
              "svg",
              "eps",
              "ps",
              "ttf",
              "xps"
            ],
            max_size: 26214400
          },
          {
            id: "m365online",
            type: "custom",
            display_name: "fileManager.m365viewer",
            icon: "/static/img/viewers/m365.svg",
            url: "https://view.officeapps.live.com/op/view.aspx?src={$src}",
            exts: [
              "doc",
              "docx",
              "docm",
              "dotm",
              "dotx",
              "xlsx",
              "xlsb",
              "xls",
              "xlsm",
              "pptx",
              "ppsx",
              "ppt",
              "pps",
              "pptm",
              "potm",
              "ppam",
              "potx",
              "ppsm"
            ],
            max_size: 10485760
          },
          {
            id: "pdf",
            type: "builtin",
            display_name: "fileManager.pdfViewer",
            exts: ["pdf"]
          },
          {
            id: "video",
            type: "builtin",
            icon: "/static/img/viewers/artplayer.png",
            display_name: "Artplayer",
            exts: ["mp4", "mkv", "webm", "avi", "mov", "m3u8", "flv"]
          },
          {
            id: "markdown",
            type: "builtin",
            display_name: "fileManager.markdownEditor",
            exts: ["md"],
            templates: [{ ext: "md", display_name: "Markdown" }]
          },
          {
            id: "drawio",
            type: "builtin",
            icon: "/static/img/viewers/drawio.svg",
            display_name: "draw.io",
            exts: ["drawio", "dwb"],
            props: { host: "https://embed.diagrams.net" },
            templates: [
              { ext: "drawio", display_name: "fileManager.diagram" },
              { ext: "dwb", display_name: "fileManager.whiteboard" }
            ]
          },
          {
            id: "image",
            type: "builtin",
            display_name: "fileManager.imageViewer",
            exts: ["bmp", "png", "gif", "jpg", "jpeg", "svg", "webp", "heic", "heif"]
          },
          {
            id: "monaco",
            type: "builtin",
            icon: "/static/img/viewers/monaco.svg",
            display_name: "fileManager.monacoEditor",
            exts: [
              "md",
              "txt",
              "json",
              "php",
              "py",
              "bat",
              "c",
              "h",
              "cpp",
              "hpp",
              "cs",
              "css",
              "dockerfile",
              "go",
              "html",
              "htm",
              "ini",
              "java",
              "js",
              "jsx",
              "less",
              "lua",
              "sh",
              "sql",
              "xml",
              "yaml"
            ],
            templates: [{ ext: "txt", display_name: "fileManager.text" }]
          },
          {
            id: "photopea",
            type: "builtin",
            icon: "/static/img/viewers/photopea.png",
            display_name: "Photopea",
            exts: [
              "psd",
              "ai",
              "indd",
              "xcf",
              "xd",
              "fig",
              "kri",
              "clip",
              "pxd",
              "pxz",
              "cdr",
              "ufo",
              "afphoyo",
              "svg",
              "esp",
              "pdf",
              "pdn",
              "wmf",
              "emf",
              "png",
              "jpg",
              "jpeg",
              "gif",
              "webp",
              "ico",
              "icns",
              "bmp",
              "avif",
              "heic",
              "jxl",
              "ppm",
              "pgm",
              "pbm",
              "tiff",
              "dds",
              "iff",
              "anim",
              "tga",
              "dng",
              "nef",
              "cr2",
              "cr3",
              "arw",
              "rw2",
              "raf",
              "orf",
              "gpr",
              "3fr",
              "fff"
            ]
          },
          {
            id: "excalidraw",
            type: "builtin",
            icon: "/static/img/viewers/excalidraw.svg",
            display_name: "Excalidraw",
            exts: ["excalidraw"],
            templates: [{ ext: "excalidraw", display_name: "Excalidraw" }]
          },
          {
            id: "model3d",
            type: "builtin",
            display_name: "fileManager.model3dViewer",
            exts: ["glb", "gltf", "fbx", "obj", "stl", "ply"],
            max_size: 104857600
          },
          {
            id: "archive",
            type: "builtin",
            display_name: "fileManager.archivePreview",
            exts: ["zip", "7z", "rar", "tar", "gz", "tgz"],
            required_group_permission: [5]
          }
        ]
      }
    ]);
    DEFAULT_FILE_VIEWERS_ARRAY = JSON.parse(DEFAULT_FILE_VIEWERS);
  }
});

// src/settings/defaults.ts
var DEFAULT_SETTINGS, QUEUE_TYPES, QUEUE_DEFAULTS, GENERATED_SETTINGS;
var init_defaults = __esm({
  "src/settings/defaults.ts"() {
    "use strict";
    init_mail_templates();
    init_fileViewers();
    DEFAULT_SETTINGS = {
      // --- 站点基础 ---
      // 上游默认是 http://localhost:5212；边缘版留空，运行时回落到 Worker 变量 SITE_URL
      siteURL: "",
      siteName: "Cloudreve",
      siteDes: "Cloudreve",
      siteTitle: "Cloud storage for everyone",
      siteScript: "",
      siteID: "",
      // 首次启动生成 UUID
      site_logo: "/static/img/logo.svg",
      site_logo_light: "/static/img/logo_light.svg",
      defaultTheme: "#1976d2",
      theme_options: JSON.stringify({
        "#1976d2": {
          light: {
            palette: {
              primary: { main: "#1976d2", light: "#42a5f5", dark: "#1565c0" },
              secondary: { main: "#9c27b0", light: "#ba68c8", dark: "#7b1fa2" }
            }
          },
          dark: {
            palette: {
              primary: { main: "#90caf9", light: "#e3f2fd", dark: "#42a5f5" },
              secondary: { main: "#ce93d8", light: "#f3e5f5", dark: "#ab47bc" }
            }
          }
        },
        "#3f51b5": {
          light: { palette: { primary: { main: "#3f51b5" }, secondary: { main: "#f50057" } } },
          dark: { palette: { primary: { main: "#9fa8da" }, secondary: { main: "#ff4081" } } }
        }
      }),
      maxEditSize: "52428800",
      // WOPI / Office 在线编辑会话有效期（秒）。上游默认 36000（10h）；
      // 之前硬编码 3600，长文档编辑到一小时会被打断。
      viewer_session_timeout: "36000",
      // 自定义 MIME 映射（`{ "ext": "mime/type" }` 的 JSON），合并进内置表。
      mime_mapping: "{}",
      custom_nav_items: "[]",
      // 自定义 HTML 注入点，对应 pkg/setting 的 CustomHTML
      headless_footer_html: "",
      headless_bottom_html: "",
      sidebar_bottom_html: "",
      // 法律文档链接，对应 LegalDocuments
      tos_url: "",
      privacy_policy_url: "",
      // PWA 图标（官方「站点信息」设置页会读写这三个键）
      pwa_small_icon: "/static/img/favicon.ico",
      pwa_medium_icon: "/static/img/logo192.png",
      pwa_large_icon: "/static/img/logo512.png",
      // --- 注册与登录 ---
      // 默认关闭（fail-closed）：任何未显式开启的部署（新平台、重置库、独立库）都不会敞开注册。
      // 空库（尚无用户）时仍放行首个管理员自注册，见 routes/user.ts / services/user.ts 的 isEmpty 引导。
      register_enabled: "0",
      email_active: "0",
      expose_user_email: "1",
      login_captcha: "0",
      reg_captcha: "0",
      forget_captcha: "0",
      // 上游默认是 1。边缘版没有 WebAuthn / Passkey 实现，开着会让前端显示无法使用的
      // 登录方式，因此默认关掉（管理员可在后台打开，但依然会返回「未启用」）。
      authn_enabled: "1",
      default_group: "2",
      // 注册邮箱限制（官方开源版为 Pro 装饰位，边缘版补齐为真实功能）：
      //   filter_email_provider: 0=不启用 1=白名单 2=黑名单
      //   filter_email_provider_rule: 逗号分隔的域名列表
      //   disable_sub_address_email: 1 时禁止含 `+` 的子地址邮箱注册
      filter_email_provider: "0",
      filter_email_provider_rule: "",
      disable_sub_address_email: "0",
      // 第三方登录（OIDC）。通用实现，QQ 互联 / Logto / Keycloak 等标准 OIDC 均可接入。
      oidc_enabled: "0",
      oidc_name: "",
      oidc_issuer: "",
      oidc_client_id: "",
      oidc_client_secret: "",
      oidc_scopes: "openid profile email",
      oidc_auto_register: "1",
      // 第三方登录（QQ 互联，edge 自建 Pro 功能）：OAuth2 授权码流程，无 email，
      // 本地账号用合成邮箱落库（见 src/services/social.ts）。
      qq_enabled: "0",
      qq_name: "",
      qq_app_id: "",
      qq_app_secret: "",
      qq_auto_register: "1",
      qq_scope: "get_user_info",
      captcha_type: "",
      // 内置图形验证码的渲染参数（官方「验证码」设置页读写，键名对齐上游 inventory/setting.go:539-555）
      captcha_mode: "3",
      captcha_ComplexOfNoiseText: "0",
      captcha_ComplexOfNoiseDot: "0",
      captcha_IsShowHollowLine: "0",
      captcha_IsShowNoiseDot: "1",
      captcha_IsShowNoiseText: "0",
      captcha_IsShowSlimeLine: "1",
      captcha_IsShowSineLine: "0",
      captcha_CaptchaLen: "6",
      captcha_ReCaptchaKey: "",
      captcha_ReCaptchaSecret: "",
      captcha_turnstile_site_key: "",
      captcha_turnstile_site_secret: "",
      captcha_cap_instance_url: "",
      captcha_cap_site_key: "",
      captcha_cap_secret_key: "",
      captcha_cap_asset_server: "jsdelivr",
      // --- 密钥 ---
      secret_key: "",
      // 首次启动生成 256 位随机串
      hash_id_salt: "",
      // 首次启动生成 64 位随机串
      // --- 上传 ---
      upload_session_timeout: "86400",
      chunk_retries: "5",
      use_temp_chunk_buffer: "1",
      max_parallel_transfer: "4",
      // --- 分页与批量 ---
      max_page_size: "2000",
      max_batched_file: "3000",
      use_cursor_pagination: "1",
      max_recursive_searched_folder: "65535",
      // --- 资源分类（侧栏 图片/视频/音乐/文档）---
      // URI 带 ?category=image 时，用这里的查询串**整体替换** URI 搜索参数
      // （上游 manager/operation.go:72 → SearchCategoryQuery）。默认值照抄
      // inventory/setting.go:648-651；后台「搜索」设置页可改。
      explorer_category_image_query: "type=file&case_folding&use_or&name=*.bmp&name=*.iff&name=*.png&name=*.gif&name=*.jpg&name=*.jpeg&name=*.psd&name=*.svg&name=*.webp&name=*.heif&name=*.heic&name=*.tiff&name=*.avif&name=*.3fr&name=*.ari&name=*.arw&name=*.bay&name=*.braw&name=*.crw&name=*.cr2&name=*.cr3&name=*.cap&name=*.dcs&name=*.dcr&name=*.dng&name=*.drf&name=*.eip&name=*.erf&name=*.fff&name=*.gpr&name=*.iiq&name=*.k25&name=*.kdc&name=*.mdc&name=*.mef&name=*.mos&name=*.mrw&name=*.nef&name=*.nrw&name=*.obm&name=*.orf&name=*.pef&name=*.ptx&name=*.pxn&name=*.r3d&name=*.raf&name=*.raw&name=*.rwl&name=*.rw2&name=*.rwz&name=*.sr2&name=*.srf&name=*.srw&name=*.tif&name=*.x3f",
      explorer_category_video_query: "type=file&case_folding&use_or&name=*.mp4&name=*.m3u8&name=*.flv&name=*.avi&name=*.wmv&name=*.mkv&name=*.rm&name=*.rmvb&name=*.mov&name=*.ogv",
      explorer_category_audio_query: "type=file&case_folding&use_or&name=*.mp3&name=*.flac&name=*.ape&name=*.wav&name=*.acc&name=*.ogg&name=*.m4a",
      explorer_category_document_query: "type=file&case_folding&use_or&name=*.pdf&name=*.doc&name=*.docx&name=*.ppt&name=*.pptx&name=*.xls&name=*.xlsx&name=*.csv&name=*.txt&name=*.md&name=*.pub",
      // --- Token ---
      access_token_ttl: "3600",
      refresh_token_ttl: "1209600",
      // 2 weeks
      // --- 头像 ---
      avatar_size: "4194304",
      avatar_size_l: "200",
      gravatar_server: "https://www.gravatar.com/",
      // 允许直接下发给浏览器的第三方头像域名（逗号分隔，子域自动匹配）。
      // 第三方登录（QQ 互联）写进 users.avatar 的外链必须命中这里，否则退默认图。
      avatar_external_hosts: "qlogo.cn,qq.com,gtimg.cn",
      // --- 缩略图（边缘版不做服务端生成，这两项只影响 /site/config/explorer 上报的尺寸）---
      thumb_width: "400",
      thumb_height: "300",
      thumb_encode_method: "png",
      thumb_encode_quality: "95",
      // 官方「媒体处理」设置页读写的完整键集（默认值逐条取自 inventory/setting.go:558-585,
      // 631-644）。边缘版不做本地转码，但这些值会经 /site/config 与策略能力透传给前端，
      // 且管理员需要能正常打开并保存这一页。
      thumb_entity_suffix: "{blob_path}/{blob_name}._thumb",
      thumb_gc_after_gen: "0",
      thumb_builtin_enabled: "1",
      thumb_builtin_max_size: "78643200",
      thumb_vips_max_size: "78643200",
      thumb_vips_enabled: "0",
      thumb_vips_exts: "3fr,ari,arw,bay,braw,crw,cr2,cr3,cap,data,dcs,dcr,dng,drf,eip,erf,fff,gpr,iiq,k25,kdc,mdc,mef,mos,mrw,nef,nrw,obm,orf,pef,ptx,pxn,r3d,raf,raw,rwl,rw2,rwz,sr2,srf,srw,tif,x3f,csv,mat,img,hdr,pbm,pgm,ppm,pfm,pnm,svg,svgz,j2k,jp2,jpt,j2c,jpc,gif,png,jpg,jpeg,jpe,webp,tif,tiff,fits,fit,fts,exr,jxl,pdf,heic,heif,avif,svs,vms,vmu,ndpi,scn,mrxs,svslide,bif,raw",
      thumb_vips_path: "vips",
      thumb_ffmpeg_enabled: "0",
      thumb_ffmpeg_path: "ffmpeg",
      thumb_ffmpeg_max_size: "10737418240",
      thumb_ffmpeg_exts: "3g2,3gp,asf,asx,avi,divx,flv,m2ts,m2v,m4v,mkv,mov,mp4,mpeg,mpg,mts,mxf,ogv,rm,swf,webm,wmv",
      thumb_ffmpeg_seek: "00:00:01.00",
      thumb_ffmpeg_extra_args: "-hwaccel auto",
      thumb_libreoffice_path: "soffice",
      thumb_libreoffice_max_size: "78643200",
      thumb_libreoffice_enabled: "0",
      thumb_libreoffice_exts: "txt,pdf,md,ods,ots,fods,uos,xlsx,xml,xls,xlt,dif,dbf,html,slk,csv,xlsm,docx,dotx,doc,dot,rtf,xlsm,xlst,xls,xlw,xlc,xlt,pptx,ppsx,potx,pomx,ppt,pps,ppm,pot,pom",
      thumb_music_cover_enabled: "1",
      thumb_music_cover_exts: "mp3,m4a,ogg,flac",
      thumb_music_cover_max_size: "1073741824",
      // 视频封面：Workers 跑不了 ffmpeg，改由播放器截一帧回传（见 services/edge-runtime.ts）。
      // 关掉之后页面里不再注入抓取脚本，缩略图退回默认图标。
      thumb_video_cover_enabled: "1",
      thumb_libraw_enabled: "0",
      thumb_libraw_path: "simple_dcraw",
      thumb_libraw_max_size: "78643200",
      thumb_libraw_exts: "3fr,ari,arw,bay,braw,crw,cr2,cr3,cap,data,dcs,dcr,dng,drf,eip,erf,fff,gpr,iiq,k25,kdc,mdc,mef,mos,mrw,nef,nrw,obm,orf,pef,ptx,pxn,r3d,raf,raw,rwl,rw2,rwz,sr2,srf,srw,tif,x3f",
      media_meta_exif: "1",
      media_meta_exif_size_local: "1073741824",
      media_meta_exif_size_remote: "104857600",
      media_meta_exif_brute_force: "1",
      media_meta_music: "1",
      media_meta_music_size_local: "1073741824",
      media_exif_music_size_remote: "1073741824",
      // Edge 版用纯 JS 解析 MP4/MOV 元数据（不依赖 ffprobe 二进制），默认开启，
      // 让视频的时长/分辨率/编码在侧栏有信息。原生 ffprobe 路径配置仅作占位。
      media_meta_ffprobe: "1",
      media_meta_ffprobe_path: "ffprobe",
      media_meta_ffprobe_size_local: "0",
      media_meta_ffprobe_size_remote: "0",
      media_meta_geocoding: "0",
      media_meta_geocoding_mapbox_ak: "",
      // --- 敏感操作二次验证 ---
      // 打开后，改密码 / 删通行密钥 / 关两步验证除了原有凭证，还必须带当前
      // TOTP 验证码（请求体或查询串里的 two_fa_code）。
      // 默认关：官方前端这几个表单没有验证码输入框，开了会让操作直接失败。
      reauth_2fa: "0",
      // v2 分块 AEAD（带完整性）默认用于服务端生成的加密元数据；官方前端上传
      // 仍走 v1 CTR（只读兼容）。设为 0 可退回 v1。
      encryption_aead_v2: "1",
      // --- 前端展示 ---
      explorer_icons: "[]",
      emojis: "{}",
      custom_props: "[]",
      // 内置文件查看器默认集（上游安装时播种的同一套 13 个查看器）。
      // 这里**必须**给真实默认集而不是 '[]'：SettingsProvider.get 的解析顺序是
      // 缓存/DB → DEFAULT_SETTINGS → 调用方 fallback，defaults 里的值会遮蔽
      // 调用方（site.ts）的 fallback。给 '[]' 的后果是前端「打开方式」菜单
      // 整个为空（4430507 → 本修复踩过）。存量 '[]' 行由 0011 迁移回填。
      file_viewers: DEFAULT_FILE_VIEWERS,
      viewer_default_apps: "{}",
      show_encryption_status: "1",
      map_provider: "openstreetmap",
      // 取值必须是 `pkg/setting/types.go:166-171` 里的枚举：
      // regular / satellite / terrain —— 不是 Google 地图 API 的 'roadmap'。
      map_google_tile_type: "regular",
      map_mapbox_ak: "",
      show_app_promotion: "1",
      show_desktop_app_promotion: "1",
      // --- 邮件 ---
      // 发件人。键名照抄上游（含上游 `fromAdress` 的拼写错误，改了就找不到配置项）。
      fromName: "Cloudreve",
      fromAdress: "no-reply@cloudreve.org",
      replyTo: "support@cloudreve.org",
      // SMTP 连接参数。这几项的键名/默认值逐字对齐上游 `inventory/setting.go:501-509`，
      // 因为官方前端管理面板的「邮件」设置页直接读写它们
      // （`frontend/src/component/Admin/Settings/Email/Email.tsx`）。
      //
      // 边缘版真正走的就是 SMTP 协议（`src/services/smtp.ts`），不是 HTTP 发信 API，
      // 所以这几项填了就有用，不需要任何环境变量。
      //
      // 注意默认端口 25 沿用了上游，但 **Cloudflare Workers 禁止连 25 端口**，
      // 所以这是个「未配置」状态。管理员必须改成 465（SSL）或 587（STARTTLS），
      // 发信时的报错会明确说明这一点。
      smtpHost: "smtp.cloudreve.com",
      smtpPort: "25",
      smtpUser: "smtp.cloudreve.com",
      smtpPass: "",
      smtpEncryption: "0",
      mail_keepalive: "30",
      // 上游把这两项写成 minified 的巨型 HTML（`inventory/setting.go:356-357`），
      // 这里换成等价占位符语义的简洁模板（见 `src/settings/mail-templates.ts`）。
      // **占位符契约与上游完全一致**，管理员把上游模板原样贴回来也能正常渲染。
      mail_activation_template: JSON.stringify(DEFAULT_MAIL_TEMPLATES.activation),
      mail_reset_template: JSON.stringify(DEFAULT_MAIL_TEMPLATES.reset),
      // 原版 Pro 的两个模板（收据/配额）。边缘版有对应真实业务，出厂即给默认值，
      // 管理员可在「邮件 → 邮件模板」里直接改。
      mail_receipt_template: JSON.stringify(DEFAULT_MAIL_TEMPLATES.receipt),
      mail_exceed_quota_template: JSON.stringify(DEFAULT_MAIL_TEMPLATES.exceedQuota),
      // --- 全文检索 ---
      // 键名与默认值逐条取自 `inventory/setting.go:675-686`。
      // 原版是「Tika 抽正文 + Meilisearch 建索引」的两段式，两者都是 HTTP 服务，
      // Workers 能直接调，所以边缘版**照搬原版方案**，不降级成文件名匹配。
      // 管理员在「管理面板 → 文件系统 → 全文检索」里填 endpoint 即可生效。
      fts_enabled: "0",
      fts_index_type: "meilisearch",
      fts_extractor_type: "tika",
      fts_meilisearch_endpoint: "",
      fts_meilisearch_api_key: "",
      fts_meilisearch_page_size: "5",
      fts_meilisearch_embed_enabled: "0",
      fts_meilisearch_embed_config: "{}",
      fts_tika_endpoint: "",
      fts_tika_exts: "pdf,doc,docx,xls,xlsx,ppt,pptx,odt,ods,odp,rtf,txt,md,html,htm,epub,csv",
      fts_tika_max_file_size: "26214400",
      fts_chunk_size: "2000",
      // --- 其它 ---
      public_resource_maxage: "86400",
      entity_url_default_ttl: "3600",
      entity_url_cache_margin: "600",
      archive_timeout: "600",
      temp_path: "temp",
      cron_garbage_collect: "@every 30m",
      // --- 增值服务（键名与官方前端 VAS 面板一致；JSON 类的默认为空集合）---
      shop_nav_enabled: "0",
      credit_enabled: "0",
      currency_code: "CNY",
      currency_symbol: "\xA5",
      currency_unit: "100",
      payment: "[]",
      storage_products: "[]",
      group_sell_data: "[]",
      credit_products: "[]",
      // 站点公告（edge 自建 Pro 功能）：顶部横幅展示的纯文本（前端做 HTML 转义，不渲染标签）。
      // 留空表示不显示公告。
      announcement: "",
      // 新用户初始文件夹（edge 自建 Pro 功能，对标官方「新用户初始文件」）：
      // 注册时为新用户在根目录创建的默认文件夹，JSON 字符串数组，元素为文件夹名。
      // 例：'["我的文档","我的图片","我的视频"]'。留空 "[]" 表示不创建。
      initial_files: "[]",
      // 默认分享（edge 自建 Pro 功能，对标官方 Default Shares）：
      // 新用户注册后自动出现在其「分享给我」里的分享，JSON 字符串数组，
      // 元素为分享 hashid。复制成独立行（user_shares=新用户），原分享改/删不影响。
      // 留空 "[]" 表示不挂载。
      default_share_ids: "[]",
      // 审计日志事件开关（管理端「事件」页）：JSON map 事件名 → bool，缺省视为 true。
      audit_log_events: "{}"
    };
    QUEUE_TYPES = ["media_meta", "thumb", "recycle", "io_intense", "remote_download"];
    QUEUE_DEFAULTS = {
      media_meta: { worker_num: "30", max_execution: "3600", backoff_factor: "2", backoff_max_duration: "60", max_retry: "1", retry_delay: "0" },
      thumb: { worker_num: "15", max_execution: "300", backoff_factor: "2", backoff_max_duration: "60", max_retry: "0", retry_delay: "0" },
      recycle: { worker_num: "5", max_execution: "900", backoff_factor: "2", backoff_max_duration: "60", max_retry: "0", retry_delay: "0" },
      io_intense: { worker_num: "30", max_execution: "2592000", backoff_factor: "2", backoff_max_duration: "600", max_retry: "5", retry_delay: "0" },
      remote_download: { worker_num: "5", max_execution: "864000", backoff_factor: "2", backoff_max_duration: "600", max_retry: "5", retry_delay: "0" }
    };
    for (const t of QUEUE_TYPES) {
      for (const [k, v2] of Object.entries(QUEUE_DEFAULTS[t])) {
        DEFAULT_SETTINGS[`queue_${t}_${k}`] = v2;
      }
    }
    GENERATED_SETTINGS = ["siteID", "secret_key", "hash_id_salt"];
  }
});

// src/lib/md5.ts
var K3;
var init_md5 = __esm({
  "src/lib/md5.ts"() {
    "use strict";
    K3 = new Uint32Array(64);
    for (let i = 0; i < 64; i++) {
      K3[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
    }
  }
});

// src/lib/crypto.ts
function randomString(length) {
  const bytes2 = new Uint8Array(length);
  crypto.getRandomValues(bytes2);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += ALPHABET[bytes2[i] % ALPHABET.length];
  }
  return out;
}
var ALPHABET, encoder;
var init_crypto = __esm({
  "src/lib/crypto.ts"() {
    "use strict";
    init_md5();
    ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    encoder = new TextEncoder();
  }
});

// src/lib/mime.ts
function applyMimeMapping(raw) {
  if (!raw || raw.trim() === "") {
    userMimeMapping = {};
    return;
  }
  try {
    const parsed = JSON.parse(raw);
    const out = {};
    if (parsed && typeof parsed === "object") {
      for (const [k, v2] of Object.entries(parsed)) {
        if (typeof v2 === "string" && v2.trim() !== "") {
          out[k.replace(/^\./, "").toLowerCase()] = v2.trim();
        }
      }
    }
    userMimeMapping = out;
  } catch {
    userMimeMapping = {};
  }
}
var userMimeMapping;
var init_mime = __esm({
  "src/lib/mime.ts"() {
    "use strict";
    userMimeMapping = {};
  }
});

// src/db/shard.ts
function resolveDb(env) {
  const primary = primaryDatabaseUrl(env);
  if (!primary && !env.HYPERDRIVE?.connectionString) {
    throw new Error("DATABASE_URL is not configured");
  }
  const provider = resolveProvider(env);
  setDefaultProvider(provider);
  const backups = backupDatabaseUrls(env);
  const now2 = Date.now();
  const failoverCandidates = backups.slice(0, -1);
  if (!failoverCandidates.length || now2 >= primaryDownUntil) {
    return { sql: getSql(env), index: 0, source: SOURCE_NAMES[0], degraded: false };
  }
  if (!failoverEnabled(env)) {
    return { sql: getSql(env), index: 0, source: SOURCE_NAMES[0], degraded: false };
  }
  const backupIndex = 0;
  return {
    sql: sqlForUrl(failoverCandidates[backupIndex].url, provider),
    index: backupIndex + 1,
    source: failoverCandidates[backupIndex].name,
    degraded: true
  };
}
var SOURCE_NAMES, primaryDownUntil;
var init_shard = __esm({
  "src/db/shard.ts"() {
    "use strict";
    init_db();
    SOURCE_NAMES = [
      "DATABASE_URL",
      "DATABASE_URL_2",
      "DATABASE_URL_3",
      "DATABASE_URL_4",
      "DATABASE_URL_5"
    ];
    primaryDownUntil = 0;
  }
});

// src/lib/coloCache.ts
function defaultCache() {
  const c2 = globalThis.caches;
  return c2?.default ?? null;
}
function keyRequest(key2) {
  try {
    const safe = key2.split("/").map(encodeURIComponent).join("/");
    return new Request(`${CACHE_ORIGIN}/__l1/${safe}`, { method: "GET" });
  } catch {
    return null;
  }
}
async function coloCacheGetJson(key2, maxAgeS) {
  const cache = defaultCache();
  if (!cache) return null;
  const req = keyRequest(key2);
  if (!req) return null;
  try {
    const hit = await cache.match(req);
    if (!hit) return null;
    const at = Number(hit.headers.get("X-Cola-At") ?? "0");
    if (!at || Date.now() - at > maxAgeS * 1e3) return null;
    const text3 = await hit.text();
    return JSON.parse(text3);
  } catch {
    return null;
  }
}
async function coloCachePutJson(key2, value2, ttlS) {
  const cache = defaultCache();
  if (!cache) return false;
  const req = keyRequest(key2);
  if (!req) return false;
  try {
    const body2 = JSON.stringify(value2);
    const res = new Response(body2, {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${ttlS}`,
        "X-Cola-At": String(Date.now()),
        // Vary 必须为空：CF 的 cache.match 会按已存响应的 Vary 逐个头比对，
        // 而查找用的是裸 Request —— 带 Vary 就永远命中不了（静默失效）。
        Vary: ""
      }
    });
    await cache.put(req, res);
    return true;
  } catch {
    return false;
  }
}
async function coloCacheDelete(key2) {
  const cache = defaultCache();
  if (!cache) return;
  const req = keyRequest(key2);
  if (!req) return;
  try {
    await cache.delete(req);
  } catch {
  }
}
var CACHE_ORIGIN;
var init_coloCache = __esm({
  "src/lib/coloCache.ts"() {
    "use strict";
    CACHE_ORIGIN = "https://colo-cache.internal";
  }
});

// src/lib/cacheFence.ts
function cacheGeneration(domain) {
  return generations.get(domain) ?? 0;
}
function bumpCacheGeneration(domain) {
  generations.set(domain, cacheGeneration(domain) + 1);
}
function dbRowName(domain) {
  return `cache_gen:${domain}`;
}
async function ensureSiteState(sql) {
  if (!tableReady) {
    tableReady = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS site_state (
          name TEXT PRIMARY KEY,
          value TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `;
    })().catch((e) => {
      tableReady = null;
      throw e;
    });
  }
  await tableReady;
}
async function readDbGeneration(sql, domain) {
  await ensureSiteState(sql);
  const rows = await sql`
    SELECT value FROM site_state WHERE name = ${dbRowName(domain)}
  `;
  const n = Number(rows[0]?.value ?? 0);
  return Number.isFinite(n) ? n : 0;
}
async function bumpDbGeneration(sql, domain) {
  await ensureSiteState(sql);
  const rows = await sql`
    INSERT INTO site_state (name, value) VALUES (${dbRowName(domain)}, '1')
    ON CONFLICT (name) DO UPDATE SET
      value = (
        CASE WHEN site_state.value ~ '^[0-9]+$'
             THEN (site_state.value::bigint + 1)::text
             ELSE '1' END
      ),
      updated_at = now()
    RETURNING value
  `;
  const n = Number(rows[0]?.value ?? 1);
  return Number.isFinite(n) ? n : 1;
}
async function beginRefill(sql, domain) {
  const at = cacheGeneration(domain);
  const dbAt = await readDbGeneration(sql, domain);
  return {
    at,
    dbAt,
    valid: () => cacheGeneration(domain) === at,
    validDb: async (s) => await readDbGeneration(s, domain) === dbAt
  };
}
var generations, tableReady;
var init_cacheFence = __esm({
  "src/lib/cacheFence.ts"() {
    "use strict";
    generations = /* @__PURE__ */ new Map();
    tableReady = null;
  }
});

// src/settings/provider.ts
var provider_exports = {};
__export(provider_exports, {
  SettingsProvider: () => SettingsProvider,
  clearSettingsMemoryCache: () => clearSettingsMemoryCache,
  consumePrefetchedSettings: () => consumePrefetchedSettings,
  ensureSettings: () => ensureSettings,
  invalidateSettings: () => invalidateSettings,
  loadSettings: () => loadSettings,
  prefetchSettings: () => prefetchSettings,
  readSettingJson: () => readSettingJson,
  refreshSettingsCache: () => refreshSettingsCache
});
function normalizeHttpBase(raw) {
  let v2 = raw.trim().replace(/\/+$/, "");
  if (v2 && !/^[a-z][a-z0-9+.-]*:\/\//i.test(v2)) v2 = `https://${v2}`;
  return v2;
}
function prefetchSettings(env, waitUntil) {
  if (prefetched) return;
  prefetched = loadSettings(env, resolveDb(env), waitUntil).catch(
    () => null
  );
}
function consumePrefetchedSettings() {
  const p2 = prefetched;
  prefetched = null;
  if (!p2) return null;
  return p2.then((v2) => v2 ?? Promise.reject(new Error("prefetch failed")));
}
async function loadSettings(env, db = resolveDb(env), waitUntil) {
  const now2 = Date.now();
  if (memoryCache && now2 - memoryCache.at < MEMORY_TTL_MS) {
    return new SettingsProvider(env, memoryCache.map);
  }
  const coloHit = await coloCacheGetJson(COLO_CACHE_KEY, COLO_MAX_AGE_S);
  if (coloHit) {
    const map2 = /* @__PURE__ */ new Map();
    for (const [k, v2] of Object.entries(coloHit)) {
      if (typeof v2 === "string") map2.set(k, v2);
    }
    if (map2.size > 0) {
      memoryCache = { at: Date.now(), map: map2 };
      return new SettingsProvider(env, map2);
    }
  }
  const cached = await kvFor(env, "site").get(KV_CACHE_KEY, "json");
  if (cached && typeof cached === "object") {
    const map2 = /* @__PURE__ */ new Map();
    for (const [k, v2] of Object.entries(cached)) {
      if (typeof v2 === "string") map2.set(k, v2);
    }
    if (map2.size > 0) {
      memoryCache = { at: Date.now(), map: map2 };
      return new SettingsProvider(env, map2);
    }
  }
  const map = await refillSettingsFromDb(env, db, waitUntil);
  memoryCache = { at: Date.now(), map };
  return new SettingsProvider(env, map);
}
function clearSettingsMemoryCache() {
  memoryCache = null;
}
async function refillSettingsFromDb(env, db = resolveDb(env), waitUntil) {
  const sql = db.sql;
  const fence = await beginRefill(sql, FENCE_DOMAIN);
  const rows = await withRetry(
    () => sql`SELECT name, value FROM settings WHERE deleted_at IS NULL`
  );
  const map = /* @__PURE__ */ new Map();
  for (const r of rows) {
    map.set(r.name, r.value ?? "");
  }
  for (const [k, v2] of Object.entries(DEFAULT_SETTINGS)) {
    if (!map.has(k)) map.set(k, v2);
  }
  if (!fence.valid()) return map;
  const obj = {};
  for (const [k, v2] of map) obj[k] = v2;
  const writeBack = async () => {
    if (!fence.valid()) return;
    if (!await fence.validDb(sql)) return;
    try {
      await kvFor(env, "site").put(KV_CACHE_KEY, JSON.stringify(obj), {
        expirationTtl: KV_CACHE_TTL
      });
    } catch {
    }
    if (!fence.valid()) return;
    await coloCachePutJson(COLO_CACHE_KEY, obj, COLO_CACHE_TTL_S);
  };
  if (waitUntil) waitUntil(writeBack());
  else await writeBack();
  return map;
}
async function refreshSettingsCache(env) {
  try {
    memoryCache = null;
    const map = await refillSettingsFromDb(env);
    memoryCache = { at: Date.now(), map };
    return true;
  } catch (e) {
    console.error("settings cache refresh failed", e instanceof Error ? e.message : String(e));
    return false;
  }
}
async function invalidateSettings(env) {
  bumpCacheGeneration(FENCE_DOMAIN);
  try {
    await bumpDbGeneration(resolveDb(env).sql, FENCE_DOMAIN);
  } catch {
  }
  memoryCache = null;
  prefetched = null;
  await Promise.all([
    kvFor(env, "site").delete(KV_CACHE_KEY),
    // 只删得掉当前 colo 的副本，其它节点最多晚 COLO_MAX_AGE_S 秒（与 KV 的
    // 最终一致语义同量级，不再额外引入更长的陈旧窗口）。
    coloCacheDelete(COLO_CACHE_KEY)
  ]);
}
function generatedSettingValue(key2) {
  if (key2 === "siteID") return crypto.randomUUID();
  if (key2 === "secret_key") return randomString(256);
  if (key2 === "hash_id_salt") return randomString(64);
  return null;
}
async function ensureSettings(env, db = resolveDb(env)) {
  const sql = db.sql;
  const rows = await sql`SELECT name, value FROM settings WHERE deleted_at IS NULL`;
  const existing = new Map(rows.map((r) => [r.name, r.value ?? ""]));
  const toInsert = [];
  for (const [key2, value2] of Object.entries(DEFAULT_SETTINGS)) {
    if (existing.has(key2)) continue;
    toInsert.push({ name: key2, value: generatedSettingValue(key2) ?? value2 });
  }
  const toFix = [];
  for (const key2 of GENERATED_SETTINGS) {
    if (!existing.has(key2)) continue;
    if (existing.get(key2).trim().length > 0) continue;
    const v2 = generatedSettingValue(key2);
    if (v2) toFix.push({ name: key2, value: v2 });
  }
  if (toInsert.length === 0 && toFix.length === 0) {
    await invalidateSettings(env);
    return;
  }
  await withRetry(
    () => sql.transaction([
      ...toInsert.map(
        (item) => sql`
        INSERT INTO settings (name, value)
        VALUES (${item.name}, ${item.value})
        ON CONFLICT (name) DO NOTHING
      `
      ),
      ...toFix.map(
        (item) => sql`
        UPDATE settings SET value = ${item.value}, updated_at = now()
        WHERE name = ${item.name} AND (value IS NULL OR btrim(value) = '')
      `
      )
    ])
  );
  if (toFix.length > 0) {
    console.warn(
      `ensureSettings: regenerated empty generated settings (${toFix.map((f2) => f2.name).join(", ")})`
    );
  }
  await invalidateSettings(env);
}
function readSettingJson(provider, key2, fallback) {
  return toJson(provider.get(key2, ""), fallback);
}
var FENCE_DOMAIN, KV_CACHE_KEY, KV_CACHE_TTL, COLO_CACHE_KEY, COLO_CACHE_TTL_S, COLO_MAX_AGE_S, MEMORY_TTL_MS, memoryCache, SettingsProvider, prefetched;
var init_provider = __esm({
  "src/settings/provider.ts"() {
    "use strict";
    init_db();
    init_defaults();
    init_crypto();
    init_mime();
    init_shard();
    init_kvRouter();
    init_coloCache();
    init_cacheFence();
    FENCE_DOMAIN = "settings";
    KV_CACHE_KEY = "settings:all:v1";
    KV_CACHE_TTL = 3600;
    COLO_CACHE_KEY = "settings:all:v1";
    COLO_CACHE_TTL_S = 3600;
    COLO_MAX_AGE_S = 1800;
    MEMORY_TTL_MS = 5e3;
    memoryCache = null;
    SettingsProvider = class {
      constructor(env, loaded) {
        this.env = env;
        this.loaded = loaded;
        this.cache = loaded;
        applyMimeMapping(loaded.get("mime_mapping"));
      }
      env;
      loaded;
      cache = null;
      /** 读取原始字符串值，缺失时回落到默认值。 */
      get(key2, fallback = "") {
        const v2 = this.cache?.get(key2);
        if (v2 !== void 0 && v2 !== null && v2 !== "") return v2;
        return DEFAULT_SETTINGS[key2] ?? fallback;
      }
      getInt(key2, fallback = 0) {
        const raw = this.get(key2, "");
        if (raw === "") return DEFAULT_SETTINGS[key2] !== void 0 ? Number(DEFAULT_SETTINGS[key2]) : fallback;
        const n = Number.parseInt(raw, 10);
        return Number.isFinite(n) ? n : fallback;
      }
      getBool(key2, fallback = false) {
        const raw = this.get(key2, "");
        if (raw === "") return fallback;
        return raw === "1" || raw.toLowerCase() === "true";
      }
      getJson(key2, fallback) {
        const raw = this.get(key2, "");
        if (!raw) return fallback;
        try {
          return JSON.parse(raw);
        } catch {
          return fallback;
        }
      }
      /** 站点 ID，参与 refresh token 的 state hash 计算。 */
      get siteId() {
        return this.get("siteID");
      }
      get siteName() {
        return this.get("siteName", "Cloudreve");
      }
      get siteTitle() {
        return this.get("siteTitle", "Cloud storage for everyone");
      }
      get siteUrl() {
        const configured = this.get("siteURL", "").split(",").map((u) => u.trim()).filter(Boolean)[0];
        return configured || this.env.SITE_URL || "";
      }
      get siteScript() {
        return this.get("siteScript", "");
      }
      /** JWT 签名密钥：优先用 Worker 机密，其次用库里的 secret_key。 */
      get secretKey() {
        const key2 = this.env.JWT_SECRET || this.get("secret_key");
        if (!key2) {
          throw new Error(
            "JWT secret is empty: settings.secret_key \u4E0E JWT_SECRET \u90FD\u6CA1\u6709\u503C\uFF0C\u62D2\u7EDD\u7528\u7A7A\u5BC6\u94A5\u7B7E\u540D"
          );
        }
        return key2;
      }
      get hashIdSalt() {
        return this.get("hash_id_salt");
      }
      get registerEnabled() {
        return this.getBool("register_enabled", false);
      }
      get emailActive() {
        return this.getBool("email_active", false);
      }
      /**
       * SMTP 连接参数。字段名与官方前端管理面板**提交的键名逐字一致**
       * （`frontend/src/component/Admin/Settings/Email/Email.tsx`），
       * 所以管理员在面板里填完保存就能直接生效，不需要任何环境变量。
       */
      get smtp() {
        return {
          host: this.get("smtpHost", ""),
          port: this.getInt("smtpPort", 25),
          user: this.get("smtpUser", ""),
          pass: this.get("smtpPass", ""),
          forceEncryption: this.getBool("smtpEncryption", false),
          keepalive: this.getInt("mail_keepalive", 30)
        };
      }
      /** 发件人与回复地址。`fromAdress` 的拼写错误来自上游，不能顺手改。 */
      get mailSender() {
        return {
          name: this.get("fromName", ""),
          address: this.get("fromAdress", ""),
          replyTo: this.get("replyTo", "")
        };
      }
      /**
       * 全文检索配置。字段名与官方前端面板提交的键名一致
       * （`frontend/src/component/Admin/FileSystem/FullTextSearch/FullTextSearchSetting.tsx`）。
       */
      get fts() {
        return {
          enabled: this.getBool("fts_enabled", false),
          indexType: this.get("fts_index_type", "meilisearch"),
          extractorType: this.get("fts_extractor_type", "tika"),
          meiliEndpoint: normalizeHttpBase(this.get("fts_meilisearch_endpoint")),
          meiliApiKey: this.get("fts_meilisearch_api_key", ""),
          meiliPageSize: this.getInt("fts_meilisearch_page_size", 5),
          meiliEmbedEnabled: this.getBool("fts_meilisearch_embed_enabled", false),
          meiliEmbedConfig: this.get("fts_meilisearch_embed_config", "{}"),
          tikaEndpoint: normalizeHttpBase(this.get("fts_tika_endpoint")),
          tikaExts: this.get("fts_tika_exts", "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
          tikaMaxFileSize: this.getInt("fts_tika_max_file_size", 26214400),
          chunkSize: this.getInt("fts_chunk_size", 2e3)
        };
      }
      get loginCaptcha() {
        return this.getBool("login_captcha", false);
      }
      get regCaptcha() {
        return this.getBool("reg_captcha", false);
      }
      get forgetCaptcha() {
        return this.getBool("forget_captcha", false);
      }
      get authnEnabled() {
        return this.getBool("authn_enabled", false);
      }
      get defaultGroupId() {
        return this.getInt("default_group", 2);
      }
      get accessTokenTTL() {
        return this.getInt("access_token_ttl", 3600);
      }
      get refreshTokenTTL() {
        return this.getInt("refresh_token_ttl", 1209600);
      }
      get uploadSessionTTL() {
        return this.getInt("upload_session_timeout", 86400);
      }
      get maxPageSize() {
        return this.getInt("max_page_size", 2e3);
      }
      get maxBatchedFile() {
        return this.getInt("max_batched_file", 3e3);
      }
    };
    prefetched = null;
  }
});

// src/services/cacheWarmer.ts
init_kvRouter();

// src/lib/cacheRegistry.ts
var CACHE_ENTRIES = [
  {
    id: "settings",
    label: "\u7AD9\u70B9\u8BBE\u7F6E\uFF08settings:all\uFF09",
    role: "site",
    prefix: "settings:",
    purge: true,
    ttl: 60,
    // 重建：回源 settings 表，写回 KV。这里用一个「读一次」的写法触发
    // `loadSettings` 的写回路径 —— 它自带 TTL 与内存缓存，预热就是读它。
    warm: async (env) => {
      const { refreshSettingsCache: refreshSettingsCache2 } = await Promise.resolve().then(() => (init_provider(), provider_exports));
      return refreshSettingsCache2(env);
    }
  },
  {
    id: "user",
    label: "\u7528\u6237\u884C\u7F13\u5B58\uFF08user:v2:*\uFF09",
    role: "session",
    prefix: "user:",
    purge: true,
    ttl: 120,
    // 用户缓存是**按需填充**的（谁登录就缓存谁），没有「全量预热」的合理
    // 做法：把百万用户全拉出来预热会把免费档 Neon 直接打爆。
    // 所以这里不做任何事 —— 清掉后下一次请求自然回填。
    // 保留条目是为了让「清理」能覆盖它（否则清完没人重建，等于没清干净的反面：
    // 旧值一直留着）。
    warm: async () => true
  },
  {
    id: "policy-cache",
    label: "\u5B58\u50A8\u7B56\u7565\u7F13\u5B58\uFF08policy:v1:*\uFF09",
    role: "session",
    prefix: "policy:v1:",
    purge: true,
    // 策略缓存放 session 命名空间，但键前缀是 policy:v1:，不在 session: 前缀下，
    // 必须单独登记，否则「清空缓存」按前缀匹配不到它，管理员改了策略要等 TTL 才生效。
    warm: async () => true
  },
  {
    id: "captcha",
    label: "\u9A8C\u8BC1\u7801\uFF08captcha:*\uFF0C\u4E00\u6B21\u6027\u3001\u77ED TTL\uFF09",
    role: "session",
    prefix: "captcha:",
    purge: true,
    ttl: 1800,
    // 一次性令牌，清了只会让正在填验证码的用户重新取一张 —— 无副作用。
    warm: async () => true
  },
  {
    id: "oneshot-session",
    label: "\u4F1A\u8BDD\u7C7B\u4E00\u6B21\u6027\u72B6\u6001\uFF08\u540A\u9500\u540D\u5355 / 2FA / \u5BC6\u7801\u91CD\u7F6E / OIDC state / OAuth code / passkey\uFF09",
    role: "session",
    prefix: "session:",
    purge: true,
    // ⚠️ 清理这一类的**副作用**：正在进行的登录流程（OIDC 回跳、OAuth
    // 授权码兑换、2FA 挑战）会失效，用户需要重新发起。这是可接受的：
    // 清缓存是运维动作，不是高频操作；而留着它们意味着「清不干净」。
    warm: async () => true
  },
  {
    id: "upload",
    label: "\u4E0A\u4F20 / \u6253\u5305 / WebDAV \u9501 / WOPI \u4F1A\u8BDD",
    role: "upload",
    prefix: "upload",
    purge: true,
    // ⚠️ 同理：清理会中断**正在进行中**的上传。已经上传完的实体不受影响
    // （实体信息在数据库里），只是分片会话需要重来。
    // 前缀用 `upload` 而不是 `upload:` 是为了同时覆盖 `upload_xxx` 这类
    // 下划线命名的历史键。
    warm: async () => true
  },
  {
    id: "cred",
    label: "\u5916\u90E8\u670D\u52A1\u51ED\u636E\u4E0E\u5143\u6570\u636E\u7F13\u5B58\uFF08OneDrive token / OIDC discovery\uFF09",
    role: "cred",
    prefix: "",
    purge: true,
    // 这个 namespace 里**只有**缓存（凭据按需重新拉取），整块清空是安全的。
    // 清掉后下一次用到时会自动重新获取（多一次外部请求而已）。
    warm: async () => true
  },
  {
    id: "flag",
    label: "\u81EA\u4E3E / \u8FC1\u79FB\u6807\u8BB0\uFF08\u63A7\u5236\u9762\uFF0C**\u6C38\u4E0D\u6E05\u7406**\uFF09",
    role: "flag",
    prefix: "bootstrap:",
    // ★ 最关键的一条：purge=false。清掉自举标记会让每次冷启动重放
    // provision + ensureSettings，把免费档 Neon 打出限流。见文件头注释。
    purge: false,
    warm: async () => true
  }
];
function purgeableEntries() {
  return CACHE_ENTRIES.filter((e) => e.purge);
}
function cacheEntry(id) {
  return CACHE_ENTRIES.find((e) => e.id === id);
}

// src/services/cacheWarmer.ts
var LIST_PAGE = 1e3;
var WORKER_PURGE_BUDGET = 20;
async function purgeEntry(env, entry, budget = WORKER_PURGE_BUDGET) {
  const result = {
    id: entry.id,
    label: entry.label,
    role: entry.role,
    deleted: 0,
    truncated: false
  };
  let ns;
  try {
    ns = kvFor(env, entry.role);
  } catch {
    result.error = `\u89D2\u8272 ${entry.role} \u672A\u7ED1\u5B9A`;
    return result;
  }
  try {
    let cursor;
    while (result.deleted < budget) {
      const listed = await ns.list({
        prefix: entry.prefix,
        limit: Math.min(LIST_PAGE, budget - result.deleted),
        ...cursor ? { cursor } : {}
      });
      for (const k of listed.keys) {
        await ns.delete(k.name);
        result.deleted++;
        if (result.deleted >= budget) break;
      }
      if (listed.list_complete) {
        cursor = void 0;
        break;
      }
      cursor = listed.cursor;
      if (!cursor) break;
    }
    result.truncated = result.deleted >= budget;
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e);
  }
  return result;
}
async function purgeAllCaches(env) {
  const out = [];
  let budget = WORKER_PURGE_BUDGET;
  for (const entry of purgeableEntries()) {
    if (budget <= 0) {
      out.push({
        id: entry.id,
        label: entry.label,
        role: entry.role,
        deleted: 0,
        truncated: true,
        error: "subrequest \u9884\u7B97\u5DF2\u7528\u5C3D"
      });
      continue;
    }
    const r = await purgeEntry(env, entry, budget);
    budget -= r.deleted;
    out.push(r);
  }
  return out;
}
async function warmAllCaches(env) {
  const out = [];
  for (const entry of CACHE_ENTRIES) {
    if (!entry.warm) continue;
    let ok = false;
    try {
      ok = await entry.warm(env);
    } catch (e) {
      console.error(`cache warm failed: ${entry.id}`, e instanceof Error ? e.message : String(e));
      ok = false;
    }
    out.push({ id: entry.id, ok });
  }
  return out;
}

// .tmpbuild/cachepurge-EBvsPz/entry.ts
init_kvRouter();
export {
  CACHE_ENTRIES,
  cacheEntry,
  defaultKv,
  defaultKvBundle,
  kvFor,
  listKvBindings,
  purgeAllCaches,
  purgeEntry,
  purgeableEntries,
  warmAllCaches
};
/*! Bundled license information:

@neondatabase/serverless/index.mjs:
  (*! Bundled license information:
  
  ieee754/index.js:
    (*! ieee754. BSD-3-Clause License. Feross Aboukhadijeh <https://feross.org/opensource> *)
  
  buffer/index.js:
    (*!
     * The buffer module from node.js, for the browser.
     *
     * @author   Feross Aboukhadijeh <https://feross.org>
     * @license  MIT
     *)
  *)
*/
