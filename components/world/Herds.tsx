"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { GER_SITES, OVOO } from "@/lib/layout";
import { riderPose } from "@/lib/rider";
import { useStore } from "@/lib/store";
import { heightAt } from "@/lib/terrain";
import { contactTexture } from "@/lib/worldMaterials";

// The five snouts of the steppe: horses, camels, cattle, sheep and goats.
// Each species is ONE instanced draw call. Legs swing and heads dip to graze in the vertex
// shader, driven by a per-instance (phase, stride amplitude, graze) attribute.

// ───────────────────────── Geometry builder with vertex colours + rig tags ─────────────────────────

type Rig = { kind: 0 | 1 | 2; py: number; pz: number; off: number }; // 0 body, 1 leg, 2 head
const BODY: Rig = { kind: 0, py: 0, pz: 0, off: 0 };

class AnimalBuilder {
  private geos: THREE.BufferGeometry[] = [];
  private o = new THREE.Object3D();

  add(
    geo: THREE.BufferGeometry,
    shade: number, // multiplies the instance coat colour: 1 = coat, <1 = darker points
    pos: [number, number, number],
    rot: [number, number, number] = [0, 0, 0],
    scale: [number, number, number] | number = 1,
    rig: Rig = BODY,
    tint: [number, number, number] = [1, 1, 1],
  ) {
    this.o.position.set(...pos);
    this.o.rotation.set(...rot);
    if (typeof scale === "number") this.o.scale.setScalar(scale);
    else this.o.scale.set(...scale);
    this.o.updateMatrix();
    const g = (geo.index ? geo.toNonIndexed() : geo.clone()).applyMatrix4(this.o.matrix);
    for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal") g.deleteAttribute(name);
    const n = g.attributes.position.count;
    const color = new Float32Array(n * 3);
    const rigA = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      color.set([tint[0] * shade, tint[1] * shade, tint[2] * shade], i * 3);
      rigA.set([rig.kind, rig.py, rig.pz, rig.off], i * 4);
    }
    g.setAttribute("color", new THREE.BufferAttribute(color, 3));
    g.setAttribute("aRig", new THREE.BufferAttribute(rigA, 4));
    this.geos.push(g);
    geo.dispose();
    return this;
  }

  /** Tapered limb from a to b (capsule-like: cylinder plus end spheres). Smooth organic forms. */
  limb(a: V3, b: V3, r0: number, r1: number, shade: number, rig: Rig = BODY, tint?: [number, number, number], seg = 8, caps = 3) {
    const va = new THREE.Vector3(...a);
    const vb = new THREE.Vector3(...b);
    const dir = vb.clone().sub(va);
    const len = dir.length();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    const e = new THREE.Euler().setFromQuaternion(q);
    const mid = va.clone().add(vb).multiplyScalar(0.5);
    this.add(new THREE.CylinderGeometry(r1, r0, len, seg, 1, true), shade, [mid.x, mid.y, mid.z], [e.x, e.y, e.z], 1, rig, tint);
    // caps: bit 1 rounds the a end, bit 2 the b end (skip ends another part already hides)
    if (caps & 1) this.add(new THREE.SphereGeometry(r0, seg, 4), shade, a, [0, 0, 0], 1, rig, tint);
    if (caps & 2) this.add(new THREE.SphereGeometry(r1, seg, 4), shade, b, [0, 0, 0], 1, rig, tint);
    return this;
  }

  /** Ellipsoid blob; `lumpy` > 0 roughens it (wool, hair). */
  blob(pos: V3, radii: V3, shade: number, rig: Rig = BODY, tint?: [number, number, number], lumpy = 0, seg = 11) {
    const g = new THREE.SphereGeometry(1, seg, Math.round(seg * 0.7));
    if (lumpy) {
      const p = g.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i);
        const y = p.getY(i);
        const z = p.getZ(i);
        const n = Math.sin(x * 9.1 + y * 3.3) * Math.sin(y * 8.7 - z * 2.9) * Math.sin(z * 9.7 + x * 4.1);
        const k = 1 + lumpy * n;
        p.setXYZ(i, x * k, y * k, z * k);
      }
      g.computeVertexNormals();
    }
    return this.add(g, shade, pos, [0, 0, 0], radii, rig, tint);
  }

  /** Four legs from hips/shoulders at height py down to the ground, trot-like diagonal pairs. */
  legs(spots: [number, number][], py: number, r: number, shade: number, hoof = 0.3, knee = 0.5) {
    spots.forEach(([x, z], i) => {
      const rig: Rig = { kind: 1, py, pz: z, off: i === 0 || i === 3 ? 0 : 0.5 };
      const kneeY = py * knee;
      // Thigh/shoulder muscle, part of the body so the leg reads as growing out of it.
      this.blob([x * 0.85, py - r * 0.2, z], [r * 1.25, r * 2.3, r * 2.1], 1, BODY, undefined, 0, 7);
      this.limb([x, py, z], [x, kneeY, z + 0.01], r, r * 0.62, shade, rig, undefined, 6, 2);
      this.limb([x, kneeY, z + 0.01], [x, 0.06, z], r * 0.6, r * 0.55, shade, rig, undefined, 5, 0);
      this.add(new THREE.CylinderGeometry(r * 0.6, r * 0.75, 0.08, 6), hoof, [x, 0.04, z], [0, 0, 0], 1, rig);
    });
    return this;
  }

  build() {
    const g = mergeGeometries(this.geos, false)!;
    this.geos.forEach((x) => x.dispose());
    // Baked ambient occlusion: darker belly and lower legs, lighter back.
    g.computeBoundingBox();
    const top = g.boundingBox!.max.y;
    const p = g.attributes.position as THREE.BufferAttribute;
    const n = g.attributes.normal as THREE.BufferAttribute;
    const c = g.attributes.color as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const up = THREE.MathUtils.smoothstep(n.getY(i), -0.7, 0.8);
      const h = THREE.MathUtils.smoothstep(p.getY(i), 0, top * 0.55);
      const k = (0.62 + 0.38 * up) * (0.7 + 0.3 * h);
      c.setXYZ(i, c.getX(i) * k, c.getY(i) * k, c.getZ(i) * k);
    }
    g.computeBoundingSphere();
    return g;
  }
}

type V3 = [number, number, number];
const head = (py: number, pz: number): Rig => ({ kind: 2, py, pz, off: 0 });
const DARK: [number, number, number] = [0.55, 0.45, 0.38];

function sheep() {
  // Mongolian fat-tailed sheep: woolly white body, dark head, broad fat tail.
  const b = new AnimalBuilder();
  b.blob([0, 0.66, 0.02], [0.34, 0.31, 0.52], 1, BODY, undefined, 0.06, 17);
  b.blob([0, 0.6, 0.5], [0.19, 0.2, 0.13], 0.96, BODY, undefined, 0.05); // fat tail
  const H = head(0.74, -0.42);
  b.blob([0, 0.78, -0.42], [0.17, 0.17, 0.16], 1, H, undefined, 0.08); // wool at the poll
  b.limb([0, 0.78, -0.5], [0, 0.66, -0.7], 0.105, 0.07, 0.3, H, DARK);
  for (const s of [-1, 1]) b.blob([s * 0.12, 0.76, -0.52], [0.09, 0.03, 0.045], 0.3, H, DARK, 0, 8); // drooping ears
  b.legs([[-0.15, -0.3], [0.15, -0.3], [-0.15, 0.3], [0.15, 0.3]], 0.5, 0.045, 0.3, 0.12);
  return b.build();
}

function goat() {
  // Cashmere goat: lean body, long hair hanging below, swept-back horns, beard, upright tail.
  const b = new AnimalBuilder();
  b.blob([0, 0.74, 0], [0.22, 0.24, 0.46], 1);
  b.blob([0, 0.62, 0.02], [0.2, 0.16, 0.42], 0.92, BODY, undefined, 0.06, 14); // long hair under the belly
  b.limb([0, 0.82, 0.42], [0, 0.98, 0.5], 0.04, 0.02, 0.9); // tail
  const H = head(0.86, -0.38);
  b.limb([0, 0.82, -0.36], [0, 1.08, -0.56], 0.1, 0.075, 1, H); // neck
  b.limb([0, 1.1, -0.58], [0, 0.98, -0.76], 0.075, 0.05, 1, H); // head
  b.limb([0, 0.95, -0.72], [0, 0.82, -0.7], 0.03, 0.012, 0.5, H); // beard
  for (const s of [-1, 1]) {
    b.limb([s * 0.05, 1.16, -0.58], [s * 0.09, 1.32, -0.48], 0.022, 0.016, 0.75, H, [0.85, 0.8, 0.7], 6);
    b.limb([s * 0.09, 1.32, -0.48], [s * 0.13, 1.33, -0.34], 0.016, 0.008, 0.75, H, [0.85, 0.8, 0.7], 6);
    b.blob([s * 0.09, 1.1, -0.56], [0.06, 0.02, 0.03], 1, H, undefined, 0, 8);
  }
  b.legs([[-0.12, -0.3], [0.12, -0.3], [-0.12, 0.3], [0.12, 0.3]], 0.58, 0.04, 0.7, 0.15);
  return b.build();
}

function cow() {
  // Yak-like Mongolian cattle: shoulder hump, low head, long hair skirt, bushy tail.
  const b = new AnimalBuilder();
  b.blob([0, 1.0, 0.05], [0.44, 0.46, 0.88], 1);
  b.blob([0, 1.2, -0.4], [0.36, 0.34, 0.42], 1); // shoulder hump
  b.blob([0, 0.82, 0.0], [0.36, 0.26, 0.7], 0.82, BODY, undefined, 0.07, 14); // shaggy belly hair
  b.limb([0, 1.1, 0.85], [0, 0.6, 1.0], 0.05, 0.04, 0.9);
  b.blob([0, 0.55, 1.0], [0.06, 0.12, 0.06], 0.6, BODY, undefined, 0.1, 8); // tail brush
  const H = head(1.05, -0.72);
  b.limb([0, 1.05, -0.75], [0, 0.95, -1.08], 0.24, 0.17, 1, H); // neck
  b.limb([0, 0.98, -1.08], [0, 0.82, -1.3], 0.16, 0.11, 0.95, H); // head
  b.blob([0, 0.78, -1.34], [0.1, 0.07, 0.06], 0.55, H, [1, 0.85, 0.8], 0, 8); // muzzle
  for (const s of [-1, 1]) {
    b.limb([s * 0.12, 1.08, -1.05], [s * 0.3, 1.16, -1.02], 0.035, 0.025, 0.95, H, [0.95, 0.9, 0.75], 6);
    b.limb([s * 0.3, 1.16, -1.02], [s * 0.33, 1.32, -0.98], 0.025, 0.01, 0.95, H, [0.95, 0.9, 0.75], 6);
    b.blob([s * 0.16, 1.0, -1.0], [0.08, 0.03, 0.05], 1, H, undefined, 0, 8);
  }
  b.legs([[-0.22, -0.5], [0.22, -0.5], [-0.22, 0.55], [0.22, 0.55]], 0.8, 0.1, 0.85, 0.2);
  return b.build();
}

function camel() {
  // Bactrian: two humps with shaggy tops, U-shaped neck, throat beard, long legs.
  const b = new AnimalBuilder();
  b.blob([0, 1.6, 0], [0.42, 0.4, 0.8], 1);
  for (const z of [-0.32, 0.3]) {
    b.blob([0, 1.86, z], [0.27, 0.34, 0.3], 1);
    b.blob([0, 2.08, z], [0.17, 0.12, 0.2], 0.85, BODY, undefined, 0.12, 12); // shaggy hump tops
  }
  b.limb([0, 1.72, 0.78], [0, 1.3, 0.9], 0.04, 0.03, 0.6);
  const H = head(1.65, -0.62);
  b.limb([0, 1.65, -0.62], [0, 1.45, -1.0], 0.2, 0.14, 1, H); // lower neck, forward and down
  b.limb([0, 1.45, -1.0], [0, 1.95, -1.22], 0.14, 0.1, 1, H); // upper neck, rising
  b.blob([0, 1.45, -0.9], [0.14, 0.2, 0.16], 0.62, H, undefined, 0.12, 10); // throat beard
  b.limb([0, 2.0, -1.22], [0, 1.92, -1.55], 0.12, 0.08, 1, H); // head
  for (const s of [-1, 1]) b.blob([s * 0.08, 2.08, -1.18], [0.03, 0.06, 0.03], 1, H, undefined, 0, 8);
  b.legs([[-0.22, -0.45], [0.22, -0.45], [-0.22, 0.5], [0.22, 0.5]], 1.4, 0.1, 0.9, 0.55, 0.5);
  return b.build();
}

function horse() {
  // Mongolian horse: stocky barrel, short legs, big head, thick neck, heavy mane and tail.
  const b = new AnimalBuilder();
  b.blob([0, 1.07, 0], [0.34, 0.38, 0.84], 1, BODY, undefined, 0, 14);
  b.limb([0, 1.15, 0.72], [0, 0.45, 0.92], 0.09, 0.07, 0.3, BODY, undefined, 6); // tail
  const H = head(1.25, -0.55);
  b.limb([0, 1.2, -0.55], [0, 1.6, -0.92], 0.23, 0.16, 1, H); // neck
  b.add(new THREE.SphereGeometry(1, 10, 7), 0.3, [0, 1.58, -0.7], [0.82, 0, 0], [0.07, 0.1, 0.32], H); // mane along the crest
  b.limb([0, 1.63, -0.98], [0, 1.27, -1.33], 0.15, 0.1, 1, H); // head: big, as on the stocky Mongolian breed
  b.blob([0, 1.25, -1.35], [0.092, 0.08, 0.08], 0.5, H, undefined, 0, 8); // muzzle
  for (const s of [-1, 1]) b.limb([s * 0.07, 1.72, -0.95], [s * 0.09, 1.85, -0.92], 0.034, 0.012, 1, H, undefined, 5);
  b.legs([[-0.18, -0.48], [0.18, -0.48], [-0.18, 0.5], [0.18, 0.5]], 0.85, 0.105, 0.9, 0.12, 0.42); // thick legs, short cannons
  return b.build();
}

// ───────────────────────── Shared animated material ─────────────────────────

function animalMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader =
      "attribute vec4 aRig;\nattribute vec3 aGait;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        if (aRig.x > 0.5) {
          // legs swing (kind 1) about the hip; heads dip to graze (kind 2) about the neck base
          float ang = aRig.x < 1.5 ? sin(aGait.x + aRig.w * 6.2831853) * aGait.y : -aGait.z * 0.95;
          float c = cos(ang), s = sin(ang);
          vec2 r = vec2(transformed.y - aRig.y, transformed.z - aRig.z);
          transformed.y = aRig.y + r.x * c - r.y * s;
          transformed.z = aRig.z + r.x * s + r.y * c;
        }`,
      );
  };
  m.customProgramCacheKey = () => "steppe-animal-rig";
  return m;
}

// ───────────────────────── Species + behaviour ─────────────────────────

type Species = {
  key: string;
  build: () => THREE.BufferGeometry;
  count: [number, number]; // [high, low]
  center: { x: number; z: number };
  spread: number;
  walk: number;
  run: number;
  flee: number;
  stride: number; // world units per gait cycle
  amp: number; // leg swing (rad) at walking pace
  scale: [number, number];
  coats: string[];
  grazes: boolean;
};

export const SPECIES: Species[] = [
  {
    key: "horses",
    build: horse,
    count: [12, 7],
    center: { x: 64, z: -18 },
    spread: 13,
    walk: 1.1,
    run: 9,
    flee: 9,
    stride: 2.4,
    amp: 0.45,
    scale: [0.92, 1.05],
    coats: ["#7a5236", "#5a3a26", "#94704c", "#bba07a", "#3b2a22", "#cfc8bc", "#8a6446", "#2e2622"],
    grazes: true,
  },
  {
    key: "camels",
    build: camel,
    count: [6, 4],
    center: { x: -66, z: -20 },
    spread: 9,
    walk: 0.8,
    run: 3.2,
    flee: 7,
    stride: 2.8,
    amp: 0.32,
    scale: [0.95, 1.05],
    coats: ["#a68660", "#8f7352", "#b8996e", "#7e6448"],
    grazes: false,
  },
  {
    key: "cattle",
    build: cow,
    count: [9, 5],
    center: { x: 22, z: 20 },
    spread: 8,
    walk: 0.6,
    run: 2.8,
    flee: 6,
    stride: 1.8,
    amp: 0.3,
    scale: [0.9, 1.08],
    coats: ["#4a382c", "#2e2622", "#5c4836", "#d8d0c4", "#6b5440", "#3a2e26"],
    grazes: true,
  },
  {
    key: "sheep",
    build: sheep,
    count: [26, 14],
    center: { x: -28, z: 32 },
    spread: 11,
    walk: 0.7,
    run: 3.4,
    flee: 7,
    stride: 0.9,
    amp: 0.4,
    scale: [0.9, 1.1],
    coats: ["#f2ede2", "#e8dfcc", "#f5f1e8", "#d9cdb4"],
    grazes: true,
  },
  {
    key: "goats",
    build: goat,
    count: [14, 8],
    center: { x: -20, z: 40 },
    spread: 10,
    walk: 0.8,
    run: 4,
    flee: 8,
    stride: 1.0,
    amp: 0.42,
    scale: [0.9, 1.05],
    coats: ["#3b302a", "#7a5a3c", "#efe9dc", "#5c4632", "#a8875f"],
    grazes: true,
  },
];

const OBSTACLES = [...GER_SITES, OVOO];

type Animal = { x: number; z: number; yaw: number; speed: number; tx: number; tz: number; timer: number; phase: number; graze: number; grazeT: number; scale: number };

function Herd({ sp, count }: { sp: Species; count: number }) {
  const mesh = useRef<THREE.InstancedMesh>(null);
  const shadow = useRef<THREE.InstancedMesh>(null);
  const { geometry, material, gait, foot, shadowGeo, shadowMat } = useMemo(() => {
    const geometry = sp.build();
    const gait = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("aGait", gait);
    // Soft contact shadow under each animal: the shadow map only covers the area near the rider.
    const bb = geometry.boundingBox!;
    const foot = [(bb.max.x - bb.min.x) * 1.9, (bb.max.z - bb.min.z) * 1.05];
    const shadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({ map: contactTexture(), transparent: true, opacity: 0.65, depthWrite: false });
    return { geometry, material: animalMaterial(), gait, foot, shadowGeo, shadowMat };
  }, [sp, count]);

  const sim = useMemo(() => {
    let seed = sp.key.length * 7919 + 13;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const animals: Animal[] = Array.from({ length: count }, () => {
      const a = rnd() * Math.PI * 2;
      const d = Math.sqrt(rnd()) * sp.spread;
      const x = sp.center.x + Math.cos(a) * d;
      const z = sp.center.z + Math.sin(a) * d;
      return { x, z, yaw: rnd() * 6.28, speed: 0, tx: x, tz: z, timer: rnd() * 6, phase: rnd() * 6, graze: 0, grazeT: rnd() * 8, scale: sp.scale[0] + rnd() * (sp.scale[1] - sp.scale[0]) };
    });
    return { animals, rnd, colored: false, o: new THREE.Object3D() };
  }, [sp, count]);

  useFrame((_, rawDt) => {
    const m = mesh.current;
    if (!m) return;
    const { animals, rnd, o } = sim;
    if (!sim.colored) {
      const c = new THREE.Color();
      animals.forEach((_, i) => m.setColorAt(i, c.set(sp.coats[Math.floor(rnd() * sp.coats.length)])));
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      sim.colored = true;
    }
    const dt = useStore.getState().paused ? 0 : Math.min(rawDt, 0.05);
    const g = gait.array as Float32Array;
    animals.forEach((a, i) => {
      a.timer -= dt;
      const dxh = a.x - riderPose.x;
      const dzh = a.z - riderPose.z;
      const dh = Math.hypot(dxh, dzh);
      let want = 0;
      if (dh < sp.flee && Math.abs(riderPose.speed) > 1.5) {
        a.tx = a.x + (dxh / dh) * sp.flee;
        a.tz = a.z + (dzh / dh) * sp.flee;
        want = sp.run;
        a.timer = 1.5;
      } else if (a.timer <= 0) {
        // Wander inside the home range, drifting back if a scare pushed them out
        const ang = rnd() * Math.PI * 2;
        const d = Math.sqrt(rnd()) * sp.spread;
        a.tx = sp.center.x + Math.cos(ang) * d;
        a.tz = sp.center.z + Math.sin(ang) * d;
        a.timer = 5 + rnd() * 9;
      }
      const dx = a.tx - a.x;
      const dz = a.tz - a.z;
      const dist = Math.hypot(dx, dz);
      if (!want && dist > 0.6) want = sp.walk;
      a.speed += (want - a.speed) * (1 - Math.exp(-2.5 * dt));
      if (dist > 0.05 && a.speed > 0.05) {
        let dy = Math.atan2(-dx, -dz) - a.yaw;
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        a.yaw += dy * (1 - Math.exp(-3 * dt));
      }
      a.x += -Math.sin(a.yaw) * a.speed * dt;
      a.z += -Math.cos(a.yaw) * a.speed * dt;
      for (const s of OBSTACLES) {
        const gx = a.x - s.x;
        const gz = a.z - s.z;
        const gd = Math.hypot(gx, gz);
        if (gd < s.radius + 1.2) {
          a.x = s.x + (gx / gd) * (s.radius + 1.2);
          a.z = s.z + (gz / gd) * (s.radius + 1.2);
        }
      }
      a.phase += (a.speed / sp.stride) * Math.PI * 2 * dt;
      // Graze when standing: head eases down and up on its own rhythm
      a.grazeT += dt;
      const grazeWant = sp.grazes && a.speed < 0.15 ? (Math.sin(a.grazeT * 0.45) > -0.2 ? 1 : 0) : 0;
      a.graze += (grazeWant - a.graze) * (1 - Math.exp(-2 * dt));
      const moving = Math.min(1, a.speed / sp.walk);
      g[i * 3] = a.phase;
      g[i * 3 + 1] = sp.amp * moving * (a.speed > sp.walk * 1.5 ? 1.5 : 1);
      g[i * 3 + 2] = a.graze;
      const bob = Math.abs(Math.sin(a.phase)) * 0.04 * moving * a.scale;
      const gy = heightAt(a.x, a.z);
      o.position.set(a.x, gy + bob, a.z);
      o.rotation.set(0, a.yaw, 0);
      o.scale.setScalar(a.scale);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
      if (shadow.current) {
        o.position.y = gy + 0.04;
        o.scale.set(foot[0] * a.scale, 1, foot[1] * a.scale);
        o.updateMatrix();
        shadow.current.setMatrixAt(i, o.matrix);
      }
    });
    m.instanceMatrix.needsUpdate = true;
    if (shadow.current) shadow.current.instanceMatrix.needsUpdate = true;
    gait.needsUpdate = true;
  });

  // Herds roam, so skip per-frame bounds work: always draw (one call per species, plus one for the shadows).
  return (
    <>
      <instancedMesh ref={mesh} args={[geometry, material, count]} castShadow receiveShadow frustumCulled={false} />
      <instancedMesh ref={shadow} args={[shadowGeo, shadowMat, count]} frustumCulled={false} renderOrder={1} />
    </>
  );
}

export function Herds() {
  const high = useStore((s) => s.quality) === "high";
  return (
    <>
      {SPECIES.map((sp) => (
        <Herd key={`${sp.key}-${high}`} sp={sp} count={sp.count[high ? 0 : 1]} />
      ))}
    </>
  );
}
