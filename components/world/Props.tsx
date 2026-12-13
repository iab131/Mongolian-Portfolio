"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import type { GerId } from "@/content/types";
import { gerSiteById } from "@/lib/layout";
import { PartBuilder, spanMatrix } from "@/lib/merge";
import { useStore } from "@/lib/store";
import { heightAt } from "@/lib/terrain";
import { contactTexture, worldKit } from "@/lib/worldMaterials";
import { WIND } from "./Particles";

// One signature prop beside each ger (east side), so each camp reads differently from a distance.

type Built = Map<string, THREE.BufferGeometry>;

/** Soft dark ground blob under a prop (high tier), stretched to its footprint. */
export function ContactShadow({ size, opacity = 1 }: { size: [number, number]; opacity?: number }) {
  const high = useStore((st) => st.quality) === "high";
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.04, 0]} renderOrder={1} visible={high}>
      <planeGeometry args={size} />
      <meshBasicMaterial map={contactTexture()} transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
}

function Merged({ parts, pos, rotY = 0, shadow }: { parts: Built; pos: [number, number, number]; rotY?: number; shadow: [number, number] }) {
  const kit = worldKit() as unknown as Record<string, THREE.Material>;
  return (
    <group position={pos} rotation={[0, rotY, 0]}>
      {[...parts].map(([k, g]) => (
        <mesh key={k} geometry={g} material={kit[k]} castShadow receiveShadow />
      ))}
      <ContactShadow size={shadow} />
    </group>
  );
}

/** Golden eagle body (the flying eagle in Life.tsx); wings optional, folded. Faces -z. */
export function eagleParts(b: PartBuilder, folded: boolean) {
  b.add("feather", new THREE.SphereGeometry(0.22, 8, 6), [0, 0, 0], [0, 0, 0], [0.8, 0.85, 1.5]);
  b.add("featherLight", new THREE.SphereGeometry(0.13, 8, 6), [0, 0.18, -0.26], [0, 0, 0], [0.9, 0.95, 1.05]);
  b.add("beak", new THREE.ConeGeometry(0.045, 0.14, 5), [0, 0.15, -0.42], [-Math.PI / 2 - 0.4, 0, 0]);
  b.add("feather", new THREE.SphereGeometry(1, 10, 6), [0, -0.03, 0.4], [0.15, 0, 0], [0.12, 0.022, 0.24]); // fanned tail
  if (folded) {
    for (const s of [-1, 1]) {
      b.add("feather", new THREE.SphereGeometry(1, 10, 8), [s * 0.15, 0.0, 0.1], [0.25, 0, s * 0.1], [0.05, 0.17, 0.34]); // folded wing
    }
  }
}

function buildHitchingPost() {
  const b = new PartBuilder();
  // Uyaa: two forked posts and a rail, with a rope line for tying horses
  for (const x of [-1.4, 1.4]) {
    b.add("rawWood", new THREE.CylinderGeometry(0.07, 0.1, 1.45, 6), [x, 0.66, 0], [0, 0, x * 0.015]);
    b.add("darkWood", new THREE.CylinderGeometry(0.11, 0.12, 0.1, 6), [x, 0.02, 0]);
  }
  b.add("rawWood", new THREE.CylinderGeometry(0.05, 0.05, 3.2, 6), [0, 1.3, 0], [0, 0, Math.PI / 2]);
  for (const x of [-0.9, -0.2]) {
    const { matrix, len } = spanMatrix([x, 1.28, 0.03], [x + 0.12, 0.75, 0.25]);
    b.addMatrix("rope", new THREE.CylinderGeometry(0.012, 0.012, len, 4), matrix); // tether ends hanging loose
  }
  // A spare painted saddle resting on the rail, with blue felt cloth
  b.add("paintedWood", new THREE.BoxGeometry(0.42, 0.1, 0.5), [0.6, 1.42, 0]);
  b.add("paintedWood", new THREE.BoxGeometry(0.36, 0.22, 0.07), [0.6, 1.54, -0.22], [0.25, 0, 0]);
  b.add("paintedWood", new THREE.BoxGeometry(0.4, 0.2, 0.07), [0.6, 1.53, 0.24], [-0.3, 0, 0]);
  b.add("saddleCloth", new THREE.BoxGeometry(0.9, 0.04, 0.62), [0.6, 1.36, 0], [0, 0, 0]);
  for (const s of [-1, 1]) b.add("saddleCloth", new THREE.BoxGeometry(0.62, 0.46, 0.03), [0.6, 1.14, s * 0.31], [s * 0.08, 0, 0]);
  b.add("rope", new THREE.TorusGeometry(0.14, 0.02, 4, 10), [-1.2, 1.1, 0], [0, Math.PI / 2, 0]);
  return b.build();
}

function buildCart() {
  const b = new PartBuilder();
  // Two big spoked wheels
  for (const s of [-1, 1]) {
    b.add("rawWood", new THREE.TorusGeometry(0.75, 0.06, 5, 18), [s * 0.75, 0.78, 0], [0, Math.PI / 2, 0]);
    b.add("darkWood", new THREE.CylinderGeometry(0.13, 0.13, 0.22, 8), [s * 0.75, 0.78, 0], [0, 0, Math.PI / 2]);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI;
      b.add("rawWood", new THREE.BoxGeometry(0.04, 1.44, 0.05), [s * 0.75, 0.78, 0], [a, 0, 0]);
    }
  }
  b.add("darkWood", new THREE.CylinderGeometry(0.05, 0.05, 1.7, 6), [0, 0.78, 0], [0, 0, Math.PI / 2]);
  // Bed and side rails, long shafts forward
  b.add("rawWood", new THREE.BoxGeometry(1.25, 0.08, 2.2), [0, 1.05, 0]);
  for (const s of [-1, 1]) {
    b.add("rawWood", new THREE.BoxGeometry(0.06, 0.32, 2.2), [s * 0.6, 1.25, 0]);
    const { matrix, len } = spanMatrix([s * 0.45, 1.05, -1.0], [s * 0.38, 0.06, -3.1]); // unhitched: shafts rest on the ground
    b.addMatrix("rawWood", new THREE.CylinderGeometry(0.05, 0.04, len, 5), matrix);
  }
  // Load: felt bundles tied with rope, a painted chest
  b.add("felt", new THREE.CylinderGeometry(0.28, 0.28, 1.0, 10), [-0.25, 1.37, 0.35], [0, 0, Math.PI / 2]);
  b.add("feltShade", new THREE.CylinderGeometry(0.25, 0.25, 0.9, 10), [0.15, 1.6, 0.45], [0, 0, Math.PI / 2]);
  b.add("paintedWood", new THREE.BoxGeometry(0.7, 0.45, 0.5), [0.15, 1.33, -0.5]);
  b.add("rope", new THREE.TorusGeometry(0.29, 0.02, 4, 12), [-0.25, 1.37, 0.35], [0, Math.PI / 2, 0]);
  return b.build();
}

function buildWoodpile() {
  const b = new PartBuilder();
  let i = 0;
  for (let row = 0; row < 3; row++) {
    for (let k = 0; k < 5 - row; k++) {
      b.add(i++ % 3 ? "rawWood" : "darkWood", new THREE.CylinderGeometry(0.12, 0.12, 1.1, 6), [(k - (4 - row) / 2) * 0.25, 0.12 + row * 0.21, 0], [Math.PI / 2, 0, 0]);
    }
  }
  // milk churns and a low bench
  b.add("silver", new THREE.CylinderGeometry(0.2, 0.22, 0.6, 10), [1.2, 0.3, 0.2]);
  b.add("silver", new THREE.CylinderGeometry(0.1, 0.18, 0.15, 10), [1.2, 0.67, 0.2]);
  b.add("silver", new THREE.CylinderGeometry(0.17, 0.19, 0.5, 10), [1.6, 0.25, -0.15]);
  b.add("paintedWood", new THREE.BoxGeometry(1.4, 0.08, 0.4), [-0.2, 0.45, 1.0]);
  for (const x of [-0.75, 0.35]) b.add("paintedWood", new THREE.BoxGeometry(0.08, 0.45, 0.35), [x, 0.22, 1.0]);
  return b.build();
}

const FLAG_COLORS = ["#1d4f9a", "#f4f1ea", "#c8372b", "#2f7d5b", "#e2b21b"];

/** Line of coloured pennants strung between two poles, fluttering. */
function FlagLine({ pos }: { pos: [number, number, number] }) {
  const kit = worldKit();
  const n = 15;
  const span = 6;
  const flags = useRef<THREE.InstancedMesh>(null);
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0.32, 0, 0, 0, -0.42, 0], 3));
    g.computeVertexNormals();
    return g;
  }, []);
  const mat = useMemo(() => new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.9 }), []);
  const o = useMemo(() => new THREE.Object3D(), []);
  const sag = (t: number) => 2.55 - Math.sin(Math.PI * t) * 0.5;
  useFrame(({ clock }) => {
    const m = flags.current;
    if (!m) return;
    const t0 = useStore.getState().paused ? 0 : clock.elapsedTime;
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      o.position.set(-span / 2 + span * t, sag(t), 0);
      o.rotation.set(0, Math.sin(t0 * 3 + i) * 0.35 + 0.5, Math.sin(t0 * 5 + i * 1.7) * 0.08);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  });
  const colored = useMemo(() => {
    const c = new THREE.Color();
    return (m: THREE.InstancedMesh | null) => {
      if (!m) return;
      flags.current = m;
      for (let i = 0; i < n; i++) m.setColorAt(i, c.set(FLAG_COLORS[i % FLAG_COLORS.length]));
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    };
  }, []);
  return (
    <group position={pos} rotation={[0, 0.5, 0]}>
      {[-1, 1].map((s) => (
        <mesh key={s} position={[(s * span) / 2, 1.4, 0]} material={kit.rawWood} castShadow>
          <cylinderGeometry args={[0.06, 0.08, 2.8, 6]} />
        </mesh>
      ))}
      <mesh position={[0, 0, 0]} material={kit.rope}>
        <tubeGeometry
          args={[
            new THREE.CatmullRomCurve3(Array.from({ length: 9 }, (_, i) => new THREE.Vector3(-span / 2 + (span * i) / 8, sag(i / 8) + 0.02, 0))),
            24,
            0.015,
            4,
          ]}
        />
      </mesh>
      <instancedMesh ref={colored} args={[geo, mat, n]} castShadow />
    </group>
  );
}

const LAUNDRY = [
  // [width, height, colour] — a blue deel, a white felt square, a red sash, grey socks, a white cloth
  [0.75, 1.05, "#2c4f8a"],
  [0.6, 0.55, "#efe9dc"],
  [0.14, 0.9, "#b8322a"],
  [0.16, 0.36, "#8a8478"],
  [0.16, 0.36, "#8a8478"],
  [0.55, 0.45, "#e6e0d2"],
] as const;

/** Washing on a sagging line between two posts. Each piece sways about the line, downwind. */
function Laundry({ pos, rotY }: { pos: [number, number, number]; rotY: number }) {
  const kit = worldKit();
  const span = 4.2;
  const sag = (t: number) => 1.85 - Math.sin(Math.PI * t) * 0.22;
  const items = useRef<THREE.InstancedMesh>(null);
  const geo = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1, 6, 4);
    g.translate(0, -0.5, 0); // hangs from the line
    return g;
  }, []);
  const uTime = useMemo(() => ({ value: 0 }), []);
  const mat = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: 0.95, map: kit.felt.map }); // woven grain under the dye
    // Drape: the cloth droops between its two pegs and the free edge ripples, more toward the bottom.
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = uTime;
      sh.vertexShader = "uniform float uTime;\n" + sh.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        float depth = -position.y;
        float across = sin(3.14159 * (position.x + 0.5));
        float ph = float(gl_InstanceID) * 1.7;
        transformed.y -= across * (0.035 + 0.12 * depth);
        transformed.z += sin(uTime * 2.6 + position.x * 5.0 + depth * 2.5 + ph) * 0.05 * depth + across * (0.04 + 0.05 * depth);`,
      );
    };
    m.customProgramCacheKey = () => "laundry-drape";
    return m;
  }, [uTime, kit]);
  const o = useMemo(() => new THREE.Object3D(), []);
  const slots = useMemo(() => {
    let x = -span / 2 + 0.45;
    return LAUNDRY.map(([w, h]) => {
      const t = (x + w / 2 + span / 2) / span;
      const slot = { x: x + w / 2, y: sag(t), w, h };
      x += w + 0.12;
      return slot;
    });
  }, []);
  // Wind along +x in world; the line faces it at an angle, so only the cross-line part swings cloth.
  const windAcross = WIND[2] * Math.cos(rotY) + WIND[0] * Math.sin(rotY);
  useFrame(({ clock }) => {
    const m = items.current;
    if (!m) return;
    const t = useStore.getState().paused ? 0 : clock.elapsedTime;
    uTime.value = t;
    slots.forEach((sl, i) => {
      const swing = 0.18 * Math.sign(windAcross || 1) + Math.sin(t * 1.9 + i * 1.3) * 0.1 + Math.sin(t * 4.7 + i) * 0.03;
      o.position.set(sl.x, sl.y, 0);
      o.rotation.set(swing / Math.sqrt(sl.h), Math.sin(t * 1.1 + i) * 0.05, 0);
      o.scale.set(sl.w, sl.h, 1);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
  });
  const init = useMemo(() => {
    const c = new THREE.Color();
    return (m: THREE.InstancedMesh | null) => {
      if (!m) return;
      items.current = m;
      LAUNDRY.forEach(([, , col], i) => m.setColorAt(i, c.set(col)));
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    };
  }, []);
  return (
    <group position={pos} rotation={[0, rotY, 0]}>
      {[-1, 1].map((s) => (
        <mesh key={s} position={[(s * span) / 2, 1.0, 0]} rotation={[0, 0, -s * 0.06]} material={kit.rawWood} castShadow>
          <cylinderGeometry args={[0.045, 0.07, 2.0, 6]} />
        </mesh>
      ))}
      <mesh material={kit.rope}>
        <tubeGeometry
          args={[new THREE.CatmullRomCurve3(Array.from({ length: 9 }, (_, i) => new THREE.Vector3(-span / 2 + (span * i) / 8, sag(i / 8) + 0.01, 0))), 24, 0.012, 4]}
        />
      </mesh>
      <instancedMesh ref={init} args={[geo, mat, LAUNDRY.length]} castShadow />
      <ContactShadow size={[span + 1, 1.6]} opacity={0.6} />
    </group>
  );
}

/** Where each prop stands: angle round its ger (0 = the door, south; positive = east), gap from the wall, and facing. */
const PLACES = [
  { id: "vision", kind: "laundry", ang: -2.3, gap: 2.8, rotY: 0.9 },
  { id: "ai", kind: "flags", ang: 1.6, gap: 3.0, rotY: 0.5 },
  { id: "robotics", kind: "hitch", ang: 0.85, gap: 3.4, rotY: -0.6 },
  { id: "products", kind: "cart", ang: -1.75, gap: 2.4, rotY: 2.3 },
  { id: "about", kind: "wood", ang: 2.2, gap: 1.6, rotY: -0.9 },
  { id: "about", kind: "laundry", ang: -2.1, gap: 2.6, rotY: 0.5 }, // behind-west, clear of the door track
] as const;

type Place = (typeof PLACES)[number];
const placePos = (p: Place): [number, number, number] => {
  const s = gerSiteById[p.id as GerId];
  const x = s.x + Math.sin(p.ang) * (s.radius + p.gap);
  const z = s.z + Math.cos(p.ang) * (s.radius + p.gap);
  return [x, heightAt(x, z) - 0.02, z]; // sink a touch so nothing hovers on a slope
};

export function Props() {
  const built = useMemo(
    () => ({ hitch: buildHitchingPost(), cart: buildCart(), wood: buildWoodpile() }),
    [],
  );
  const shadows: Record<string, [number, number]> = { hitch: [4, 1.4], cart: [2.6, 5], wood: [3.6, 2.6] };
  return (
    <>
      {PLACES.map((p, i) => {
        const pos = placePos(p);
        if (p.kind === "flags") return <FlagLine key={i} pos={pos} />;
        if (p.kind === "laundry") return <Laundry key={i} pos={pos} rotY={p.rotY} />;
        return <Merged key={i} parts={built[p.kind]} pos={pos} rotY={p.rotY} shadow={shadows[p.kind]} />;
      })}
    </>
  );
}

/** Colliders for the props, for the rider. Lines get one collider per post. */
export const PROP_COLLIDERS = PLACES.flatMap((p) => {
  const [x, , z] = placePos(p);
  if (p.kind === "laundry" || p.kind === "flags") {
    const half = p.kind === "laundry" ? 2.1 : 3;
    const rot = p.kind === "laundry" ? p.rotY : 0.5;
    return [-1, 1].map((s) => ({ x: x + Math.cos(rot) * half * s, z: z - Math.sin(rot) * half * s, radius: 0.5 }));
  }
  return [{ x, z, radius: p.kind === "cart" ? 1.8 : p.kind === "hitch" ? 1.5 : 1.3 }];
});
