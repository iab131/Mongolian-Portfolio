import * as THREE from "three";

// Shared procedural textures: geometric key/meander ornament bands and felt.
// Purely geometric patterns (no script). Cached per argument set.

const cache = new Map<string, THREE.CanvasTexture>();

function finish(canvas: HTMLCanvasElement, repeatX = 1, repeatY = 1) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeatX, repeatY);
  t.anisotropy = 4;
  return t;
}

/** Draws one cell of a square key (meander) motif into a w×h box. */
function keyCell(g: CanvasRenderingContext2D, x: number, y: number, s: number, lw: number) {
  // A spiral-ish Greek-key step: out, up, in, down, in.
  const u = s / 5;
  g.beginPath();
  g.moveTo(x, y + s - u * 0.5);
  g.lineTo(x + s - u * 0.5, y + s - u * 0.5);
  g.lineTo(x + s - u * 0.5, y + u * 0.5);
  g.lineTo(x + u * 1.5, y + u * 0.5);
  g.lineTo(x + u * 1.5, y + u * 3.5);
  g.lineTo(x + u * 3.5, y + u * 3.5);
  g.lineTo(x + u * 3.5, y + u * 2);
  g.lineWidth = lw;
  g.lineJoin = "miter";
  g.lineCap = "square";
  g.stroke();
}

/**
 * Horizontal ornament band: a key pattern in `fg` on `bg`, with border rules.
 * The texture tiles horizontally; one tile = one motif.
 */
export function ornamentBand(fg: string, bg: string, repeatX = 1): THREE.CanvasTexture {
  const key = `band:${fg}:${bg}`;
  let base = cache.get(key);
  if (!base) {
    const c = document.createElement("canvas");
    c.width = 128;
    c.height = 128;
    const g = c.getContext("2d")!;
    g.fillStyle = bg;
    g.fillRect(0, 0, 128, 128);
    g.strokeStyle = fg;
    g.fillStyle = fg;
    g.fillRect(0, 6, 128, 8);
    g.fillRect(0, 114, 128, 8);
    keyCell(g, 14, 24, 80, 10);
    // small diamond between motifs
    g.beginPath();
    g.moveTo(116, 54);
    g.lineTo(124, 64);
    g.lineTo(116, 74);
    g.lineTo(108, 64);
    g.closePath();
    g.fill();
    base = finish(c);
    cache.set(key, base);
  }
  const t = base.clone();
  t.repeat.set(repeatX, 1);
  t.needsUpdate = true;
  return t;
}

/** A square medallion: concentric diamonds and corner keys. For doors, chest fronts, rugs. */
export function medallion(fg: string, bg: string, accent: string): THREE.CanvasTexture {
  const key = `med:${fg}:${bg}:${accent}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = bg;
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = fg;
  g.lineWidth = 10;
  g.strokeRect(14, 14, 228, 228);
  g.lineWidth = 4;
  g.strokeRect(30, 30, 196, 196);
  for (const [r, col] of [
    [86, fg],
    [60, accent],
    [34, fg],
  ] as const) {
    g.fillStyle = col;
    g.beginPath();
    g.moveTo(128, 128 - r);
    g.lineTo(128 + r, 128);
    g.lineTo(128, 128 + r);
    g.lineTo(128 - r, 128);
    g.closePath();
    g.fill();
    g.fillStyle = bg;
    const i = r - 12;
    g.beginPath();
    g.moveTo(128, 128 - i);
    g.lineTo(128 + i, 128);
    g.lineTo(128, 128 + i);
    g.lineTo(128 - i, 128);
    g.closePath();
    g.fill();
  }
  g.strokeStyle = fg;
  for (const [x, y] of [
    [40, 40],
    [176, 40],
    [40, 176],
    [176, 176],
  ]) {
    keyCell(g, x, y, 40, 6);
  }
  const t = finish(c);
  cache.set(key, t);
  return t;
}

/** Soft felt / canvas grain, tiles. Multiply with a base colour. */
export function feltTexture(): THREE.CanvasTexture {
  const hit = cache.get("felt");
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const img = g.createImageData(128, 128);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 128 * 128; i++) {
    const v = 226 + rnd() * 29;
    img.data.set([v, v, v - 4, 255], i * 4);
  }
  g.putImageData(img, 0, 0);
  // faint horizontal fibres
  g.globalAlpha = 0.08;
  g.strokeStyle = "#7a6a50";
  for (let y = 0; y < 128; y += 3 + Math.floor(rnd() * 4)) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(128, y + rnd() * 2);
    g.stroke();
  }
  const t = finish(c);
  cache.set("felt", t);
  return t;
}

// ───────────────────────── Outdoor cover + door textures ─────────────────────────

/** Small seeded value-noise field, tileable over `period` cells. */
function valueNoise(seed: number, period: number) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const grid = Array.from({ length: period * period }, rnd);
  const at = (x: number, y: number) => grid[(((y % period) + period) % period) * period + (((x % period) + period) % period)];
  return (x: number, y: number) => {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const a = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * u;
    const b = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * u;
    return a + (b - a) * v;
  };
}

/**
 * Weathered canvas over felt, the outer cover of a ger. Greyscale-ish (multiply with a base colour):
 * soft mottling, a fine weave, faint vertical rain stains, and one stitched panel seam per tile.
 * One tile is meant to span ~2.4 m.
 */
export function coverTexture(): THREE.CanvasTexture {
  const hit = cache.get("cover");
  if (hit) return hit;
  const N = 512;
  const c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d")!;
  const img = g.createImageData(N, N);
  const n1 = valueNoise(11, 8);
  const n2 = valueNoise(23, 32);
  const n3 = valueNoise(37, 128);
  const streak = valueNoise(51, 16);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const m = 0.55 * n1(u * 8, v * 8) + 0.3 * n2(u * 32, v * 32) + 0.15 * n3(u * 128, v * 128);
      // vertical rain stains: a function of u, broken up by the mottling
      const st = Math.max(0, streak(u * 16, 0.5) - 0.55) * 0.3 * n1(u * 8 + 3, v * 8);
      const val = 0.95 + (m - 0.5) * 0.1 - st * 0.6;
      const i = (y * N + x) * 4;
      img.data[i] = 255 * Math.min(1, val);
      img.data[i + 1] = 255 * Math.min(1, val * 0.992);
      img.data[i + 2] = 255 * Math.min(1, val * 0.965);
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  // A panel seam: a folded double line with stitches, near the tile edge so it repeats as panels.
  g.fillStyle = "rgba(90,78,60,0.16)";
  g.fillRect(6, 0, 3, N);
  g.fillStyle = "rgba(255,255,255,0.18)";
  g.fillRect(9, 0, 2, N);
  g.fillStyle = "rgba(80,68,52,0.28)";
  for (let y = 0; y < N; y += 9) g.fillRect(14, y, 1, 5);
  const t = finish(c);
  cache.set("cover", t);
  return t;
}

/** Diagonal twist for rope, tiles along u. */
export function ropeTexture(): THREE.CanvasTexture {
  const hit = cache.get("rope");
  if (hit) return hit;
  const c = document.createElement("canvas");
  c.width = 32;
  c.height = 32;
  const g = c.getContext("2d")!;
  g.fillStyle = "#c9b48e";
  g.fillRect(0, 0, 32, 32);
  g.strokeStyle = "rgba(70,50,30,0.55)";
  g.lineWidth = 5;
  for (let k = -32; k < 64; k += 16) {
    g.beginPath();
    g.moveTo(k, 0);
    g.lineTo(k + 32, 32);
    g.stroke();
  }
  g.strokeStyle = "rgba(255,245,220,0.35)";
  g.lineWidth = 2;
  for (let k = -32; k < 64; k += 16) {
    g.beginPath();
    g.moveTo(k + 6, 0);
    g.lineTo(k + 38, 32);
    g.stroke();
  }
  const t = finish(c);
  cache.set("rope", t);
  return t;
}

/**
 * Painted ger door (two leaves): sun-faded orange paint over wood grain, a gold frame rule,
 * key bands top and bottom, and a lozenge medallion on each leaf in the ger's accent. Wear at the base.
 * Aspect 1:1.6 (w:h).
 */
export function doorTexture(accent: string): THREE.CanvasTexture {
  const key = `door:${accent}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const W = 320;
  const H = 512;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!;
  const gold = "#e2b44a";
  // paint with grain
  g.fillStyle = "#c4561f";
  g.fillRect(0, 0, W, H);
  const grain = valueNoise(5, 64);
  const img = g.getImageData(0, 0, W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const k = (grain(x / 40, y / 3) - 0.5) * 0.14 + (grain(x / 7 + 9, y / 60) - 0.5) * 0.08;
      const i = (y * W + x) * 4;
      for (let ch = 0; ch < 3; ch++) img.data[i + ch] *= 1 + k;
    }
  }
  g.putImageData(img, 0, 0);
  // outer gold rule and the centre seam between the leaves
  g.strokeStyle = gold;
  g.lineWidth = 8;
  g.strokeRect(10, 10, W - 20, H - 20);
  g.fillStyle = "rgba(40,14,4,0.75)";
  g.fillRect(W / 2 - 2, 14, 4, H - 28);
  // key bands top and bottom
  const band = (y: number) => {
    g.fillStyle = accent;
    g.fillRect(22, y, W - 44, 56);
    g.strokeStyle = gold;
    g.lineWidth = 3;
    g.strokeRect(22, y, W - 44, 56);
    for (let x = 30; x < W - 70; x += 46) keyCell(g, x, y + 8, 40, 5);
  };
  band(24);
  band(H - 82);
  // a leaf panel with a lozenge medallion
  const leaf = (x0: number) => {
    const w = W / 2 - 34;
    const y0 = 96;
    const h = H - 96 - 96;
    g.strokeStyle = gold;
    g.lineWidth = 4;
    g.strokeRect(x0, y0, w, h);
    const cx = x0 + w / 2;
    const cy = y0 + h / 2;
    for (const [r, col] of [
      [w * 0.46, gold],
      [w * 0.36, accent],
      [w * 0.22, gold],
      [w * 0.12, "#c4561f"],
    ] as const) {
      g.fillStyle = col;
      g.beginPath();
      g.moveTo(cx, cy - r * 1.6);
      g.lineTo(cx + r, cy);
      g.lineTo(cx, cy + r * 1.6);
      g.lineTo(cx - r, cy);
      g.closePath();
      g.fill();
    }
    // small corner curls
    g.strokeStyle = gold;
    g.lineWidth = 3;
    for (const [px, py, sx, sy] of [
      [x0 + 8, y0 + 8, 1, 1],
      [x0 + w - 8, y0 + 8, -1, 1],
      [x0 + 8, y0 + h - 8, 1, -1],
      [x0 + w - 8, y0 + h - 8, -1, -1],
    ]) {
      g.beginPath();
      g.moveTo(px, py + sy * 22);
      g.lineTo(px, py);
      g.lineTo(px + sx * 22, py);
      g.lineTo(px + sx * 22, py + sy * 10);
      g.lineTo(px + sx * 10, py + sy * 10);
      g.stroke();
    }
  };
  leaf(22);
  leaf(W / 2 + 12);
  // ~15 % dusty brown over everything: old paint, not fresh enamel
  g.fillStyle = "rgba(120,96,70,0.15)";
  g.fillRect(0, 0, W, H);
  // sun fade at the top; the lower third bleached and dulled by dust kicked up from the ground
  const fade = g.createLinearGradient(0, 0, 0, H);
  fade.addColorStop(0, "rgba(255,236,200,0.10)");
  fade.addColorStop(0.62, "rgba(0,0,0,0)");
  fade.addColorStop(0.67, "rgba(200,180,150,0.12)");
  fade.addColorStop(1, "rgba(150,125,95,0.42)");
  g.fillStyle = fade;
  g.fillRect(0, 0, W, H);
  let s = 3;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  g.fillStyle = "rgba(235,215,180,0.35)";
  for (let i = 0; i < 60; i++) {
    const y = H - Math.pow(rnd(), 2) * 200;
    g.fillRect(rnd() * W, y, 1 + rnd() * 4, 1 + rnd() * 2);
  }
  const t = finish(c);
  cache.set(key, t);
  return t;
}
