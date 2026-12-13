"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { OVOO } from "@/lib/layout";
import { fieldStone, PartBuilder, spanMatrix } from "@/lib/merge";
import { useStore } from "@/lib/store";
import { heightAt } from "@/lib/terrain";
import { contactTexture, worldKit } from "@/lib/worldMaterials";

// Ovoo: conical stone cairn with a bundle of willow poles wrapped in blue khadag scarves. Marks the spawn.

// Per-stone colours: mostly warm greys, some ochre, a few with lichen.
const STONE_TINTS = ["#8f8a80", "#9c968b", "#7f7a72", "#a7a194", "#958b7a", "#8a8378", "#9a8b6e", "#858673", "#b0a99b"].map((c) => new THREE.Color(c));
const tintOf = (r: number) => STONE_TINTS[Math.floor(r * STONE_TINTS.length)];

/** Core colour: the stone grey at 75 %, darkened only in the bottom half metre (ground AO). */
function tintCore(g: THREE.CylinderGeometry, y0: number) {
  const p = g.attributes.position;
  const c = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const k = 0.62 * (0.55 + 0.45 * Math.min(1, (y0 + p.getY(i) + 0.2) / 0.7));
    c.set([0.3 * k, 0.27 * k, 0.22 * k], i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(c, 3));
  return g;
}

/** The stone cone, built at its true size from many hand-sized stones (not scaled-up boulders). */
function buildCairn(R: number) {
  const b = new PartBuilder();
  let seed = 21;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const RINGS = 12;
  const H = 4.4;
  for (let ring = 0; ring < RINGS; ring++) {
    const f = ring / RINGS;
    const rr = R * (1 - f) ** 0.85 + 0.25;
    const y = f * H;
    const n = Math.max(6, Math.round(rr * 8.5));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + ring * 0.6 + rnd() * 0.35;
      const s = 0.26 + rnd() * 0.24 - f * 0.08;
      const d = rr * (0.8 + rnd() * 0.2);
      b.add(
        "stoneTint",
        fieldStone(rnd() * 100, 2, tintOf(rnd())),
        [Math.cos(a) * d, y + s * 0.35, Math.sin(a) * d],
        [rnd() * 0.5, rnd() * 3, rnd() * 0.5],
        [s * (1.2 + rnd() * 0.5), s * (0.5 + rnd() * 0.25), s * (0.9 + rnd() * 0.3)],
      );
    }
    // stone-coloured core, so gaps between stones read as shadowed stone, not a void
    b.add("stoneTint", tintCore(new THREE.CylinderGeometry(rr * 0.8, rr * 0.86, H / RINGS + 0.05, 14), y), [0, y + H / RINGS / 2, 0]);
  }
  // Loose stones and offerings scattered around the foot, thinning outward
  for (let i = 0; i < 46; i++) {
    const a = rnd() * Math.PI * 2;
    const d = R + 0.4 + rnd() ** 2 * 2.2;
    const s = 0.12 + rnd() * 0.16;
    b.add("stoneTint", fieldStone(rnd() * 100, 1, tintOf(rnd())), [Math.cos(a) * d, s * 0.1, Math.sin(a) * d], [0, rnd() * 3, 0], [s * 1.3, s * 0.55, s]);
  }
  return b.build();
}

/** Bundle of willow sticks, tight at the base and fanning out at the top like a broom; modelled small, scaled by RIG_SCALE. */
function buildPoles() {
  const b = new PartBuilder();
  let seed = 9;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  b.addMatrix("darkWood", new THREE.CylinderGeometry(0.03, 0.06, 4.0, 6), new THREE.Matrix4().makeTranslation(0, 1.6 + 2.0, 0));
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + rnd() * 0.3;
    const r0 = 0.08 + rnd() * 0.12;
    const r1 = 0.35 + rnd() * 0.4;
    const top = 4.3 + rnd() * 0.9;
    const mid = 3.4;
    const p0: [number, number, number] = [Math.cos(a) * r0, 1.5, Math.sin(a) * r0];
    const p1: [number, number, number] = [Math.cos(a) * (r0 + 0.04), mid, Math.sin(a) * (r0 + 0.04)];
    const p2: [number, number, number] = [Math.cos(a) * r1, top, Math.sin(a) * r1];
    const mat = rnd() > 0.5 ? "rawWood" : "darkWood";
    const th = 0.018 + rnd() * 0.014;
    for (const [from, to, t0, t1] of [
      [p0, p1, th * 1.3, th],
      [p1, p2, th, th * 0.3],
    ] as const) {
      const { matrix, len } = spanMatrix(from, to);
      b.addMatrix(mat, new THREE.CylinderGeometry(t1, t0, len, 4), matrix);
    }
  }
  return b.build();
}

/** Cairn top is ~4.5 m; the pole rig rises to ~11 m. */
const RIG_SCALE = 2.1;
const RIG_Y = 3.6 - 1.6 * RIG_SCALE;

const silkBlue = new THREE.MeshStandardMaterial({ color: "#3f8fe0", roughness: 0.45 });
const silkWhite = new THREE.MeshStandardMaterial({ color: "#f4f1ea", roughness: 0.45 });

const SCARF_COLORS = ["#3f8fe0", "#2a72c9", "#6fb4f5", "#3f8fe0", "#f4f1ea", "#2a72c9", "#3f8fe0", "#e2b21b", "#5aa2ee", "#2a72c9", "#3f8fe0", "#f4f1ea", "#6fb4f5", "#2a72c9"];
const SCARF_LEN = 1.2;

/** Silk that ripples: a travelling wave down each ribbon, growing toward the free end. */
function silkMaterial() {
  const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.42, metalness: 0.0 });
  const uTime = { value: 0 };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uTime;
    const wave = `
      float sL = clamp(-position.y / ${SCARF_LEN.toFixed(1)}, 0.0, 1.0);
      float ph = float(gl_InstanceID) * 1.93;
      float amp = 0.1 * pow(sL, 1.3);
      float k = uTime * 5.2 - sL * 7.0 + ph;
      float wz = sin(k) * amp + sin(k * 0.53 + 1.7) * amp * 0.5;
      float dwz = (-7.0 * cos(k) - 3.7 * 0.5 * cos(k * 0.53 + 1.7)) * amp / ${SCARF_LEN.toFixed(1)};
      float wx = sin(uTime * 2.1 + ph - sL * 3.0) * 0.06 * sL;
    `;
    shader.vertexShader =
      "uniform float uTime;\n" +
      shader.vertexShader
        .replace("#include <beginnormal_vertex>", `${wave}\nvec3 objectNormal = normalize(vec3(0.0, dwz, 1.0));\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3(tangent.xyz);\n#endif`)
        .replace("#include <begin_vertex>", "vec3 transformed = vec3(position);\ntransformed.z += wz;\ntransformed.x += wx;");
  };
  m.customProgramCacheKey = () => "ovoo-silk";
  return { m, uTime };
}

export function Ovoo() {
  const kit = worldKit() as unknown as Record<string, THREE.Material>;
  const y = heightAt(OVOO.x, OVOO.z);
  const high = useStore((s) => s.quality) === "high";
  const parts = useMemo(() => buildCairn(OVOO.radius), []);
  const poles = useMemo(() => buildPoles(), []);

  // Scarves: long thin strips tied near the top, each a bent ribbon that flutters.
  const N = SCARF_COLORS.length;
  const ribbon = useMemo(() => {
    const g = new THREE.PlaneGeometry(0.11, SCARF_LEN, 1, 16);
    g.translate(0, -SCARF_LEN / 2, 0); // pivot at the tie point
    return g;
  }, []);
  const silk = useMemo(() => silkMaterial(), []);
  const scarves = useRef<THREE.InstancedMesh>(null);
  const o = useMemo(() => new THREE.Object3D(), []);
  const init = useRef(false);
  useFrame(({ clock }) => {
    const m = scarves.current;
    if (!m) return;
    if (!init.current) {
      const c = new THREE.Color();
      SCARF_COLORS.forEach((col, i) => m.setColorAt(i, c.set(col)));
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      init.current = true;
    }
    if (!useStore.getState().paused) silk.uTime.value = clock.elapsedTime;
    const t = silk.uTime.value;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      // Tied at different heights round the bundle; wind blows towards +x, so they stream east and lift in gusts.
      o.position.set(Math.cos(a) * 0.18, 3.0 + (i % 5) * 0.28, Math.sin(a) * 0.18);
      const gust = Math.sin(t * 0.7 + i * 0.4) * 0.12;
      o.rotation.set(Math.sin(t * 1.3 + i) * 0.08, -0.25 + (i % 4) * 0.1, 0.95 + gust + (i % 3) * 0.12);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  });

  return (
    <group position={[OVOO.x, y, OVOO.z]}>
      {[...parts].map(([k, g]) => (
        <mesh key={k} geometry={g} material={kit[k]} castShadow receiveShadow />
      ))}
      <group position={[0, RIG_Y, 0]} scale={RIG_SCALE}>
        {[...poles].map(([k, g]) => (
          <mesh key={k} geometry={g} material={kit[k]} castShadow />
        ))}
        {/* blue khadag wound round the bundle where the sticks are tied */}
        {[
          [2.1, 0.16, 0.3],
          [2.75, 0.18, 0.16],
          [3.3, 0.2, 0.2],
        ].map(([h, r, len], i) => (
          <mesh key={h} position={[0, h, 0]} material={i === 1 ? silkWhite : silkBlue} castShadow>
            <cylinderGeometry args={[r, r - 0.02, len, 12]} />
          </mesh>
        ))}
        <instancedMesh ref={scarves} args={[ribbon, silk.m, N]} castShadow />
      </group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.04, 0]} renderOrder={1} visible={high}>
        <planeGeometry args={[OVOO.radius * 3.4, OVOO.radius * 3.4]} />
        <meshBasicMaterial map={contactTexture()} transparent depthWrite={false} />
      </mesh>
    </group>
  );
}
