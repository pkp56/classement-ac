'use strict';
// Zones de cut du jeu : surfaces physiques du circuit vues du dessus.
// Assetto Corsa n'a pas de lignes de cut. Il invalide le tour quand trop de roues
// touchent une surface IS_VALID_TRACK=0 (surfaces.ini). La forme des surfaces est
// dans les .kn5 du circuit : maillages physiques nommés « 1ROAD… », « 1GRASS… ».
// La vraie piste est la bande entre les bords de la ligne AI (fast_lane.ai) : au-delà,
// une surface valable est un raccourci toléré par le jeu.
// Le résultat est une image PNG (gris = piste, vert = toléré, rouge = non toléré) calculée dans un
// fil séparé, pour ne pas bloquer le site, puis gardée sur disque.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { readSurfaces } = require('../lib/drive-circuits');

const VERSION = 2, MARGIN_M = 40, MAX_PIXELS = 10e6, MIN_STEP_M = 0.25;
const KN5_NAME = /^[A-Za-z0-9 _.()+-]{1,120}\.kn5$/i;
const VALID = 1, INVALID = 2, TRACK = 3;
// Surfaces d'origine du jeu, quand surfaces.ini du circuit ne les redéfinit pas.
const DEFAULTS = { ROAD: true, KERB: true, PIT: true, CONCRETE: true, GRASS: false, SAND: false };

// ── Lecture d'un .kn5 ────────────────────────────────────────────────────────
/** Lecture par morceaux : les textures (des centaines de Mo) sont sautées. */
class Reader {
  constructor(file) { this.fd = fs.openSync(file, 'r'); this.size = fs.fstatSync(this.fd).size; this.pos = 0; this.buf = Buffer.alloc(0); this.at = 0; }
  close() { fs.closeSync(this.fd); }
  bytes(n) {
    if (!(n >= 0) || this.pos + n > this.size) throw new Error('kn5 tronqué');
    if (this.pos < this.at || this.pos + n > this.at + this.buf.length) {
      const want = Math.min(this.size - this.pos, Math.max(n, 1 << 18)), next = Buffer.allocUnsafe(want);
      let got = 0;
      while (got < want) { const r = fs.readSync(this.fd, next, got, want - got, this.pos + got); if (!r) throw new Error('kn5 tronqué'); got += r; }
      this.buf = next; this.at = this.pos;
    }
    const o = this.pos - this.at;
    this.pos += n;
    return this.buf.subarray(o, o + n);
  }
  skip(n) { if (!(n >= 0) || this.pos + n > this.size) throw new Error('kn5 tronqué'); this.pos += n; }
  u32() { return this.bytes(4).readUInt32LE(0); }
  text() { const n = this.u32(); if (n > 4096) throw new Error('kn5 illisible'); return this.bytes(n).toString('utf8'); }
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function multiply(a, b) {
  const out = new Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + a[r * 4 + 3] * b[12 + c];
  return out;
}

/** Appelle onMesh(nom, positions monde Float64Array, indices) pour chaque maillage voulu. */
function readKn5(file, matrix, wanted, onMesh) {
  const r = new Reader(file);
  try {
    if (r.bytes(6).toString('latin1') !== 'sc6969') throw new Error('kn5 illisible');
    const version = r.u32();
    if (version > 5) r.skip(4);
    for (let n = r.u32(); n > 0; n--) { r.skip(4); r.text(); r.skip(r.u32()); }
    for (let n = r.u32(); n > 0; n--) {
      r.text(); r.text(); r.skip(version > 4 ? 6 : 2);
      for (let k = r.u32(); k > 0; k--) { r.text(); r.skip(40); }
      for (let k = r.u32(); k > 0; k--) { r.text(); r.skip(4); r.text(); }
    }
    const node = (parent, depth) => {
      if (depth > 200) throw new Error('kn5 illisible');
      const type = r.u32(), name = r.text(), children = r.u32();
      r.skip(1);
      let m = parent;
      if (type === 1) {
        const b = r.bytes(64);
        m = multiply(Array.from({ length: 16 }, (_, i) => b.readFloatLE(i * 4)), parent);
      } else if (type === 2) {
        r.skip(3);
        const nv = r.u32(), keep = wanted(name);
        let pos = null;
        if (keep) {
          const b = r.bytes(nv * 44);
          pos = new Float64Array(nv * 3);
          for (let i = 0; i < nv; i++) {
            const x = b.readFloatLE(i * 44), y = b.readFloatLE(i * 44 + 4), z = b.readFloatLE(i * 44 + 8);
            for (let c = 0; c < 3; c++) pos[i * 3 + c] = x * m[c] + y * m[4 + c] + z * m[8 + c] + m[12 + c];
          }
        } else r.skip(nv * 44);
        const ni = r.u32();
        if (keep) {
          const b = r.bytes(ni * 2), idx = new Uint16Array(ni);
          for (let i = 0; i < ni; i++) idx[i] = b.readUInt16LE(i * 2);
          onMesh(name, pos, idx);
        } else r.skip(ni * 2);
        r.skip(33);
      } else if (type === 3) {
        // Maillage animé : jamais une surface de piste.
        r.skip(3);
        for (let k = r.u32(); k > 0; k--) { r.text(); r.skip(64); }
        r.skip(r.u32() * 76); r.skip(r.u32() * 2); r.skip(16);
      } else throw new Error('kn5 illisible');
      for (let i = 0; i < children; i++) node(m, depth + 1);
    };
    node(matrix, 0);
  } finally { r.close(); }
}

// ── Surfaces ─────────────────────────────────────────────────────────────────
/**
 * « 1ROAD_12 » → VALID, INVALID, ou 0 (mur, décor, surface inconnue).
 * Sans bords connus (roadIsTrack), la surface ROAD tient lieu de piste.
 */
function surfaceClassifier(iniText, roadIsTrack = false) {
  const keys = new Map(Object.entries(DEFAULTS));
  for (const s of iniText ? readSurfaces(iniText) : []) keys.set(s.key, s.valid);
  const sorted = [...keys].sort((a, b) => b[0].length - a[0].length);
  return name => {
    const m = /^\d+(.+)$/.exec(name);
    if (!m) return 0;
    const hit = sorted.find(([k]) => m[1].toUpperCase().startsWith(k));
    if (!hit) return 0;
    return !hit[1] ? INVALID : roadIsTrack && hit[0] === 'ROAD' ? TRACK : VALID;
  };
}

/** Fichiers 3D du tracé : [{ file, matrix }]. */
function listModels(base, track, layout) {
  const ini = [layout ? 'models_' + layout + '.ini' : 'models.ini'].map(f => path.join(base, f)).find(f => fs.existsSync(f));
  if (!ini) return [{ file: path.join(base, track + '.kn5'), matrix: IDENTITY }].filter(m => fs.existsSync(m.file));
  const out = [];
  for (const block of fs.readFileSync(ini, 'utf8').split(/^\s*\[/m).slice(1)) {
    const v = k => ((new RegExp('^\\s*' + k + '\\s*=([^\\r\\n;]*)', 'mi').exec(block) || [])[1] || '').trim();
    const name = v('FILE'), nums = k => (v(k) || '0,0,0').split(',').map(Number);
    const pos = nums('POSITION'), rot = nums('ROTATION');
    // Un modèle tourné est un décor (avion, dirigeable), pas la piste.
    if (!KN5_NAME.test(name) || rot.some(a => a !== 0) || pos.length !== 3 || !pos.every(Number.isFinite)) continue;
    const file = path.join(base, name);
    if (fs.existsSync(file)) out.push({ file, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...pos, 1] });
  }
  return out;
}

/** Appelle hit(indice, u, v) pour chaque point de l'image dans le triangle abc. */
function fillTriangle({ w, h }, ax, az, bx, bz, cx, cz, hit) {
  const det = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
  if (!det || !Number.isFinite(det)) return;
  const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5)), x1 = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
  const z0 = Math.max(0, Math.ceil(Math.min(az, bz, cz) - 0.5)), z1 = Math.min(h - 1, Math.floor(Math.max(az, bz, cz) - 0.5));
  for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
    const px = x + 0.5 - ax, pz = z + 0.5 - az;
    const u = (px * (cz - az) - (cx - ax) * pz) / det, v = ((bx - ax) * pz - px * (bz - az)) / det;
    if (u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9) hit(z * w + x, u, v);
  }
}

/** Vue du dessus : la surface la plus haute gagne, comme sous une roue. */
function rasterize(bounds, eachMesh) {
  const width = bounds.x1 - bounds.x0, height = bounds.z1 - bounds.z0;
  const step = Math.max(MIN_STEP_M, Math.sqrt(width * height / MAX_PIXELS));
  const w = Math.ceil(width / step), h = Math.ceil(height / step);
  const cls = new Uint8Array(w * h), top = new Float32Array(w * h).fill(-Infinity);
  let count = 0;
  eachMesh((kind, pos, idx) => {
    for (let t = 0; t + 2 < idx.length; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
      const ax = (pos[a] - bounds.x0) / step, az = (pos[a + 2] - bounds.z0) / step;
      const bx = (pos[b] - bounds.x0) / step, bz = (pos[b + 2] - bounds.z0) / step;
      const cx = (pos[c] - bounds.x0) / step, cz = (pos[c + 2] - bounds.z0) / step;
      fillTriangle({ w, h }, ax, az, bx, bz, cx, cz, (i, u, v) => {
        const y = pos[a + 1] + u * (pos[b + 1] - pos[a + 1]) + v * (pos[c + 1] - pos[a + 1]);
        if (y > top[i]) { if (!cls[i]) count++; top[i] = y; cls[i] = kind; }
      });
    }
  });
  return { x: bounds.x0, z: bounds.z0, w, h, step, cls, count };
}

/** Surface valable entre les deux bords de piste = vraie piste. */
function markTrack(img, left, right) {
  const p = q => [(q[0] - img.x) / img.step, (q[1] - img.z) / img.step];
  const mark = i => { if (img.cls[i] === VALID) img.cls[i] = TRACK; };
  for (let i = 0; i < left.length; i++) {
    const j = (i + 1) % left.length, a = p(left[i]), b = p(right[i]), c = p(left[j]), d = p(right[j]);
    fillTriangle(img, ...a, ...b, ...c, mark); fillTriangle(img, ...b, ...d, ...c, mark);
  }
}

// ── PNG à palette ────────────────────────────────────────────────────────────
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8);
  let c = 0xffffffff;
  for (const b of body) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}
function encodePng({ w, h, cls }) {
  // 2 bits par point : 0 transparent, 1 toléré (vert), 2 non toléré (rouge clair), 3 piste (gris).
  const row = Math.ceil(w / 4) + 1, raw = Buffer.alloc(row * h);
  for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) raw[z * row + 1 + (x >> 2)] |= cls[z * w + x] << (6 - 2 * (x & 3));
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 2; head[9] = 3;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
    chunk('PLTE', Buffer.from([0, 0, 0, 104, 178, 92, 236, 160, 146, 150, 147, 140])), chunk('tRNS', Buffer.from([0, 255, 255, 255])),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

function buildSurfaces({ models, surfacesText, bounds, left = [], right = [] }) {
  const edges = left.length > 2 && left.length === right.length;
  const classify = surfaceClassifier(surfacesText, !edges);
  const seen = new Set();
  const img = rasterize(bounds, draw => {
    for (const { file, matrix } of models) {
      // Un fichier protégé ou abîmé n'empêche pas de lire les autres.
      try { readKn5(file, matrix, n => classify(n) > 0, (name, pos, idx) => { const k = classify(name); seen.add(k); draw(k, pos, idx); }); }
      catch (_) { /* fichier suivant */ }
    }
  });
  // Sans surface valable, l'image n'apprendrait rien de fiable.
  if (!img.count || !(seen.has(VALID) || seen.has(TRACK))) return null;
  if (edges) markTrack(img, left, right);
  return { x: img.x, z: img.z, width: img.w * img.step, height: img.h * img.step, step: img.step, hasInvalid: seen.has(INVALID), png: encodePng(img) };
}

// ── Accès depuis le site ─────────────────────────────────────────────────────
const running = new Map();
function inWorker(data) {
  return new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { cutSurfaces: data } });
    w.once('message', resolve); w.once('error', reject);
    w.once('exit', code => reject(new Error('Lecture des surfaces interrompue (' + code + ').')));
  });
}

/**
 * Image des surfaces d'un tracé, ou null si ses fichiers 3D ne le permettent pas.
 * `base` = dossier du circuit, `line` = ligne AI, `left` et `right` = bords, trouvés par loadCutMap.
 */
async function loadSurfaces({ base, track, layout, line, left = [], right = [], cacheDir }) {
  const models = listModels(base, track, layout);
  if (!models.length) return null;
  const surfacesFile = [path.join(base, layout || '', 'data', 'surfaces.ini'), path.join(base, 'data', 'surfaces.ini')].find(f => fs.existsSync(f));
  const surfacesText = surfacesFile ? await fs.promises.readFile(surfacesFile, 'utf8') : '';
  const xs = line.map(p => p[0]), zs = line.map(p => p[1]);
  const bounds = { x0: Math.floor(Math.min(...xs) - MARGIN_M), x1: Math.ceil(Math.max(...xs) + MARGIN_M), z0: Math.floor(Math.min(...zs) - MARGIN_M), z1: Math.ceil(Math.max(...zs) + MARGIN_M) };
  // Un fichier 3D ou des surfaces changés donnent une autre empreinte, donc un nouveau calcul.
  const stamp = models.map(m => { const st = fs.statSync(m.file); return [m.file, st.size, st.mtimeMs, m.matrix]; });
  const key = crypto.createHash('sha256').update(JSON.stringify([VERSION, stamp, surfacesText, bounds, left, right])).digest('hex').slice(0, 24);
  const file = path.join(cacheDir, key + '.json');
  try { return JSON.parse(await fs.promises.readFile(file, 'utf8')).surfaces; } catch (_) { /* pas encore calculé */ }
  if (!running.has(key)) {
    running.set(key, (async () => {
      const out = await inWorker({ models, surfacesText, bounds, left, right });
      const surfaces = out && { ...out, png: Buffer.from(out.png).toString('base64') };
      await fs.promises.mkdir(cacheDir, { recursive: true });
      const tmp = file + '.' + crypto.randomUUID() + '.tmp';
      await fs.promises.writeFile(tmp, JSON.stringify({ track, layout, surfaces }));
      await fs.promises.rename(tmp, file);
      return surfaces;
    })().finally(() => running.delete(key)));
  }
  return running.get(key);
}

if (!isMainThread && workerData && workerData.cutSurfaces) parentPort.postMessage(buildSurfaces(workerData.cutSurfaces));

module.exports = { loadSurfaces, buildSurfaces, surfaceClassifier, listModels };
