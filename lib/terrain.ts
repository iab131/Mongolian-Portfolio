import { CAMP_HUB, GER_SITES, OVOO, OVOO_HILL, SPAWN, WORLD_RADIUS } from "./layout";

// One analytic height function, shared by mesh generation, CPU ground queries,
// and (via TERRAIN_GLSL) the grass vertex shader, so everything sits on the same surface.

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function rollingHills(x: number, z: number) {
  return (
    Math.sin(x * 0.031 + 0.4) * Math.cos(z * 0.027 - 0.8) * 2.4 +
    Math.sin((x + z) * 0.061 + 1.3) * 0.9 +
    Math.cos(x * 0.12 - z * 0.085) * 0.3
  );
}

/** Cosine-bell hill under the ovoo. */
function hill(x: number, z: number) {
  const d = Math.hypot(x - OVOO_HILL.x, z - OVOO_HILL.z) / OVOO_HILL.radius;
  return d < 1 ? OVOO_HILL.height * 0.5 * (1 + Math.cos(Math.PI * d)) : 0;
}

const base = (x: number, z: number) => rollingHills(x, z) + hill(x, z);

function mountains(x: number, z: number) {
  const r = Math.hypot(x, z);
  const a = Math.atan2(z, x);
  const ridge = 0.6 + 0.4 * Math.sin(a * 7 + 1) * Math.sin(a * 3 - 0.5) + 0.2 * Math.sin(a * 17);
  // Ridged detail so slopes break into spurs and gullies instead of smooth domes
  // Soft abs (sqrt(v² + e)) keeps the creases from turning into sawtooth facets on the mesh.
  // The second, finer crease is domain-warped so it doesn't read as parallel ripples.
  const sabs = (v: number, e: number) => Math.sqrt(v * v + e);
  const rug = 1 - sabs(Math.sin(x * 0.07 + Math.sin(z * 0.05) * 2.2) * Math.cos(z * 0.065 - x * 0.02), 0.03);
  const rug2 = 1 - sabs(Math.sin(x * 0.17 - z * 0.11 + 0.8 + Math.sin(z * 0.043) * 2.5 + Math.sin(x * 0.031) * 1.7), 0.04);
  const m = smoothstep(WORLD_RADIUS * 1.05, WORLD_RADIUS * 1.9, r);
  return m * (55 * ridge + 16 * rug * rug + 3 * rug2) - m * 8;
}

// Flat pads where things stand, so gers don't float or sink.
export const PADS = [
  ...GER_SITES.map((s) => ({ x: s.x, z: s.z, inner: s.radius + 2, outer: s.radius + 9 })),
  { x: OVOO.x, z: OVOO.z, inner: OVOO.radius + 1.5, outer: OVOO.radius + 6 },
  { x: SPAWN.x, z: SPAWN.z, inner: 2, outer: 8 },
].map((p) => ({ ...p, h: base(p.x, p.z) }));

// Worn tracks: spawn → camp hub → each ger door, and spawn → up the hill to the ovoo. [ax, az, bx, bz]
const ovooApproach = (() => {
  const dx = SPAWN.x - OVOO.x;
  const dz = SPAWN.z - OVOO.z;
  const d = Math.hypot(dx, dz);
  return [OVOO.x + (dx / d) * (OVOO.radius + 2), OVOO.z + (dz / d) * (OVOO.radius + 2)];
})();
// Each track bends: inner points are pushed sideways (metres, + is left of travel) so paths curve gently.
type Seg = [number, number, number, number];
function bend(ax: number, az: number, bx: number, bz: number, offsets: number[]): Seg[] {
  const len = Math.hypot(bx - ax, bz - az);
  const [nx, nz] = [-(bz - az) / len, (bx - ax) / len];
  const pts = [[ax, az]];
  offsets.forEach((o, i) => {
    const t = (i + 1) / (offsets.length + 1);
    pts.push([ax + (bx - ax) * t + nx * o, az + (bz - az) * t + nz * o]);
  });
  pts.push([bx, bz]);
  return pts.slice(1).map((b, i) => [pts[i][0], pts[i][1], b[0], b[1]]);
}
const gerBends = [[2, -1.5], [-2.5, 1.8], [2.2, -2], [-2, 2.5], [2.8, -1.6]];

export const TRACKS: Seg[] = [
  ...bend(SPAWN.x, SPAWN.z, CAMP_HUB.x, CAMP_HUB.z, [1.5]),
  ...GER_SITES.flatMap((s, i) => bend(CAMP_HUB.x, CAMP_HUB.z, s.x, s.z + s.radius, gerBends[i % gerBends.length])),
  ...bend(SPAWN.x, SPAWN.z, ovooApproach[0], ovooApproach[1], [-3, 1.5]),
];

export function heightAt(x: number, z: number): number {
  let h = base(x, z);
  for (const p of PADS) {
    const w = 1 - smoothstep(p.inner, p.outer, Math.hypot(x - p.x, z - p.z));
    h += (p.h - h) * w;
  }
  return h + mountains(x, z);
}

/** Distance from point to segment, for the worn tracks between gers. */
export function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax;
  const dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

export function trackDistance(x: number, z: number) {
  let d = Infinity;
  for (const [ax, az, bx, bz] of TRACKS) d = Math.min(d, distToSegment(x, z, ax, az, bx, bz));
  return d;
}

const f = (n: number) => n.toFixed(4);

/** GLSL twin of heightAt/trackDistance. Must stay in sync with the JS above. */
export const TERRAIN_GLSL = /* glsl */ `
float tRolling(vec2 p) {
  return sin(p.x * 0.031 + 0.4) * cos(p.y * 0.027 - 0.8) * 2.4
       + sin((p.x + p.y) * 0.061 + 1.3) * 0.9
       + cos(p.x * 0.12 - p.y * 0.085) * 0.3;
}
float tHill(vec2 p) {
  float d = length(p - vec2(${f(OVOO_HILL.x)}, ${f(OVOO_HILL.z)})) / ${f(OVOO_HILL.radius)};
  return d < 1.0 ? ${f(OVOO_HILL.height)} * 0.5 * (1.0 + cos(3.14159265 * d)) : 0.0;
}
float tMountains(vec2 p) {
  float r = length(p);
  float a = atan(p.y, p.x);
  float ridge = 0.6 + 0.4 * sin(a * 7.0 + 1.0) * sin(a * 3.0 - 0.5) + 0.2 * sin(a * 17.0);
  float v1 = sin(p.x * 0.07 + sin(p.y * 0.05) * 2.2) * cos(p.y * 0.065 - p.x * 0.02);
  float v2 = sin(p.x * 0.17 - p.y * 0.11 + 0.8 + sin(p.y * 0.043) * 2.5 + sin(p.x * 0.031) * 1.7);
  float rug = 1.0 - sqrt(v1 * v1 + 0.03);
  float rug2 = 1.0 - sqrt(v2 * v2 + 0.04);
  float m = smoothstep(${f(WORLD_RADIUS * 1.05)}, ${f(WORLD_RADIUS * 1.9)}, r);
  return m * (55.0 * ridge + 16.0 * rug * rug + 3.0 * rug2) - m * 8.0;
}
float tHeight(vec2 p) {
  float h = tRolling(p) + tHill(p);
  float w;
${PADS.map(
  (p) =>
    `  w = 1.0 - smoothstep(${f(p.inner)}, ${f(p.outer)}, length(p - vec2(${f(p.x)}, ${f(p.z)})));\n  h += (${f(p.h)} - h) * w;`,
).join("\n")}
  return h + tMountains(p);
}
float tSeg(vec2 p, vec2 a, vec2 b) {
  vec2 d = b - a;
  float t = clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0);
  return length(p - (a + d * t));
}
float tTrack(vec2 p) {
  float d = 1e6;
${TRACKS.map(([ax, az, bx, bz]) => `  d = min(d, tSeg(p, vec2(${f(ax)}, ${f(az)}), vec2(${f(bx)}, ${f(bz)})));`).join("\n")}
  return d;
}
/** 0 inside a ger/ovoo footprint, 1 away from them. */
float tClear(vec2 p) {
  float c = 1.0;
${[...GER_SITES, { ...OVOO }]
  .map((s) => `  c = min(c, smoothstep(${f(s.radius + 0.2)}, ${f(s.radius + 2.2)}, length(p - vec2(${f(s.x)}, ${f(s.z)}))));`)
  .join("\n")}
  return c;
}
`;

export { smoothstep };

/** Wind clock in seconds, shared by the grass blades and the ground so gust waves line up. Grass advances it. */
export const windTime = { value: 0 };

/**
 * Shared GLSL for anything that grows on or moves with the steppe: value noise, the wind field
 * and the grass colour field. Grass and the terrain both use sGrassTint, so the ground seen past
 * the last blade is the same colour as the blades.
 */
export const STEPPE_GLSL = /* glsl */ `
float sHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float sNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(sHash(i), sHash(i + vec2(1.0, 0.0)), u.x), mix(sHash(i + vec2(0.0, 1.0)), sHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
const vec2 WIND_DIR = vec2(0.9326, 0.3609);
/** Gust strength 0..1. Long fronts lie across the wind and roll downwind at about 6 m/s. */
float sGust(vec2 p, float t) {
  vec2 q = p - WIND_DIR * t * 6.0;
  vec2 r = vec2(dot(q, WIND_DIR), dot(q, vec2(-WIND_DIR.y, WIND_DIR.x)));
  float n = sNoise(vec2(r.x * 0.05, r.y * 0.018)) * 0.7 + sNoise(vec2(r.x * 0.13, r.y * 0.06) + 5.3) * 0.3;
  return smoothstep(0.42, 0.82, n) * (0.75 + 0.25 * sin(t * 0.21));
}
/** 0 = lush green, 1 = dry gold: broad drifts plus smaller patches. */
float sDry(vec2 p) {
  return clamp(sNoise(p * 0.016 + 2.7) * 0.75 + sNoise(p * 0.09) * 0.35 - 0.08, 0.0, 1.0);
}
/** Albedo of the grass layer at p (linear). */
vec3 sGrassTint(vec2 p) {
  float d = sDry(p);
  vec3 lush = vec3(0.072, 0.128, 0.036); // steppe green, kept short of lime
  vec3 dry = vec3(0.165, 0.150, 0.055);
  return mix(lush, dry, smoothstep(0.25, 0.85, d));
}
/** Average albedo of a grass canopy seen from above: blade colour with darker roots and straw tips,
 *  shaded a little by the canopy. The ground uses it where the blades thin out, so no edge shows. */
vec3 sCanopy(vec2 p) {
  vec3 t = sGrassTint(p);
  vec3 c = mix(t * vec3(0.86, 0.84, 0.80), vec3(0.30, 0.25, 0.11), 0.06 + 0.2 * sDry(p)) * 0.9;
  // 25% toward olive straw, so the open valley floor doesn't read as lime.
  return mix(c, vec3(dot(c, vec3(0.3, 0.59, 0.11))) * vec3(1.15, 1.0, 0.6), 0.25);
}
/** How bright the meadow floor is next to its canopy colour at a distance: dark, green root shade
 *  between the near blades, then the brighter sunlit canopy from afar (upright blades catch more sun).
 *  The ground and the far blades both use it, so the far blades melt into the ground. */
/** Light through the canopy when looking toward the sun lifts the meadow to gold-green. V points
 *  from the surface to the camera. A colour multiplier for the ground and far blades, which are
 *  too small to light one by one; the near blades compute the same light per blade. */
vec3 sBacklit(vec3 V, vec3 sunDir) {
  float toSun = max(dot(normalize(-V.xz), normalize(sunDir.xz)), 0.0) * smoothstep(-0.2, 0.3, -V.y + 0.3);
  return 1.0 + (pow(toSun, 2.5) * 0.8 + pow(clamp(dot(-V, sunDir), 0.0, 1.0), 3.0) * 0.4) * vec3(0.55, 0.5, 0.14);
}
vec3 sFloorShade(float dist) {
  // Far: seen at a low angle you mostly see the sunlit upper halves of blades, so warmer than the canopy.
  return mix(vec3(0.46, 0.56, 0.4), vec3(1.3, 1.22, 0.86), smoothstep(6.0, 40.0, dist));
}
`;
