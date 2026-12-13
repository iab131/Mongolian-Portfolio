import * as THREE from "three";

// Geometry helpers for the horse and rider: smooth lofted bodies, live tubes and sheets for hair
// and reins, and a small verlet chain for secondary motion. No primitives show; everything is
// a loft of elliptical cross-sections, so normals are smooth and silhouettes read as sculpted.

export type V3 = [number, number, number];
/** One cross-section: centre, half-width (rx), half-height above (ru) and below (rd) the path. */
export type Sec = { c: V3; rx: number; ru: number; rd?: number };

export type LoftOpts = {
  segs?: number;
  /** Samples per section span. */
  steps?: number;
  /** Section index range to build (floats allowed). */
  from?: number;
  to?: number;
  /** Open arc [a0, a1] in radians (π/2 = "up" side). Omit for a closed ring with caps. */
  arc?: [number, number];
  grow?: number;
  /** Side reference axis; the "up" side is side × tangent. */
  side?: V3;
  paint?: (p: THREE.Vector3, up: number, f: number, side: number) => THREE.Color;
  /** Skin weights at section index f: [boneA, boneB, weightB]. */
  skin?: (f: number) => [number, number, number];
  /** Radial multiplier at section index f and angle (cos, sin): muscles, hollows. */
  shape?: (f: number, ca: number, sa: number) => number;
};

const cr = (p0: number, p1: number, p2: number, p3: number, t: number) =>
  0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);

/** Catmull-Rom sample of the section list at float index f. */
export function secAt(secs: Sec[], f: number) {
  const n = secs.length;
  const i = Math.min(n - 2, Math.max(0, Math.floor(f)));
  const t = f - i;
  const g = (k: number) => secs[Math.min(n - 1, Math.max(0, k))];
  const [a, b, c, d] = [g(i - 1), g(i), g(i + 1), g(i + 2)];
  const s = (fn: (x: Sec) => number) => cr(fn(a), fn(b), fn(c), fn(d), t);
  return {
    c: new THREE.Vector3(s((x) => x.c[0]), s((x) => x.c[1]), s((x) => x.c[2])),
    rx: s((x) => x.rx),
    ru: s((x) => x.ru),
    rd: s((x) => x.rd ?? x.ru),
  };
}

const _t = new THREE.Vector3();
const _u = new THREE.Vector3();
const _x = new THREE.Vector3();
const _p = new THREE.Vector3();

export function loft(secs: Sec[], o: LoftOpts = {}) {
  const segs = o.segs ?? 18;
  const from = o.from ?? 0;
  const to = o.to ?? secs.length - 1;
  const rings = Math.max(2, Math.round((to - from) * (o.steps ?? 6)) + 1);
  const closed = !o.arc;
  const cols = closed ? segs : segs + 1;
  const grow = o.grow ?? 0;
  const side = new THREE.Vector3(...(o.side ?? [1, 0, 0]));
  const pos: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];
  const skI: number[] = [];
  const skW: number[] = [];
  const centers: THREE.Vector3[] = [];
  for (let r = 0; r < rings; r++) {
    const f = from + ((to - from) * r) / (rings - 1);
    const s = secAt(secs, f);
    const e = 0.02;
    _t.copy(secAt(secs, Math.min(to + 1, f + e)).c).sub(secAt(secs, Math.max(from - 1, f - e)).c).normalize();
    _u.crossVectors(side, _t).normalize();
    _x.crossVectors(_t, _u).normalize();
    centers.push(s.c);
    for (let j = 0; j < cols; j++) {
      const a = closed ? (j / segs) * Math.PI * 2 : o.arc![0] + ((o.arc![1] - o.arc![0]) * j) / segs;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const m = o.shape ? o.shape(f, ca, sa) : 1;
      const ry = ((sa > 0 ? s.ru : s.rd) + grow) * m;
      _p.copy(s.c).addScaledVector(_x, (s.rx + grow) * m * ca).addScaledVector(_u, ry * sa);
      pos.push(_p.x, _p.y, _p.z);
      uv.push((r / (rings - 1)), j / segs);
      if (o.paint) {
        const c = o.paint(_p, sa, f, ca);
        col.push(c.r, c.g, c.b);
      }
      if (o.skin) {
        const [a0, a1, w] = o.skin(f);
        skI.push(a0, a1, 0, 0);
        skW.push(1 - w, w, 0, 0);
      }
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < rings - 1; r++) {
    for (let j = 0; j < (closed ? segs : segs); j++) {
      const j1 = closed ? (j + 1) % segs : j + 1;
      const a = r * cols + j;
      const b = (r + 1) * cols + j;
      const c = (r + 1) * cols + j1;
      const d = r * cols + j1;
      idx.push(a, b, d, b, c, d);
    }
  }
  if (closed) {
    // Pole caps at both ends.
    for (const [ring, end] of [
      [0, true],
      [rings - 1, false],
    ] as const) {
      const ci = pos.length / 3;
      const c = centers[ring];
      pos.push(c.x, c.y, c.z);
      uv.push(end ? 0 : 1, 0.5);
      if (o.paint) {
        const k = ring * cols;
        col.push(col[k * 3], col[k * 3 + 1], col[k * 3 + 2]);
      }
      if (o.skin) {
        skI.push(...skI.slice(ring * cols * 4, ring * cols * 4 + 4));
        skW.push(...skW.slice(ring * cols * 4, ring * cols * 4 + 4));
      }
      for (let j = 0; j < segs; j++) {
        const a = ring * cols + j;
        const b = ring * cols + ((j + 1) % segs);
        if (end) idx.push(ci, a, b);
        else idx.push(ci, b, a);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  if (o.paint) g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  if (o.skin) {
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skI, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skW, 4));
  }
  g.setIndex(idx);
  // Make faces point outward whatever the path direction.
  const P = g.attributes.position;
  const A = new THREE.Vector3().fromBufferAttribute(P, idx[0]);
  const B = new THREE.Vector3().fromBufferAttribute(P, idx[1]);
  const C = new THREE.Vector3().fromBufferAttribute(P, idx[2]);
  const n = B.clone().sub(A).cross(C.clone().sub(A));
  const out = A.clone().sub(centers[0]);
  if (n.dot(out) < 0) {
    const ix = g.index!.array as Uint16Array | Uint32Array;
    for (let i = 0; i < ix.length; i += 3) [ix[i + 1], ix[i + 2]] = [ix[i + 2], ix[i + 1]];
  }
  g.computeVertexNormals();
  return g;
}

/** A thin tube along points (straps, reins, trim). Constant radius. */
export function strap(points: V3[], r: number, opts: Omit<LoftOpts, "arc"> = {}) {
  const v = points.map((p) => new THREE.Vector3(...p));
  const curve = new THREE.CatmullRomCurve3(v);
  const n = Math.max(4, points.length * 4);
  const secs: Sec[] = curve.getPoints(n).map((p) => ({ c: [p.x, p.y, p.z], rx: r, ru: r }));
  return loft(secs, { segs: 6, steps: 1, side: opts.side ?? pickSide(v), ...opts });
}

function pickSide(v: THREE.Vector3[]) {
  const d = v[v.length - 1].clone().sub(v[0]).normalize();
  return Math.abs(d.x) > 0.8 ? ([0, 1, 0] as V3) : ([1, 0, 0] as V3);
}

/** Live tube rebuilt in place every frame (tail, reins). */
export class LiveTube {
  geo = new THREE.BufferGeometry();
  private n: number;
  private r: number;
  constructor(n: number, r: number, private rings = 1) {
    this.n = n;
    this.r = r;
    const verts = n * r * rings;
    this.geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const uv = new Float32Array(verts * 2);
    const idx: number[] = [];
    for (let k = 0; k < rings; k++) {
      const o = k * n * r;
      for (let i = 0; i < n; i++)
        for (let j = 0; j < r; j++) {
          uv[(o + i * r + j) * 2] = j / r;
          uv[(o + i * r + j) * 2 + 1] = i / (n - 1);
          if (i < n - 1) {
            const j1 = (j + 1) % r;
            const a = o + i * r + j;
            const b = o + (i + 1) * r + j;
            const c = o + (i + 1) * r + j1;
            const d = o + i * r + j1;
            idx.push(a, d, b, b, d, c);
          }
        }
    }
    this.geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    this.geo.setIndex(idx);
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 4);
  }
  /** Write tube `k` along pts with per-point radii [side, up]. */
  set(pts: THREE.Vector3[], radius: (i: number) => [number, number], k = 0, sideRef = new THREE.Vector3(1, 0, 0)) {
    const P = this.geo.attributes.position.array as Float32Array;
    const N = this.geo.attributes.normal.array as Float32Array;
    const { n, r } = this;
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(n - 1, i + 1)];
      _t.subVectors(b, a).normalize();
      _u.crossVectors(sideRef, _t);
      if (_u.lengthSq() < 1e-6) _u.set(0, 0, 1);
      _u.normalize();
      _x.crossVectors(_t, _u).normalize();
      const [rx, ry] = radius(i);
      for (let j = 0; j < r; j++) {
        const ang = (j / r) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const v = (k * n * r + i * r + j) * 3;
        P[v] = pts[i].x + _x.x * rx * ca + _u.x * ry * sa;
        P[v + 1] = pts[i].y + _x.y * rx * ca + _u.y * ry * sa;
        P[v + 2] = pts[i].z + _x.z * rx * ca + _u.z * ry * sa;
        const nx = ca / Math.max(rx, 1e-4);
        const ny = sa / Math.max(ry, 1e-4);
        const l = Math.hypot(nx, ny);
        N[v] = (_x.x * nx + _u.x * ny) / l;
        N[v + 1] = (_x.y * nx + _u.y * ny) / l;
        N[v + 2] = (_x.z * nx + _u.z * ny) / l;
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.normal.needsUpdate = true;
  }
}

/** Verlet chain in a moving frame. Node 0 (and optionally 1) are pinned by the caller. */
export class Chain {
  p: THREE.Vector3[];
  q: THREE.Vector3[];
  constructor(
    public n: number,
    public seg: number,
    start: THREE.Vector3,
    dir: THREE.Vector3,
  ) {
    this.p = Array.from({ length: n }, (_, i) => start.clone().addScaledVector(dir, i * seg));
    this.q = this.p.map((v) => v.clone());
  }
  reset(start: THREE.Vector3, dir: THREE.Vector3) {
    this.p.forEach((v, i) => v.copy(start).addScaledVector(dir, i * this.seg));
    this.q.forEach((v, i) => v.copy(this.p[i]));
  }
  /**
   * Step with acceleration `acc` (gravity + inertial), air velocity `air` and drag `k`.
   * `pinned` nodes keep the positions the caller wrote. `stiff` pulls each node toward the straight
   * continuation of the previous segment (bending stiffness).
   */
  step(dt: number, acc: THREE.Vector3, air: THREE.Vector3, k: number, pinned: number, stiff: number, damping = 0.985) {
    const { p, q } = this;
    for (let i = pinned; i < this.n; i++) {
      const v = _p.subVectors(p[i], q[i]);
      q[i].copy(p[i]);
      // drag toward the air velocity
      const ax = acc.x + (air.x - v.x / dt) * k;
      const ay = acc.y + (air.y - v.y / dt) * k;
      const az = acc.z + (air.z - v.z / dt) * k;
      p[i].addScaledVector(v, damping).add(_t.set(ax, ay, az).multiplyScalar(dt * dt));
    }
    for (let it = 0; it < 3; it++) {
      for (let i = Math.max(1, pinned); i < this.n; i++) {
        if (stiff > 0 && i >= 2) {
          _u.subVectors(p[i - 1], p[i - 2]).add(p[i - 1]);
          p[i].lerp(_u, stiff);
        }
        _x.subVectors(p[i], p[i - 1]);
        const d = _x.length() || 1e-6;
        p[i].copy(p[i - 1]).addScaledVector(_x, this.seg / d);
      }
    }
  }
}

/**
 * Hair strand texture: many fine strands on a transparent ground. u runs across a card, v from the
 * root (v = 0) to the tip (v = 1). Strands near the card edges are shorter and every strand thins
 * and fades toward its own tip, so a card ends in a soft, tapered brush instead of a cut edge.
 */
let strandTex: THREE.CanvasTexture | null = null;
export function strandTexture() {
  if (strandTex) return strandTex;
  const W = 128;
  const H = 256;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!;
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.lineCap = "round";
  // flipY puts canvas row H at v = 0 (the roots).
  // A dense under-coat near the roots so the bundle does not read as see-through strings.
  const under = g.createLinearGradient(0, H, 0, H * 0.35);
  under.addColorStop(0, "rgba(170,170,170,0.95)");
  under.addColorStop(1, "rgba(170,170,170,0)");
  g.fillStyle = under;
  g.fillRect(W * 0.12, 0, W * 0.76, H);
  for (let i = 0; i < 700; i++) {
    const u = rnd();
    const edge = Math.abs(u - 0.5) * 2;
    const len = H * (0.5 + 0.5 * rnd()) * (1 - 0.45 * edge * edge);
    const x0 = u * W;
    const drift = (rnd() - 0.5) * 10;
    const v = Math.floor(150 + rnd() * 105);
    const n = 12;
    for (let k = 0; k < n; k++) {
      const a = k / n;
      const b = (k + 1) / n;
      g.strokeStyle = `rgba(${v},${v},${v},${0.95 * (1 - Math.pow(a, 3))})`;
      g.lineWidth = (1.6 + rnd() * 1.0) * (1 - 0.7 * a);
      g.beginPath();
      g.moveTo(x0 + drift * a * a, H - len * a);
      g.lineTo(x0 + drift * b * b, H - len * b);
      g.stroke();
    }
  }
  strandTex = new THREE.CanvasTexture(c);
  strandTex.colorSpace = THREE.SRGBColorSpace;
  strandTex.wrapS = THREE.RepeatWrapping;
  strandTex.anisotropy = 4;
  return strandTex;
}

/**
 * Crossed hair cards along a live chain, rebuilt each frame (the tail). Each node gets `cards`
 * ribbons rotated evenly about the chain, so the bundle has volume from every side.
 */
export class HairCards {
  geo = new THREE.BufferGeometry();
  constructor(
    private n: number,
    private cards: number,
    root: THREE.Color,
    tip: THREE.Color,
  ) {
    const verts = n * cards * 2;
    this.geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const uv = new Float32Array(verts * 2);
    const color = new Float32Array(verts * 3);
    const idx: number[] = [];
    const cc = new THREE.Color();
    for (let k = 0; k < cards; k++)
      for (let i = 0; i < n; i++)
        for (let e = 0; e < 2; e++) {
          const v = (k * n + i) * 2 + e;
          uv[v * 2] = e * 0.5 + k * 0.27; // each card shows a different stretch of strands
          uv[v * 2 + 1] = i / (n - 1);
          cc.copy(root).lerp(tip, Math.pow(i / (n - 1), 1.5));
          color.set([cc.r, cc.g, cc.b], v * 3);
          if (i < n - 1 && e === 0) idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
        }
    this.geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    this.geo.setAttribute("color", new THREE.BufferAttribute(color, 3));
    this.geo.setIndex(idx);
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 4);
  }
  /** Lay the cards along pts with half-width w(i). */
  set(pts: THREE.Vector3[], w: (i: number) => number, sideRef = new THREE.Vector3(1, 0, 0)) {
    const P = this.geo.attributes.position.array as Float32Array;
    const N = this.geo.attributes.normal.array as Float32Array;
    const { n, cards } = this;
    for (let i = 0; i < n; i++) {
      _t.subVectors(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]).normalize();
      _u.crossVectors(sideRef, _t);
      if (_u.lengthSq() < 1e-6) _u.set(0, 0, 1);
      _u.normalize();
      _x.crossVectors(_t, _u).normalize();
      const hw = w(i);
      for (let k = 0; k < cards; k++) {
        const a = (k / cards) * Math.PI;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        // card across-direction d, card normal = t × d
        const dx = _x.x * ca + _u.x * sa;
        const dy = _x.y * ca + _u.y * sa;
        const dz = _x.z * ca + _u.z * sa;
        const nx = _t.y * dz - _t.z * dy;
        const ny = _t.z * dx - _t.x * dz;
        const nz = _t.x * dy - _t.y * dx;
        for (let e = 0; e < 2; e++) {
          const s = e ? hw : -hw;
          const v = ((k * n + i) * 2 + e) * 3;
          P[v] = pts[i].x + dx * s;
          P[v + 1] = pts[i].y + dy * s;
          P[v + 2] = pts[i].z + dz * s;
          N[v] = nx;
          N[v + 1] = ny;
          N[v + 2] = nz;
        }
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.normal.needsUpdate = true;
  }
}

export const col = (hex: string) => new THREE.Color(hex);
export const mix = (a: THREE.Color, b: THREE.Color, t: number) => a.clone().lerp(b, Math.min(1, Math.max(0, t)));
