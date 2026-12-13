"use client";

import { useFrame } from "@react-three/fiber";
import { useCallback, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GER_SITES, gerSiteById } from "@/lib/layout";
import { PartBuilder } from "@/lib/merge";
import { useStore } from "@/lib/store";
import { heightAt, trackDistance } from "@/lib/terrain";
import { graniteStone, worldKit } from "@/lib/worldMaterials";
import { HORIZON } from "./SkyDome";
import { Herds } from "./Herds";
import { eagleParts } from "./Props";

const paused = () => useStore.getState().paused;

// ───────────────────────── Eagle circling over the Vision ger ─────────────────────────

function SoaringEagle() {
  const kit = worldKit() as unknown as Record<string, THREE.Material>;
  const body = useMemo(() => {
    const b = new PartBuilder();
    eagleParts(b, false);
    return b.build();
  }, []);
  const wingGeo = useMemo(() => {
    // Broad tapered wing with fingered tip, pivot at the shoulder (x = 0)
    const s = new THREE.Shape();
    s.moveTo(0, -0.18);
    s.lineTo(0.9, -0.22);
    s.lineTo(1.35, -0.05);
    s.lineTo(1.2, 0.1);
    s.lineTo(0, 0.22);
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.03, bevelEnabled: false });
    g.rotateX(Math.PI / 2);
    return g;
  }, []);
  const root = useRef<THREE.Group>(null);
  const wings = useRef<(THREE.Mesh | null)[]>([]);
  const site = gerSiteById.vision;
  const t = useRef(0);
  useFrame((_, dt) => {
    if (!paused()) t.current += dt;
    const T = t.current;
    // Wandering thermal loop: the radius breathes, so the turn tightens and opens like a real soar.
    const a = T * 0.15 + 0.35 * Math.sin(T * 0.05);
    const R = 17 + 6 * Math.sin(T * 0.07);
    const da = 0.15 + 0.0175 * Math.cos(T * 0.05); // turn rate (rad/s)
    const dR = 0.42 * Math.cos(T * 0.07);
    const y = 25 + 2.5 * Math.sin(T * 0.11);
    const climb = 0.275 * Math.cos(T * 0.11);
    if (root.current) {
      root.current.position.set(site.x + Math.cos(a) * R, y, site.z - 4 + Math.sin(a) * R);
      // Heading along the velocity; bank into the turn by v^2/r (coordinated turn); nose follows the climb.
      const vx = -Math.sin(a) * R * da + Math.cos(a) * dR;
      const vz = Math.cos(a) * R * da + Math.sin(a) * dR;
      const speed = Math.hypot(vx, vz);
      const bank = Math.atan((speed * da) / 9.8) * 2.2;
      root.current.rotation.set(Math.atan2(climb, speed) * 0.6, Math.atan2(vx, vz) + Math.PI, -bank, "YXZ");
    }
    // Mostly a fixed glide with a slight dihedral; every ~14 s, three deep beats.
    const cycle = T % 14;
    const beat = cycle < 1.6 ? Math.sin((cycle / 1.6) * Math.PI * 3) * 0.55 * Math.sin((cycle / 1.6) * Math.PI) : 0;
    const flap = 0.12 + beat + 0.02 * Math.sin(T * 1.7);
    wings.current.forEach((w, i) => w && (w.rotation.z = (i ? -1 : 1) * flap));
  });
  return (
    <group ref={root} scale={2.2}>
      {[...body].map(([k, g]) => (
        <mesh key={k} geometry={g} material={kit[k]} />
      ))}
      {[1, -1].map((s, i) => (
        <mesh key={s} ref={(el) => void (wings.current[i] = el)} geometry={wingGeo} material={kit.feather} position={[s * 0.12, 0.05, 0]} scale={[s, 1, 1]} />
      ))}
    </group>
  );
}

// ───────────────────────── Far mountain ring (beyond the terrain) ─────────────────────────

function FarRidge() {
  // Two distant ranges as soft silhouettes, colours pre-blended into the haze (aerial perspective):
  // the far one is almost sky, the nearer one a touch bluer and darker. Bases dissolve into HORIZON.
  const geo = useMemo(() => {
    const hz = new THREE.Color(HORIZON);
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const layers = [
      { R: 360, k: 1.0, seed: 0.0, tint: 0.16 },
      { R: 318, k: 0.75, seed: 2.3, tint: 0.3 },
    ];
    const N = 360;
    for (const L of layers) {
      const peak = new THREE.Color("#6f86a3").lerp(hz, 1 - L.tint);
      const snow = new THREE.Color("#eef3f8").lerp(hz, 0.45);
      const start = pos.length / 3;
      for (let i = 0; i <= N; i++) {
        const a = (i / N) * Math.PI * 2;
        const h =
          L.k * (34 + 22 * Math.sin(a * 5 + 0.7 + L.seed) * Math.sin(a * 3 + 2 - L.seed) + 11 * Math.sin(a * 13 + L.seed) + 5 * Math.sin(a * 31 + 1) + 2.5 * Math.sin(a * 67 + L.seed));
        const top = Math.max(10, h);
        const x = Math.cos(a) * L.R;
        const z = Math.sin(a) * L.R;
        pos.push(x, top, z, x, -12, z);
        const c = top > 46 ? peak.clone().lerp(snow, Math.min(1, (top - 46) / 10)) : peak;
        col.push(c.r, c.g, c.b, hz.r, hz.g, hz.b);
        if (i < N) {
          const v = start + i * 2;
          idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    return g;
  }, []);
  return (
    <mesh geometry={geo} frustumCulled={false} renderOrder={-0.5}>
      <meshBasicMaterial vertexColors fog={false} side={THREE.DoubleSide} />
    </mesh>
  );
}

// ───────────────────────── Scattered rocks (1 draw call) ─────────────────────────

// Joint planes (unit normal, distance): granite splits along flat faces, so each stone gets a few cut sides.
const CUTS: [number, number, number, number][] = [
  [0.8, 0.36, 0.48, 0.78],
  [-0.6, 0.48, -0.64, 0.72],
  [0.0, 1.0, 0.0, 0.84],
  [-0.48, -0.36, 0.8, 0.75],
];

/** A weathered fieldstone: subdivided icosahedron pushed out by sine-noise, then cut by joint planes. */
function boulderGeometry() {
  const ico = new THREE.IcosahedronGeometry(1, 3);
  ico.deleteAttribute("normal"); // weld by position only, so normals come out smooth
  ico.deleteAttribute("uv");
  const g = mergeVertices(ico);
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n =
      0.16 * Math.sin(v.x * 2.1 + 1.3) * Math.sin(v.y * 1.7 + 0.4) * Math.sin(v.z * 2.3 + 2.1) +
      0.07 * Math.sin(v.x * 5.3 + v.z * 3.1) * Math.sin(v.y * 4.7 + 1.9) +
      0.025 * Math.sin(v.x * 11.0 + v.y * 9.0 - v.z * 7.0);
    v.multiplyScalar(1 + n);
    v.y = v.y > 0 ? v.y * 0.85 : v.y; // flatter crown, like a stone worn by wind
    for (const [nx, ny, nz, c] of CUTS) {
      const d = v.x * nx + v.y * ny + v.z * nz - c;
      if (d > 0) v.set(v.x - nx * d, v.y - ny * d, v.z - nz * d);
    }
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/** Granite (shared with the fire pit and ovoo) that darkens and greens toward its foot. */
function rockMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: "#8c867c", roughness: 0.92 });
  graniteStone(m, "steppe-rock");
  const g = m.onBeforeCompile;
  m.onBeforeCompile = (sh, r) => {
    g(sh, r);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aGround;\nattribute float aSize;\nvarying float vFoot;")
      .replace(
        "#include <worldpos_vertex>",
        "#include <worldpos_vertex>\n{ vec4 wp = modelMatrix * instanceMatrix * vec4(transformed, 1.0); vFoot = 1.0 - smoothstep(0.0, 0.45 * aSize, wp.y - aGround); }",
      );
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vFoot;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.25, 0.14), vFoot * 0.6);");
  };
  m.customProgramCacheKey = () => "steppe-rock";
  return m;
}

function Rocks() {
  const { geo, mat, mats } = useMemo(() => {
    const geo = boulderGeometry();
    const ground: number[] = [];
    const size: number[] = [];
    const mats: THREE.Matrix4[] = [];
    const o = new THREE.Object3D();
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const blocked = (x: number, z: number) =>
      trackDistance(x, z) < 3 || GER_SITES.some((g) => Math.hypot(x - g.x, z - g.z) < g.radius + 6);
    // Stones lie in small groups (one outcrop broken apart), not spread evenly over the plain.
    for (let groups = 0; groups < 15; ) {
      const a = rnd() * Math.PI * 2;
      const r = 14 + rnd() * 92;
      const cx = Math.cos(a) * r;
      const cz = Math.sin(a) * r;
      if (blocked(cx, cz)) continue;
      groups++;
      const count = 2 + Math.floor(rnd() * 4);
      for (let k = 0; k < count; k++) {
        const ka = rnd() * Math.PI * 2;
        const kr = k === 0 ? 0 : 0.8 + rnd() * 2.2;
        const x = cx + Math.cos(ka) * kr;
        const z = cz + Math.sin(ka) * kr;
        if (blocked(x, z)) continue;
        // First stone of a group is the big parent block; the rest are smaller pieces.
        const s = k === 0 ? 0.8 + rnd() * 0.7 : 0.4 + rnd() * rnd() * 0.8;
        const sy = s * (0.55 + rnd() * 0.25);
        const h = heightAt(x, z);
        // Sink 20–30 % of the stone's height into the ground, with a random lean.
        o.position.set(x, h + sy * (1 - 2 * (0.2 + rnd() * 0.1)), z);
        o.rotation.set((rnd() - 0.5) * 0.5, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.5);
        o.scale.set(s * (1 + rnd() * 0.5), sy, s * (0.8 + rnd() * 0.3));
        o.updateMatrix();
        ground.push(h);
        size.push(s);
        mats.push(o.matrix.clone());
      }
    }
    geo.setAttribute("aGround", new THREE.InstancedBufferAttribute(new Float32Array(ground), 1));
    geo.setAttribute("aSize", new THREE.InstancedBufferAttribute(new Float32Array(size), 1));
    return { geo, mat: rockMaterial(), mats };
  }, []);
  const ref = useCallback(
    (m: THREE.InstancedMesh | null) => {
      if (!m) return;
      mats.forEach((x, i) => m.setMatrixAt(i, x));
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    },
    [mats],
  );
  return <instancedMesh ref={ref} args={[geo, mat, mats.length]} castShadow receiveShadow />;
}

export function Life() {
  const high = useStore((s) => s.quality) === "high";
  return (
    <>
      <Herds />
      {high && <SoaringEagle />}
      <FarRidge />
      <Rocks />
    </>
  );
}
