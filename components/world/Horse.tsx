"use client";

import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { PartBuilder } from "@/lib/merge";
import { ornamentBand } from "@/lib/ornament";
import { useStore } from "@/lib/store";
import { heightAt } from "@/lib/terrain";
import { Chain, HairCards, LiveTube, col, loft, secAt, strandTexture, strap, type Sec, type V3 } from "./horseGeo";
import { Horseman, type HorsemanHandle } from "./Horseman";

// A stocky Mongolian horse with Mongolian tack. Faces -z, withers ≈ 1.9 units.
// Body, neck and head are one smooth skinned loft (4 bones); legs are lofted segments on joints;
// mane and tail are verlet strands that react to gait, turning and air. Driven by the Rider via
// `update(dt, speed, elapsed, turn)`.

export type HorseHandle = {
  update: (dt: number, speed: number, elapsed: number, turn?: number) => void;
  /** World-space hoof contact events this frame (for dust). */
  contacts: THREE.Vector3[];
  /** Strides advanced this frame (for hoofbeat timing). */
  strideDelta: number;
  /** Body bob this frame (camera uses a fraction of it). */
  bob: number;
};

// ── Coat: light bay with a mealy belly, dark dorsal line and black points ──
const COAT = col("#6c4128");
const DORSAL = col("#3d2416");
const MEALY = col("#a8794f");
const POINT = col("#1b1410");
const HOOF = col("#2e2925");
const MUZZLE = col("#2a2420");
const MANE_ROOT = col("#24190f");
const MANE_TIP = col("#5a4230");
const TAIL_ROOT = col("#1d1510");
const TAIL_TIP = col("#3a2a1d");

const s01 = (x: number, a: number, b: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const bump = (x: number, c: number, w: number) => Math.max(0, 1 - Math.abs(x - c) / w);
const lerp = THREE.MathUtils.lerp;
/** 0..1 weight of the vertical cleft at the back of the rump (body loft f, cos/sin of ring angle). */
const rumpCleft = (f: number, ca: number, sa: number) => (1 - s01(Math.abs(ca), 0.05, 0.4)) * s01(sa, 0.35, -0.15) * bump(f, 0.8, 1.1);
/** Smooth low-frequency 3D noise in [-1, 1] for coat variation. */
function noise3(x: number, y: number, z: number) {
  return (Math.sin(x * 3.1 + Math.sin(z * 2.3) * 1.7) * Math.sin(y * 2.7 + 1.3) + Math.sin(z * 4.3 + x * 1.1) * 0.5) / 1.5;
}

// ── Body + neck sections, tail end to poll (body space) ──
const BODY: Sec[] = [
  { c: [0, 1.46, 1.17], rx: 0.07, ru: 0.07 },
  // Rear rings sit low and deep so the buttocks run down toward the hocks, not a round end cap.
  { c: [0, 1.42, 1.1], rx: 0.33, ru: 0.22, rd: 0.44 },
  { c: [0, 1.43, 0.9], rx: 0.45, ru: 0.34, rd: 0.56 },
  { c: [0, 1.44, 0.62], rx: 0.48, ru: 0.42, rd: 0.42 },
  { c: [0, 1.39, 0.34], rx: 0.47, ru: 0.4, rd: 0.45 },
  { c: [0, 1.34, 0.03], rx: 0.51, ru: 0.42, rd: 0.52 },
  { c: [0, 1.35, -0.3], rx: 0.49, ru: 0.46, rd: 0.54 },
  { c: [0, 1.42, -0.58], rx: 0.42, ru: 0.51, rd: 0.52 },
  { c: [0, 1.53, -0.86], rx: 0.35, ru: 0.43, rd: 0.44 },
  { c: [0, 1.76, -1.1], rx: 0.28, ru: 0.34, rd: 0.31 },
  { c: [0, 2.0, -1.3], rx: 0.22, ru: 0.28, rd: 0.22 },
  { c: [0, 2.2, -1.46], rx: 0.18, ru: 0.22, rd: 0.17 },
  { c: [0, 2.34, -1.57], rx: 0.15, ru: 0.17, rd: 0.14 },
  { c: [0, 2.41, -1.61], rx: 0.06, ru: 0.06 },
];
const BONE_AT: V3[] = [
  [0, 0, 0],
  [0, 1.53, -0.86],
  [0, 2.0, -1.3],
  [0, 2.34, -1.57],
];
const SKIN: [number, number, number, number][] = [
  [7.4, 8.4, 0, 1],
  [9.6, 10.6, 1, 2],
  [11.6, 12.4, 2, 3],
];
function skinAt(f: number): [number, number, number] {
  let bone = 0;
  for (const [a, b, i, j] of SKIN) {
    if (f < a) return [bone, bone, 0];
    if (f < b) return [i, j, s01(f, a, b)];
    bone = j;
  }
  return [bone, bone, 0];
}

// ── Head, in poll space. Axis points forward-down 53°, U = forehead side ──
const HD = new THREE.Vector3(0, -0.8, -0.6);
const HU = new THREE.Vector3(0, 0.6, -0.8);
const HS = 1.2;
const hs = (s: number, o: number, rx: number, ru: number, rd: number): Sec => {
  const c = HD.clone().multiplyScalar(s * HS).addScaledVector(HU, o * HS);
  return { c: [c.x, c.y, c.z], rx: rx * HS, ru: ru * HS, rd: rd * HS };
};
const HEAD: Sec[] = [
  hs(-0.05, -0.01, 0.05, 0.05, 0.05),
  hs(0.0, -0.02, 0.12, 0.11, 0.14),
  hs(0.12, -0.03, 0.145, 0.12, 0.18),
  hs(0.25, 0.0, 0.13, 0.115, 0.12),
  hs(0.38, 0.0, 0.1, 0.1, 0.085),
  hs(0.5, -0.005, 0.092, 0.09, 0.08),
  hs(0.6, -0.01, 0.1, 0.086, 0.088),
  hs(0.67, -0.015, 0.086, 0.07, 0.07),
  hs(0.71, -0.02, 0.04, 0.035, 0.035),
];

// ── Legs (joint space, hanging down; "up" side = front) ──
const ls = (y: number, rx: number, front: number, back: number, z = 0): Sec => ({ c: [0, y, z], rx, ru: front, rd: back });
const FOREARM = [ls(0.3, 0.07, 0.07, 0.07), ls(0.14, 0.13, 0.17, 0.14), ls(-0.06, 0.115, 0.145, 0.125), ls(-0.3, 0.08, 0.095, 0.08), ls(-0.5, 0.066, 0.072, 0.068), ls(-0.58, 0.045, 0.045, 0.045)];
// Thick thighs, so from behind the quarters run down into the legs instead of ending in a disc.
const GASKIN = [ls(0.3, 0.09, 0.09, 0.09), ls(0.14, 0.19, 0.17, 0.21, 0.02), ls(-0.1, 0.165, 0.13, 0.19), ls(-0.35, 0.09, 0.075, 0.11), ls(-0.5, 0.066, 0.065, 0.088), ls(-0.58, 0.045, 0.045, 0.045)];
const cannon = (len: number, hock: boolean) => [
  ls(0.07, 0.045, 0.045, 0.045),
  ls(0.0, 0.078, 0.08, hock ? 0.11 : 0.072, hock ? 0.02 : 0),
  ls(-0.09, 0.062, 0.056, 0.074),
  ls(-len * 0.62, 0.056, 0.05, 0.074),
  ls(-len, 0.068, 0.066, 0.084, 0.008),
  ls(-len - 0.06, 0.04, 0.04, 0.04),
];
const PASTERN = [ls(0.03, 0.05, 0.05, 0.05), ls(-0.02, 0.062, 0.056, 0.072), ls(-0.12, 0.054, 0.05, 0.056), ls(-0.17, 0.068, 0.07, 0.064), ls(-0.265, 0.088, 0.098, 0.08, -0.015), ls(-0.28, 0.066, 0.072, 0.06, -0.015)];

type Gait = { offsets: [number, number, number, number]; duty: number; stride: number };
// Leg order: LF, RF, LH, RH. Offsets are fractions of a stride; right lead at canter/gallop.
const WALK: Gait = { offsets: [0.25, 0.75, 0.0, 0.5], duty: 0.62, stride: 1.8 };
const TROT: Gait = { offsets: [0.0, 0.5, 0.5, 0.0], duty: 0.42, stride: 3.4 };
const CANTER: Gait = { offsets: [0.3, 0.56, 0.0, 0.3], duty: 0.38, stride: 4.4 };
const GALLOP: Gait = { offsets: [0.5, 0.62, 0.0, 0.12], duty: 0.27, stride: 6.6 };
const LEG_LEN = 1.2;

function gaitWeights(v: number) {
  const tr = s01(v, 2.2, 4.5);
  const ca = s01(v, 9.5, 11.5);
  const ga = s01(v, 13, 15.5);
  return { walk: 1 - tr, trot: tr * (1 - ca), canter: ca * (1 - ga), gallop: ga };
}
function blendGait(w: ReturnType<typeof gaitWeights>): Gait {
  const g = [WALK, TROT, CANTER, GALLOP];
  const k = [w.walk, w.trot, w.canter, w.gallop];
  const out: Gait = { offsets: [0, 0, 0, 0], duty: 0, stride: 0 };
  g.forEach((x, i) => {
    out.duty += x.duty * k[i];
    out.stride += x.stride * k[i];
    x.offsets.forEach((o, j) => (out.offsets[j] += o * k[i]));
  });
  return out;
}

function feltBlanketTexture() {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = "#213058";
  g.fillRect(0, 0, 512, 256);
  let seed = 5;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 2500; i++) {
    g.fillStyle = `rgba(${rnd() > 0.5 ? "255,255,255" : "0,0,0"},${0.025 + rnd() * 0.03})`;
    g.fillRect(rnd() * 512, rnd() * 256, 2 + rnd() * 4, 1 + rnd() * 2);
  }
  // u (x) runs back→front, v (y) side→side over the back. Border band on the hanging edges.
  const band = ornamentBand("#d2a54a", "#7d1f22").image as HTMLCanvasElement;
  for (const y of [10, 256 - 10 - 34]) {
    for (let x = 18; x < 512 - 18; x += 34) g.drawImage(band, x, y, 34, 34);
  }
  g.strokeStyle = "#d2a54a";
  g.lineWidth = 3;
  g.strokeRect(14, 6, 512 - 28, 256 - 12);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Fine hair grain running along the body (u) for the coat's bump map. */
function coatBump() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = "#808080";
  g.fillRect(0, 0, 256, 256);
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 3000; i++) {
    const v = Math.floor(90 + rnd() * 80);
    g.strokeStyle = `rgba(${v},${v},${v},0.35)`;
    g.lineWidth = 0.8;
    const x = rnd() * 256;
    const y = rnd() * 256;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + 6 + rnd() * 10, y + (rnd() - 0.5) * 1.5);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(10, 7);
  return t;
}

/** Low-frequency blotches for the coat's roughness (±6%), so light breaks up across the body. */
function coatRoughness() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = "rgb(184,184,184)";
  g.fillRect(0, 0, 128, 64);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.filter = "blur(5px)";
  for (let i = 0; i < 70; i++) {
    const v = Math.round(184 * (1 + (rnd() - 0.5) * 0.24));
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.beginPath();
    g.ellipse(rnd() * 128, rnd() * 64, 6 + rnd() * 14, 4 + rnd() * 8, rnd() * 3, 0, Math.PI * 2);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function useKit() {
  return useMemo(() => {
    const coat = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      roughness: 1,
      roughnessMap: coatRoughness(),
      specularIntensity: 0.32,
      bumpMap: coatBump(),
      bumpScale: 0.6,
      sheen: 0.14,
      sheenRoughness: 0.5,
      sheenColor: new THREE.Color("#c89468"),
    });
    // Mane and tail cards: strand texture with tapered tips; colour comes from vertex colours
    // (dark roots, lighter tips). Alpha mode is set per quality tier in the component.
    const hair = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      map: strandTexture(),
      alphaTest: 0.4,
      side: THREE.DoubleSide,
      // Low specular and env reflection: hair cards seen edge-on would otherwise catch a bright
      // Fresnel rim of sky along every strand tip.
      roughness: 0.72,
      specularIntensity: 0.18,
      envMapIntensity: 0.35,
      sheen: 0.25,
      sheenRoughness: 0.45,
      sheenColor: new THREE.Color("#4a3322"),
      // Coverage comes from alpha, but the frame's alpha must stay 1, or the page background shows
      // through strand edges as a pale fringe. Replace colour, keep the destination alpha.
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.ZeroFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    const mats = {
      coat,
      hair,
      forelock: new THREE.MeshStandardMaterial({ color: MANE_ROOT, roughness: 0.55 }),
      eye: new THREE.MeshPhysicalMaterial({ color: "#0a0605", roughness: 0.08, clearcoat: 1 }),
      wood: new THREE.MeshPhysicalMaterial({ color: "#a8431d", roughness: 0.38, clearcoat: 0.6, clearcoatRoughness: 0.35 }),
      leather: new THREE.MeshStandardMaterial({ color: "#2a1b13", roughness: 0.62 }),
      seat: new THREE.MeshStandardMaterial({ color: "#5a1d1a", roughness: 0.7 }),
      felt: new THREE.MeshStandardMaterial({ map: feltBlanketTexture(), roughness: 0.95 }),
      silver: new THREE.MeshStandardMaterial({ color: "#d6d0c4", metalness: 0.9, roughness: 0.3 }),
    };
    return mats;
  }, []);
}

type Kit = ReturnType<typeof useKit>;

// ── Static builds ──
function buildBody(kit: Kit) {
  const geo = loft(BODY, {
    segs: 32,
    steps: 9,
    skin: skinAt,
    shape: (f, ca, sa) => {
      const side = Math.abs(ca);
      // shoulder and haunch muscle, flank hollow, slight groove along the croup
      const shoulder = bump(f, 7.2, 0.9) * s01(side, 0.5, 0.95) * s01(sa, -0.7, 0.1) * 0.05;
      const haunch = bump(f, 2.6, 1.0) * s01(side, 0.4, 0.95) * s01(sa, -0.5, 0.3) * 0.05;
      const flank = bump(f, 4.0, 0.7) * s01(side, 0.5, 1) * s01(sa, 0.2, -0.5) * 0.05;
      const groove = bump(f, 2.6, 1.4) * s01(sa, 0.96, 1) * 0.02;
      // Cleft between the buttocks, from under the tail down between the hind legs: from behind
      // the rump reads as two rounded quarters, not one disc.
      const cleft = rumpCleft(f, ca, sa) * 0.16;
      // Two rounded buttock lobes either side of the cleft.
      const lobe = bump(f, 1.2, 0.9) * bump(Math.abs(ca), 0.45, 0.4) * bump(sa, -0.15, 0.6) * 0.07;
      // Narrow the low rear toward the gaskins so the quarters taper like a pear, not a round disc.
      const taper = (1 - s01(f, 1.4, 2.8)) * s01(sa, -0.2, -0.9) * 0.14;
      return 1 + shoulder + haunch + lobe - flank - groove - cleft - taper;
    },
    paint: (p, up, f, side) => {
      const c = COAT.clone().multiplyScalar(1 + noise3(p.x, p.y, p.z) * 0.04 + noise3(p.x * 3.7, p.y * 3.7, p.z * 3.7) * 0.02);
      c.lerp(DORSAL, s01(up, 0.55, 1) * (f < 11.8 ? 0.6 : 0.2));
      const belly = s01(up, -0.3, -0.85) * s01(f, 2.2, 3.6) * (1 - s01(f, 7.2, 8.6));
      c.lerp(MEALY, belly * 0.6);
      const crease = s01(up, -0.4, -0.95) * Math.min(1, bump(f, 7.35, 0.55) + bump(f, 3.6, 0.5));
      c.multiplyScalar(1 - 0.4 * crease);
      // Rump form from behind: shade the cleft and the underside toward the gaskins, lift the
      // rounded upper-outer quarters a little.
      const rear = 1 - s01(f, 1.2, 2.6);
      const quarter = rear * bump(Math.abs(side), 0.5, 0.45) * s01(up, -0.5, 0.05) * (1 - s01(up, 0.45, 0.85));
      const rim = rear * s01(Math.abs(side), 0.8, 0.99) * (1 - s01(up, 0.3, 0.8));
      c.multiplyScalar(1 - 0.6 * rumpCleft(f, side, up) - 0.45 * rear * s01(up, -0.3, -0.9) - 0.3 * rim + 0.35 * quarter);
      // throat / underside of the neck a touch lighter, crest darker under the mane
      if (f > 8.5) c.lerp(MEALY, s01(up, -0.4, -1) * 0.25).lerp(DORSAL, s01(up, 0.6, 1) * 0.4);
      return c;
    },
  });
  const bones = BONE_AT.map(() => new THREE.Bone());
  bones.forEach((b, i) => {
    const p = new THREE.Vector3(...BONE_AT[i]);
    if (i > 0) p.sub(new THREE.Vector3(...BONE_AT[i - 1]));
    b.position.copy(p);
    if (i > 0) bones[i - 1].add(b);
  });
  const mesh = new THREE.SkinnedMesh(geo, kit.coat);
  mesh.add(bones[0]);
  mesh.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones));
  mesh.castShadow = true;
  mesh.frustumCulled = false;
  mesh.userData.keep = true;

  // Head and bridle on the poll bone.
  const head = new THREE.Group();
  bones[3].add(head);
  const hb = new PartBuilder();
  hb.add(
    "coat",
    loft(HEAD, {
      segs: 24,
      steps: 8,
      shape: (f, ca, sa) => {
        const side = Math.abs(ca);
        const jowl = bump(f, 1.5, 1.1) * s01(side, 0.4, 0.95) * s01(sa, 0.3, -0.5) * 0.13;
        const brow = bump(f, 2.85, 0.55) * s01(side, 0.35, 0.8) * s01(sa, 0.2, 0.7) * 0.1;
        const flat = s01(sa, 0.8, 1) * bump(f, 3.2, 2.2) * 0.06;
        const nostril = bump(f, 6.25, 0.6) * s01(side, 0.35, 0.85) * s01(sa, -0.3, 0.35) * 0.14;
        const cheekHollow = bump(f, 4.2, 0.8) * s01(side, 0.6, 1) * 0.05;
        return 1 + jowl + brow + nostril - flat - cheekHollow;
      },
      paint: (p, up, f) => {
        const c = COAT.clone().lerp(DORSAL, s01(up, 0.5, 1) * 0.3);
        // muzzle darkens over ~10 cm toward the nose, never to pure black
        c.lerp(MUZZLE, s01(f, 5.15, 6.05) * 0.9);
        c.lerp(MEALY, s01(up, -0.3, -1) * (1 - s01(f, 4.5, 5.6)) * 0.25);
        return c;
      },
    }),
  );
  const at = (f: number, side: number, up: number, grow = 0) => {
    const s = secAt(HEAD, f);
    const t = secAt(HEAD, f + 0.05).c.sub(secAt(HEAD, f - 0.05).c).normalize();
    const u = new THREE.Vector3(1, 0, 0).cross(t).normalize();
    const x = new THREE.Vector3().crossVectors(t, u);
    const ry = up > 0 ? s.ru : s.rd;
    return s.c.addScaledVector(x, (s.rx + grow) * side).addScaledVector(u, (ry + grow) * up);
  };
  // Lower lip / chin, nostrils, eyes
  hb.add("coat", loft([hs(0.5, -0.07, 0.03, 0.03, 0.03), hs(0.56, -0.08, 0.06, 0.05, 0.045), hs(0.64, -0.085, 0.055, 0.04, 0.04), hs(0.68, -0.08, 0.02, 0.02, 0.02)], { segs: 12, steps: 4, paint: () => COAT.clone().lerp(MUZZLE, 0.9) }));
  for (const sx of [-1, 1]) {
    const n = at(6.4, sx * 0.62, 0.55, -0.012);
    hb.add("eye", loft([{ c: [0, 0, 0.02], rx: 0.01, ru: 0.01 }, { c: [0, 0, 0], rx: 0.018, ru: 0.026 }, { c: [0, 0, -0.03], rx: 0.016, ru: 0.022 }, { c: [0, 0, -0.04], rx: 0.004, ru: 0.004 }], { segs: 10, steps: 3 }), n.toArray() as V3, [0.9, sx * 0.3, 0]);
    const e = at(3.05, sx * 0.84, 0.32, -0.006);
    hb.add("eye", loft([{ c: [0, 0, 0], rx: 0.004, ru: 0.004 }, { c: [0, 0, 0.005], rx: 0.036, ru: 0.028 }, { c: [0, 0, 0.024], rx: 0.038, ru: 0.03 }, { c: [0, 0, 0.034], rx: 0.004, ru: 0.004 }], { segs: 12, steps: 3, side: [0, 1, 0] }), e.toArray() as V3, [0, sx * (Math.PI / 2 - 0.25), 0]);
  }
  // Ears: leaf-shaped, set behind the forehead, pricked forward a little.
  for (const sx of [-1, 1]) {
    const base = at(1.0, sx * 0.55, 0.85, -0.02);
    const ear = loft(
      [
        { c: [0, -0.02, 0], rx: 0.03, ru: 0.02 },
        { c: [0, 0.03, 0], rx: 0.05, ru: 0.028 },
        { c: [0, 0.1, -0.005], rx: 0.045, ru: 0.022 },
        { c: [0, 0.16, -0.01], rx: 0.02, ru: 0.012 },
        { c: [0, 0.19, -0.012], rx: 0.004, ru: 0.004 },
      ],
      { segs: 10, steps: 4, side: [1, 0, 0], paint: (p) => COAT.clone().lerp(POINT, s01(p.y, 0.08, 0.18)) },
    );
    hb.add("coat", ear, base.toArray() as V3, [0.35, sx * 0.25, sx * -0.28]);
  }
  // Bridle: noseband, browband, cheek pieces and crown, silver bit rings and conchos.
  const band = (f: number, w: number) => loft(HEAD, { from: f, to: f + w, steps: 3, segs: 22, arc: [-Math.PI * 1.5, Math.PI / 2], grow: 0.012 });
  hb.add("leather", band(4.6, 0.22));
  for (const sx of [-1, 1]) {
    const pts = [at(4.7, sx, 0, 0.01), at(3.4, sx, 0.2, 0.012), at(2.0, sx, 0.35, 0.012), at(0.9, sx * 0.85, 0.75, 0.01), at(0.7, 0, 1, 0.012)];
    hb.add("leather", strap(pts.map((v) => v.toArray() as V3), 0.012, { side: [0, 1, 0] }));
    const ring = at(5.1, sx, -0.6, 0.01);
    hb.add("silver", strap(circle(0.032, 10).map((q) => [ring.x, ring.y + q[0], ring.z + q[1]] as V3), 0.007));
    const concho = at(2.2, sx, 0.4, 0.02);
    hb.add("silver", loft([{ c: [0, 0, 0], rx: 0.002, ru: 0.002 }, { c: [0.004, 0, 0], rx: 0.026, ru: 0.026 }, { c: [0.012, 0, 0], rx: 0.02, ru: 0.02 }, { c: [0.014, 0, 0], rx: 0.002, ru: 0.002 }], { segs: 10, steps: 2, side: [0, 1, 0] }), concho.toArray() as V3, [0, sx > 0 ? 0 : Math.PI, 0]);
  }
  const brow = [at(1.4, -1, 0.5, 0.012), at(1.4, -0.5, 0.95, 0.014), at(1.4, 0.5, 0.95, 0.014), at(1.4, 1, 0.5, 0.012)];
  hb.add("leather", strap(brow.map((v) => v.toArray() as V3), 0.011));
  // Forelock: a few flat locks falling between the ears onto the forehead.
  for (const k of [-1, 0, 1]) {
    const pts = [at(0.7, k * 0.12, 0.98, -0.012), at(1.05, k * 0.2, 0.98, 0.012), at(1.45, k * 0.28, 0.96, 0.008), at(1.8, k * 0.3, 0.95, 0.004)];
    const secs: Sec[] = pts.map((v, i) => ({ c: v.toArray() as V3, rx: [0.025, 0.034, 0.03, 0.01][i], ru: [0.008, 0.009, 0.007, 0.004][i] }));
    hb.add("forelock", loft(secs, { segs: 6, steps: 4, side: [0, 0.6, -0.8] }));
  }
  for (const [k, g] of hb.build()) {
    const m = new THREE.Mesh(g, kit[k as keyof Kit] as THREE.Material);
    m.castShadow = k === "coat";
    head.add(m);
  }
  // Bit position (for reins), in poll space.
  const bits = [-1, 1].map((sx) => at(5.1, sx, -0.6, 0.01));
  return { mesh, bones, bits };
}

function circle(r: number, n: number) {
  return Array.from({ length: n + 1 }, (_, i) => [Math.cos((i / n) * Math.PI * 2) * r, Math.sin((i / n) * Math.PI * 2) * r] as [number, number]);
}

/** Saddle, blanket, girth and breast collar, merged by material (body space). */
function buildTack() {
  const b = new PartBuilder();
  const top = (f: number, x: number, grow: number) => {
    const s = secAt(BODY, f);
    const yx = Math.sqrt(Math.max(0, 1 - (x / (s.rx + grow)) ** 2));
    return new THREE.Vector3(x, s.c.y + (s.ru + grow) * yx, s.c.z);
  };
  // Felt blanket hangs well down the sides; leather flaps over it; saddle on top.
  b.add("felt", loft(BODY, { from: 4.5, to: 6.95, steps: 10, segs: 26, arc: [Math.PI / 2 - 1.45, Math.PI / 2 + 1.45], grow: 0.022 }));
  b.add("leather", loft(BODY, { from: 4.95, to: 6.45, steps: 10, segs: 12, arc: [Math.PI / 2 - 1.05, Math.PI / 2 - 0.35], grow: 0.04 }));
  b.add("leather", loft(BODY, { from: 4.95, to: 6.45, steps: 10, segs: 12, arc: [Math.PI / 2 + 0.35, Math.PI / 2 + 1.05], grow: 0.04 }));
  // Hem cords along the blanket edges
  for (const sx of [-1, 1]) {
    const a = Math.PI / 2 - sx * 1.45;
    const pts: V3[] = [];
    for (let f = 4.5; f <= 6.951; f += 0.25) {
      const s = secAt(BODY, f);
      pts.push([s.c.x + Math.cos(a) * (s.rx + 0.026), s.c.y + Math.sin(a) * ((Math.sin(a) > 0 ? s.ru : s.rd ?? s.ru) + 0.026), s.c.z]);
    }
    b.add("silver", strap(pts, 0.008, { side: [0, 1, 0] }));
  }
  // Girth band behind the elbows
  b.add("leather", loft(BODY, { from: 6.2, to: 6.42, steps: 3, segs: 30, arc: [-Math.PI * 1.5, Math.PI / 2], grow: 0.03 }));
  // Seat cushion between the arches (dips in the middle).
  const seat: Sec[] = [];
  for (let i = 0; i <= 6; i++) {
    const z = lerp(-0.22, 0.27, i / 6);
    const f = 5 + (0.03 - z) / 0.32;
    const y = top(f, 0, 0.04).y;
    const w = i === 0 || i === 6 ? 0.03 : 0.2 - 0.02 * Math.abs(i - 3);
    seat.push({ c: [0, y + 0.04, z], rx: w, ru: i === 0 || i === 6 ? 0.02 : 0.055, rd: 0.04 });
  }
  b.add("seat", loft(seat.reverse(), { segs: 16, steps: 4 }));
  // Pommel (front) and cantle (back): tall arched wooden boards, beveled.
  const arch = (w: number, h: number, depth: number) => {
    const s = new THREE.Shape();
    s.moveTo(-w / 2, -0.12);
    s.quadraticCurveTo(-w / 2 - 0.02, h * 0.55, -w * 0.2, h);
    s.quadraticCurveTo(0, h + 0.05, w * 0.2, h);
    s.quadraticCurveTo(w / 2 + 0.02, h * 0.55, w / 2, -0.12);
    s.lineTo(w * 0.32, -0.12);
    s.quadraticCurveTo(0, 0.14, -w * 0.32, -0.12);
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelSize: 0.014, bevelThickness: 0.014, bevelSegments: 3, curveSegments: 14 });
    g.translate(0, 0, -depth / 2);
    g.computeVertexNormals();
    return g;
  };
  const py = top(5.8, 0, 0.03).y;
  const cy = top(4.2, 0, 0.03).y;
  b.add("wood", arch(0.42, 0.24, 0.05), [0, py, -0.24], [-0.22, 0, 0]);
  b.add("wood", arch(0.46, 0.26, 0.05), [0, cy, 0.29], [0.3, 0, 0]);
  // Sidebars under the seat
  for (const sx of [-1, 1]) {
    const pts: V3[] = [];
    for (let f = 4.15; f <= 5.86; f += 0.2) pts.push(top(f, sx * 0.17, 0.035).toArray() as V3);
    b.add("wood", strap(pts, 0.03, { side: [0, 1, 0] }));
  }
  // Silver conchos on pommel and cantle faces
  const studs = (y: number, z: number, tilt: number, r: number) => {
    for (const [x, dy, rr] of [
      [0, 0.15, r * 1.6],
      [-0.12, 0.07, r],
      [0.12, 0.07, r],
      [-0.17, -0.03, r * 0.8],
      [0.17, -0.03, r * 0.8],
    ]) {
      b.add("silver", loft([{ c: [0, 0, 0], rx: 0.002, ru: 0.002 }, { c: [0, 0, -0.004], rx: rr, ru: rr }, { c: [0, 0, -0.012], rx: rr * 0.7, ru: rr * 0.7 }, { c: [0, 0, -0.015], rx: 0.002, ru: 0.002 }], { segs: 10, steps: 2 }), [x, y + dy, z], [tilt, 0, 0]);
    }
  };
  studs(py, -0.24 - 0.04, -0.22, 0.026);
  studs(cy, 0.29 + 0.04, 0.3 + Math.PI, 0.026);
  // Breast collar across the chest, from the front of the saddle.
  const chest: V3[] = [];
  for (const [f, a] of [
    [6.0, 0.55],
    [6.9, 0.2],
    [7.6, -0.25],
    [8.1, -0.75],
    [8.25, -1.5707],
  ] as const) {
    for (const sx of [1]) {
      const s = secAt(BODY, f);
      const t = secAt(BODY, f + 0.05).c.sub(secAt(BODY, f - 0.05).c).normalize();
      const u = new THREE.Vector3(1, 0, 0).cross(t).normalize();
      const ry = (a > 0 ? s.ru : s.rd ?? s.ru) + 0.03;
      chest.push(s.c.clone().addScaledVector(new THREE.Vector3(1, 0, 0), sx * (s.rx + 0.03) * Math.cos(a)).addScaledVector(u, ry * Math.sin(a)).toArray() as V3);
    }
  }
  const both = [...chest, ...chest.slice(0, -1).reverse().map(([x, y, z]) => [-x, y, z] as V3)];
  b.add("leather", strap(both, 0.022, { side: [0, 1, 0] }));
  return b.build();
}

type LegRefs = { root: THREE.Group | null; knee: THREE.Group | null; fetlock: THREE.Group | null; hoof: THREE.Object3D | null };

function useLegGeo() {
  return useMemo(() => {
    const paintFade = (a: number, b: number) => (p: THREE.Vector3) => COAT.clone().lerp(POINT, s01(p.y, a, b));
    const point = (p: THREE.Vector3) => (p.y < -0.17 ? HOOF : POINT);
    return {
      forearm: loft(FOREARM, { segs: 14, steps: 5, paint: paintFade(-0.2, -0.52) }),
      gaskin: loft(GASKIN, { segs: 14, steps: 5, paint: paintFade(-0.3, -0.55) }),
      cannonF: loft(cannon(0.42, false), { segs: 12, steps: 4, paint: () => POINT }),
      cannonH: loft(cannon(0.46, true), { segs: 12, steps: 4, paint: () => POINT }),
      pastern: loft(PASTERN, { segs: 14, steps: 4, paint: point }),
    };
  }, []);
}

function Leg({ hind, refs, geo, mat }: { hind: boolean; refs: LegRefs; geo: ReturnType<typeof useLegGeo>; mat: THREE.Material }) {
  const upper = hind ? 0.52 : 0.55;
  const lower = hind ? 0.46 : 0.42;
  return (
    <group ref={(el) => void (refs.root = el)}>
      <mesh geometry={hind ? geo.gaskin : geo.forearm} material={mat} castShadow />
      <group position={[0, -upper, 0]} ref={(el) => void (refs.knee = el)}>
        <mesh geometry={hind ? geo.cannonH : geo.cannonF} material={mat} castShadow />
        <group position={[0, -lower, 0]} ref={(el) => void (refs.fetlock = el)}>
          <mesh geometry={geo.pastern} material={mat} castShadow ref={(el) => void (refs.hoof = el)} />
        </group>
      </group>
    </group>
  );
}

const LEG_SPOTS: { hind: boolean; pos: V3 }[] = [
  { hind: false, pos: [-0.21, 1.2, -0.7] },
  { hind: false, pos: [0.21, 1.2, -0.7] },
  { hind: true, pos: [-0.22, 1.21, 0.64] },
  { hind: true, pos: [0.22, 1.21, 0.64] },
];

// Mane: crest anchors along the neck (section index), strand lengths.
const MANE_N = 18;
const MANE_NODES = 5;
// Side (+1 = off side), length and lift off the skin of each layer. The mane lies on the off side;
// a shorter outer layer gives it thickness and a short near-side fringe hides the root line.
const MANE_LAYERS = [
  { side: 1, len: 1, off: 0.01 },
  { side: 1, len: 0.72, off: 0.034 },
  { side: -1, len: 0.32, off: 0.01 },
];
const TAIL_N = 11;
const TAIL_CARDS = 4;

const _m = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _q = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();
const GRAV = new THREE.Vector3();
const AIR = new THREE.Vector3();

export const Horse = forwardRef<HorseHandle>(function Horse(_, ref) {
  const kit = useKit();
  const legGeo = useLegGeo();
  const body = useRef<THREE.Group>(null);
  const root = useRef<THREE.Group>(null);
  const rider = useRef<HorsemanHandle>(null);
  const built = useMemo(() => buildBody(kit), [kit]);
  const tack = useMemo(() => buildTack(), []);
  const legs = useRef<LegRefs[]>(LEG_SPOTS.map(() => ({ root: null, knee: null, fetlock: null, hoof: null })));

  // Live hair + reins
  const hair = useMemo(() => {
    const crest = Array.from({ length: MANE_N }, (_, i) => {
      const f = lerp(8.3, 12.4, i / (MANE_N - 1));
      const s = secAt(BODY, f);
      const t = secAt(BODY, f + 0.05).c.sub(secAt(BODY, f - 0.05).c).normalize();
      const u = new THREE.Vector3(1, 0, 0).cross(t).normalize();
      const [a, b, w] = skinAt(f);
      // 0.18–0.25 m: longest mid-neck, shorter at the withers and the poll.
      const len = 0.18 + 0.07 * Math.sin(Math.PI * (i / (MANE_N - 1))) + ((i * 7919) % 5) * 0.004;
      return { s, u, a, b, w, len };
    });
    // Rest drape (body space): each strand runs from the crest down the side of the neck, following
    // its cross-section, lifting a little off the skin toward the tip. The sim springs toward it.
    const strands = MANE_LAYERS.flatMap((L, layer) =>
      crest.map((c) => {
        const R = (c.s.rx + c.s.ru) / 2;
        const rest = Array.from({ length: MANE_NODES }, (_, j) => {
          const k = j / (MANE_NODES - 1);
          const ang = Math.PI / 2 - L.side * ((c.len * L.len * k) / R + 0.05);
          const off = L.off + 0.035 * k * k - (j === 0 ? 0.02 : 0);
          const ry = (Math.sin(ang) > 0 ? c.s.ru : c.s.rd) + off;
          return c.s.c.clone().addScaledVector(new THREE.Vector3(1, 0, 0), Math.cos(ang) * (c.s.rx + off)).addScaledVector(c.u, Math.sin(ang) * ry);
        });
        const seg = rest[MANE_NODES - 1].distanceTo(rest[0]) / (MANE_NODES - 1);
        return { ...c, layer, rest, chain: new Chain(MANE_NODES, seg, rest[0], new THREE.Vector3(0, -1, 0)) };
      }),
    );
    const mane = new THREE.BufferGeometry();
    const verts = MANE_LAYERS.length * MANE_N * MANE_NODES;
    mane.setAttribute("position", new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const uv = new Float32Array(verts * 2);
    const mcol = new Float32Array(verts * 3);
    const cc = new THREE.Color();
    const idx: number[] = [];
    for (let l = 0; l < MANE_LAYERS.length; l++)
      for (let i = 0; i < MANE_N; i++)
        for (let j = 0; j < MANE_NODES; j++) {
          const k = l * MANE_N * MANE_NODES + i * MANE_NODES + j;
          uv[k * 2] = (i / (MANE_N - 1)) * 3;
          uv[k * 2 + 1] = j / (MANE_NODES - 1);
          cc.copy(MANE_ROOT).lerp(MANE_TIP, Math.pow(j / (MANE_NODES - 1), 1.6));
          mcol.set([cc.r, cc.g, cc.b], k * 3);
          if (i < MANE_N - 1 && j < MANE_NODES - 1) idx.push(k, k + MANE_NODES, k + 1, k + 1, k + MANE_NODES, k + MANE_NODES + 1);
        }
    mane.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    mane.setAttribute("color", new THREE.BufferAttribute(mcol, 3));
    mane.setIndex(idx);
    mane.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 2, -1), 3);
    const tail = new HairCards(TAIL_N, TAIL_CARDS, TAIL_ROOT, TAIL_TIP);
    const tailChain = new Chain(TAIL_N, 0.108, new THREE.Vector3(0, 1.58, 1.12), new THREE.Vector3(0, -1, 0.15).normalize());
    const reins = new LiveTube(9, 5, 2);
    return { strands, mane, tail, tailChain, reins, ready: false };
  }, []);

  const state = useRef({ phase: 0, prevStance: [true, true, true, true], plant: [0, 0, 0, 0], gaitSpeed: 0, lastSpeed: 0, acc: 0, turn: 0, simT: 0, swish: 0 });
  const quality = useStore((st) => st.quality);
  useEffect(() => {
    // High tier renders through a multisampled composer, so alpha-to-coverage gives soft strand tips.
    kit.hair.alphaToCoverage = quality === "high";
    kit.hair.alphaTest = quality === "high" ? 0.05 : 0.3;
    kit.hair.needsUpdate = true;
  }, [quality, kit]);
  const contacts = useRef<THREE.Vector3[]>([]);

  useLayoutEffect(() => {
    hair.ready = false;
  }, [hair]);

  useImperativeHandle(
    ref,
    () => {
    const simulate = (dt: number, speed: number, t: number) => {
        const s = state.current;
        const r = root.current;
        const bd = body.current;
        if (!r || !bd || dt <= 0) return;
        r.updateMatrixWorld(true);
        _inv.copy(r.matrixWorld).invert();
        const bones = built.bones;
        const inv = built.mesh.skeleton.boneInverses;
        const boneRel = bones.map((b, i) => new THREE.Matrix4().multiplyMatrices(_inv, b.matrixWorld).multiply(inv[i]));
        // Frame forces (root space): gravity, inertia from speeding up and turning, air.
        GRAV.set(Math.sin(t * 0.9) * 0.4 - s.turn * Math.abs(speed) * 0.5, -9.8, s.acc * 0.8);
        AIR.set(Math.sin(t * 0.7) * 0.6 + Math.sin(t * 2.3) * 0.25, 0.2, Math.max(0, speed) * 0.8 + 0.6);
        s.simT += dt;
        const step = 1 / 90;
        let n = 0;
        while (s.simT >= step && n < 4) {
          s.simT -= step;
          n++;
          // Mane
          for (const st of hair.strands) {
            const c = st.chain;
            const A = boneRel[st.a];
            const B = boneRel[st.b];
            const rest = (j: number, out: THREE.Vector3) => out.copy(st.rest[j]).applyMatrix4(A).lerp(_d.copy(st.rest[j]).applyMatrix4(B), st.w);
            rest(0, c.p[0]);
            rest(1, c.p[1]);
            if (!hair.ready) {
              for (let j = 2; j < MANE_NODES; j++) c.q[j].copy(rest(j, c.p[j]));
            }
            c.step(step, GRAV, AIR, 1.6, 2, 0);
            // Spring toward the rest drape: inertia, wind and gravity show as sway around it.
            for (let j = 2; j < MANE_NODES; j++) c.p[j].lerp(rest(j, _c), 0.08);
          }
          // Tail: dock bone is driven (carriage lifts with speed, idle swish), hair is free.
          const dockBase = _v.set(0, 1.58, 1.11).applyMatrix4(bd.matrix);
          const lift = s01(Math.abs(speed), 5, 15);
          s.swish = Math.sin(t * 1.3) * Math.max(0, Math.sin(t * 0.31)) * (1 - lift);
          // Carriage: the dock arches out, then the hair hangs at rest or streams back at speed.
          const drop = lerp(1.0, 0.3, lift);
          _q.set(s.swish * 0.35, -Math.sin(drop), Math.cos(drop)).normalize();
          const tc = hair.tailChain;
          tc.p[0].copy(dockBase);
          tc.p[1].copy(dockBase).addScaledVector(_q, tc.seg);
          _q.set(s.swish * 0.5, -Math.sin(drop + 0.25), Math.cos(drop + 0.25)).normalize();
          tc.p[2].copy(tc.p[1]).addScaledVector(_q, tc.seg);
          if (!hair.ready) tc.reset(dockBase, _q);
          tc.step(step, GRAV, AIR, 0.5, 3, 0.05);
          for (let i = 3; i < tc.n; i++) {
            const u = i / (tc.n - 1);
            const p = tc.p[i];
            // Extra gravity over the last 40% so the end droops instead of flying flat.
            p.y -= 7 * s01(u, 0.6, 1) * step * step;
            // At speed, pull each segment toward a line 15–30° below horizontal (more at the end).
            if (lift > 0.01) {
              const a = lerp(0.26, 0.52, u) + 0.4 * s01(u, 0.6, 1);
              _w.subVectors(p, tc.p[i - 1]).normalize();
              _w.lerp(_q.set(_w.x, -Math.sin(a), Math.cos(a)), 0.25 * lift).normalize();
              p.copy(tc.p[i - 1]).addScaledVector(_w, tc.seg);
            }
          }
          // Keep the tail outside the hindquarters and above the ground.
          for (let i = 3; i < tc.n; i++) {
            const p = tc.p[i];
            const ex = p.x / 0.5;
            const ey = (p.y - 1.42 - bd.position.y) / 0.46;
            const ez = (p.z - 0.66) / 0.5;
            const d = Math.hypot(ex, ey, ez);
            if (d < 1) {
              const k = 1 / Math.max(d, 1e-3);
              p.set(ex * k * 0.5, ey * k * 0.46 + 1.42 + bd.position.y, ez * k * 0.5 + 0.66);
            }
            if (p.y < 0.06) p.y = 0.06;
          }
          hair.ready = true;
        }
        // Write mane sheet
        const P = hair.mane.attributes.position.array as Float32Array;
        hair.strands.forEach((st, i) => {
          for (let j = 0; j < MANE_NODES; j++) {
            const q = st.chain.p[j];
            const k = (i * MANE_NODES + j) * 3;
            P[k] = q.x;
            P[k + 1] = q.y;
            P[k + 2] = q.z;
          }
        });
        hair.mane.attributes.position.needsUpdate = true;
        hair.mane.computeVertexNormals();
        // Tail: narrow at the dock, full by a third of the way, spreading a little at the end.
        hair.tail.set(hair.tailChain.p, (i) => {
          const u = i / (TAIL_N - 1);
          return 0.045 + 0.06 * s01(u, 0, 0.3) - 0.03 * s01(u, 0.6, 1);
        });
        // Reins: hands (body space) to bit rings (poll space), sagging.
        const hands = rider.current?.hands;
        if (hands) {
          _m.copy(bd.matrixWorld).invert().multiply(bones[3].matrixWorld);
          for (let k = 0; k < 2; k++) {
            const bit = _v.copy(built.bits[k]).applyMatrix4(_m);
            const hand = hands[k];
            const pts = REIN_PTS[k];
            const len = bit.distanceTo(hand);
            const sag = Math.max(0.02, 0.12 - len * 0.04);
            for (let i = 0; i < pts.length; i++) {
              const u = i / (pts.length - 1);
              pts[i].lerpVectors(hand, bit, u);
              pts[i].y -= Math.sin(Math.PI * u) * sag;
            }
            hair.reins.set(pts, () => [0.009, 0.006], k);
          }
        }
      };
    return {
      contacts: contacts.current,
      strideDelta: 0,
      bob: 0,
      update(dt, speed, t, turn = 0) {
        const s = state.current;
        contacts.current.length = 0;
        const k6 = 1 - Math.exp(-6 * dt);
        s.gaitSpeed += (Math.abs(speed) - s.gaitSpeed) * k6;
        if (dt > 0) s.acc += ((speed - s.lastSpeed) / dt - s.acc) * (1 - Math.exp(-8 * dt));
        s.lastSpeed = speed;
        s.turn += (turn - s.turn) * k6;
        const v = s.gaitSpeed;
        const w = gaitWeights(v);
        const g = blendGait(w);
        const moving = s01(v, 0.12, 1.1);
        const dPhase = (v / g.stride) * dt;
        this.strideDelta = dPhase;
        s.phase = (s.phase + dPhase * Math.sign(speed || 1)) % 1;
        if (s.phase < 0) s.phase += 1;
        const lope = w.canter + w.gallop; // 3/4-beat gaits rock the body
        const amp = Math.min(0.62, (g.duty * g.stride) / (2 * LEG_LEN));

        // Plant hooves on uneven ground: shift each leg by the terrain's offset from the body's plane.
        const rt = root.current;
        if (rt) rt.updateWorldMatrix(true, false);
        legs.current.forEach((leg, i) => {
          if (!leg.root || !leg.knee || !leg.fetlock) return;
          if (rt) {
            const spot = LEG_SPOTS[i].pos;
            _v.set(spot[0], 0, spot[2]).applyMatrix4(rt.matrixWorld);
            const dh = THREE.MathUtils.clamp(heightAt(_v.x, _v.z) - _v.y, -0.15, 0.12);
            s.plant[i] += (dh - s.plant[i]) * (1 - Math.exp(-12 * dt));
            leg.root.position.y = s.plant[i];
          }
          const hind = i >= 2;
          const lp = (s.phase + g.offsets[i]) % 1;
          const stance = lp < g.duty;
          let hip: number;
          let flex: number;
          let load = 0;
          if (stance) {
            const k = lp / g.duty;
            hip = lerp(amp, -amp, k);
            flex = 0;
            load = Math.sin(Math.PI * k);
          } else {
            const k = (lp - g.duty) / (1 - g.duty);
            hip = lerp(-amp, amp, 0.5 - 0.5 * Math.cos(Math.PI * k));
            flex = Math.sin(Math.PI * Math.pow(k, 0.8));
          }
          hip *= moving;
          flex *= moving;
          load *= moving;
          const big = w.canter * 0.6 + w.gallop;
          if (hind) {
            leg.root.rotation.x = hip * 0.85 - 0.32 + flex * 0.15;
            leg.knee.rotation.x = 0.32 + flex * (0.95 + 0.55 * big);
            leg.fetlock.rotation.x = -0.3 - flex * (0.7 + 0.5 * big) - load * 0.18 * (0.4 + big);
          } else {
            leg.root.rotation.x = hip + flex * 0.25 * big;
            leg.knee.rotation.x = -flex * (1.15 + 0.75 * big);
            leg.fetlock.rotation.x = -0.32 + flex * (0.9 + 0.4 * big) - load * 0.16 * (0.4 + big);
          }
          if (stance && !s.prevStance[i] && moving > 0.5 && leg.hoof) {
            contacts.current.push(leg.hoof.getWorldPosition(new THREE.Vector3()));
          }
          s.prevStance[i] = stance;
        });

        // Body: walk nods, trot bounces twice a stride, canter/gallop rock once a stride.
        const ph = s.phase * Math.PI * 2;
        const walkBob = Math.cos(2 * ph) * 0.02;
        const trotBob = Math.cos(2 * ph + 0.2 * Math.PI) * 0.055;
        const lopeBob = Math.cos(ph - 2 * Math.PI * 0.95) * (0.05 + 0.05 * w.gallop);
        const bob = (walkBob * w.walk + trotBob * w.trot + lopeBob * lope) * moving;
        const pitch = Math.cos(ph - 2 * Math.PI * 0.2) * (0.045 + 0.03 * w.gallop) * lope * moving;
        const roll = Math.sin(ph) * 0.022 * w.walk * moving;
        this.bob = bob;
        if (body.current) {
          body.current.position.y = bob - 0.03 * lope * moving;
          body.current.rotation.set(pitch, 0, roll);
        }
        // Neck: nods at walk, steady at trot, swings against the pitch at canter/gallop; reaches out at speed.
        const [, b1, b2, b3] = built.bones;
        const nod = (Math.cos(2 * ph - 0.6) * 0.05 * w.walk - pitch * 1.6 * lope) * moving;
        const idle = (1 - moving) * (Math.sin(t * 0.37) * 0.06 + Math.sin(t * 0.13) * 0.08);
        b1.rotation.x = -0.12 * w.trot - 0.2 * w.canter - 0.34 * w.gallop + nod * 0.6 + idle * 0.5;
        b2.rotation.x = -0.05 * w.trot - 0.08 * w.gallop + nod * 0.5 + idle * 0.6;
        b3.rotation.x = 0.06 * w.trot + 0.12 * w.gallop - nod * 0.3 + (1 - moving) * Math.sin(t * 0.23) * 0.06;
        const look = s.turn * 0.22 + (1 - moving) * Math.sin(t * 0.17) * 0.18;
        b1.rotation.y = look * 0.4;
        b2.rotation.y = look * 0.6;
        b3.rotation.y = look * 0.5;
        b3.rotation.z = -look * 0.2;

        rider.current?.update({ dt, walk: w.walk, trot: w.trot, canter: w.canter, gallop: w.gallop, moving, ph, pitch, bob, t, turn: s.turn });

        simulate(dt, speed, t);
      },
    };
    },
    [built, hair],
  );

  return (
    <group ref={root}>
      <group ref={body}>
        <primitive object={built.mesh} />
        {[...tack].map(([k, g]) => (
          <mesh key={k} geometry={g} material={kit[k as keyof Kit] as THREE.Material} castShadow={k !== "silver"} receiveShadow={k === "felt"} />
        ))}
        <Horseman ref={rider} />
        <mesh geometry={hair.reins.geo} material={kit.leather} frustumCulled={false} />
        {LEG_SPOTS.map((l, i) => (
          <group key={i} position={l.pos}>
            <Leg hind={l.hind} refs={legs.current[i]} geo={legGeo} mat={kit.coat} />
          </group>
        ))}
      </group>
      <mesh geometry={hair.mane} material={kit.hair} castShadow frustumCulled={false} />
      <mesh geometry={hair.tail.geo} material={kit.hair} castShadow frustumCulled={false} />
    </group>
  );
});

const REIN_PTS = [0, 1].map(() => Array.from({ length: 9 }, () => new THREE.Vector3()));
