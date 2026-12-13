"use client";

import { forwardRef, useImperativeHandle, useMemo, useRef } from "react";
import * as THREE from "three";
import { PartBuilder } from "@/lib/merge";
import { loft, secAt, strap, type Sec, type V3 } from "./horseGeo";

// The rider: a herder in a wine-red deel (long robe) with a saffron sash, gutal boots with
// upturned toes in short stirrups, and a peaked felt hat with ribbons. Lives in the horse's body
// space (faces -z). Legs and arms are two-bone IK to the stirrups and the reins, so the posture
// follows the gait: sitting at a walk, rising at the trot, standing forward at canter and gallop.

export type RiderMotion = {
  dt: number;
  walk: number;
  trot: number;
  canter: number;
  gallop: number;
  moving: number;
  ph: number;
  pitch: number;
  bob: number;
  t: number;
  turn: number;
};
export type HorsemanHandle = {
  update: (m: RiderMotion) => void;
  /** Hand positions in horse body space (for the reins). */
  hands: [THREE.Vector3, THREE.Vector3];
};

const C = {
  deel: "#5e1c28",
  deelDark: "#481620",
  trim: "#c09a48",
  sash: "#c98a2b",
  skin: "#b07a56",
  boot: "#231812",
  hat: "#1c2233",
  fur: "#2a211c",
  hair: "#1a1410",
  knot: "#9e2228",
};

const SEAT: V3 = [0, 1.99, 0.06];
/** Rider scale: Mongolian horses are small next to their riders. */
const RS = 1.12;
const THIGH = 0.42;
const SHIN = 0.45;
const UPPER = 0.27;
const FORE = 0.27;
const STIRRUP_TOP: V3 = [0.34, 1.86, -0.02];
const LEATHER = 0.38;

const y = (yy: number, rx: number, back: number, front: number, z = 0): Sec => ({ c: [0, yy, z], rx, ru: back, rd: front });
// Upward paths: "up" side is +z (back), "down" side is -z (front).
const TORSO: Sec[] = [
  y(-0.14, 0.1, 0.08, 0.08),
  y(-0.07, 0.17, 0.13, 0.14),
  y(0.06, 0.155, 0.115, 0.125),
  y(0.22, 0.17, 0.11, 0.13),
  y(0.33, 0.185, 0.1, 0.115),
  y(0.41, 0.165, 0.09, 0.095),
  y(0.47, 0.1, 0.07, 0.07),
  y(0.5, 0.062, 0.056, 0.056),
  y(0.53, 0.03, 0.03, 0.03),
];
// Downward limb paths: "up" side is -z (front).
const d = (yy: number, rx: number, front: number, back: number, z = 0): Sec => ({ c: [0, yy, z], rx, ru: front, rd: back });

function useParts() {
  return useMemo(() => {
    const mats = {
      deel: new THREE.MeshPhysicalMaterial({ color: C.deel, roughness: 0.62, sheen: 0.8, sheenRoughness: 0.4, sheenColor: new THREE.Color("#c4626e") }),
      deelDark: new THREE.MeshPhysicalMaterial({ color: C.deelDark, roughness: 0.66, sheen: 0.6, sheenRoughness: 0.45, sheenColor: new THREE.Color("#a24c58") }),
      trim: new THREE.MeshStandardMaterial({ color: C.trim, metalness: 0.5, roughness: 0.42 }),
      sash: new THREE.MeshPhysicalMaterial({ color: C.sash, roughness: 0.5, sheen: 0.6, sheenColor: new THREE.Color("#ffd28a") }),
      skin: skyFill(new THREE.MeshStandardMaterial({ color: C.skin, roughness: 0.7 })),
      face: skyFill(new THREE.MeshPhysicalMaterial({ color: C.skin, roughness: 0.62, vertexColors: true, sheen: 0.5, sheenRoughness: 0.6, sheenColor: new THREE.Color("#e0a080") })),
      boot: new THREE.MeshStandardMaterial({ color: C.boot, roughness: 0.48 }),
      hat: new THREE.MeshStandardMaterial({ color: C.hat, roughness: 0.85 }),
      hair: new THREE.MeshStandardMaterial({ color: C.hair, roughness: 0.8 }),
      fur: new THREE.MeshStandardMaterial({ color: C.fur, roughness: 1 }),
      knot: new THREE.MeshStandardMaterial({ color: C.knot, roughness: 0.6 }),
      iron: new THREE.MeshStandardMaterial({ color: "#3b3836", metalness: 0.8, roughness: 0.42 }),
      leather: new THREE.MeshStandardMaterial({ color: "#2a1b13", roughness: 0.62 }),
    };
    type K = keyof typeof mats;
    const build = (fn: (b: PartBuilder) => void) => {
      const b = new PartBuilder();
      fn(b);
      return [...b.build()].map(([k, g]) => ({ g, m: mats[k as K] as THREE.Material, k }));
    };

    const torsoAt = (f: number, a: number, grow = 0) => {
      const s = secAt(TORSO, f);
      return new THREE.Vector3(Math.cos(a) * (s.rx + grow), s.c.y, -Math.sin(a) * ((Math.sin(a) > 0 ? s.rd! : s.ru) + grow));
    };
    const torso = build((b) => {
      b.add("deel", loft(TORSO, { segs: 22, steps: 6 }));
      // sash: wide wrapped band with a knot and tails on the left hip
      b.add("sash", loft(TORSO, { from: 1.55, to: 2.25, steps: 4, segs: 22, arc: [-Math.PI * 1.5, Math.PI / 2], grow: 0.016 }));
      const k = torsoAt(1.9, Math.PI + 0.35, 0.03);
      b.add("sash", loft([{ c: [0, 0.02, 0], rx: 0.02, ru: 0.02 }, { c: [0, 0, 0], rx: 0.04, ru: 0.03 }, { c: [0, -0.04, 0], rx: 0.035, ru: 0.025 }, { c: [0, -0.06, 0], rx: 0.01, ru: 0.01 }], { segs: 10, steps: 3 }), k.toArray() as V3);
      for (const dz of [-0.025, 0.025]) {
        b.add("sash", loft([d(0, 0.03, 0.008, 0.008), d(-0.12, 0.035, 0.008, 0.008, 0.02), d(-0.2, 0.03, 0.007, 0.007, 0.05), d(-0.21, 0.005, 0.004, 0.004, 0.05)], { segs: 8, steps: 4 }), [k.x + 0.01, k.y - 0.03, k.z + dz], [0, -0.3, 0.12]);
      }
      // Stand collar and the deel's diagonal opening (enger), trimmed.
      b.add("trim", loft(TORSO, { from: 6.35, to: 6.9, steps: 3, segs: 18, arc: [-Math.PI * 1.5, Math.PI / 2], grow: 0.012 }));
      const enger = [torsoAt(6.5, Math.PI / 2 + 0.3, 0.012), torsoAt(5.7, Math.PI / 2 - 0.15, 0.01), torsoAt(4.9, Math.PI / 2 - 0.8, 0.01), torsoAt(4.1, 0.05, 0.012)];
      b.add("trim", strap(enger.map((v) => v.toArray() as V3), 0.012, { side: [0, 0, 1] }));
    });

    const skirt = build((b) => {
      // Rear skirt spreading over the cantle
      b.add(
        "deel",
        loft([d(-0.06, 0.17, 0.13, 0.14), d(-0.16, 0.22, 0.16, 0.2, 0.02), d(-0.28, 0.27, 0.18, 0.27, 0.07), d(-0.34, 0.29, 0.18, 0.3, 0.1)], {
          segs: 18,
          steps: 4,
          arc: [Math.PI + 0.15, Math.PI * 2 - 0.15],
        }),
      );
      b.add("trim", loft([d(-0.33, 0.29, 0.18, 0.3, 0.095), d(-0.345, 0.292, 0.18, 0.302, 0.1)], { segs: 18, steps: 1, arc: [Math.PI + 0.15, Math.PI * 2 - 0.15], grow: 0.004 }));
    });

    const head = build((b) => {
      const skull = [d(-0.01, 0.045, 0.045, 0.045), d(0.05, 0.048, 0.048, 0.048), d(0.1, 0.056, 0.06, 0.072, -0.012), d(0.15, 0.08, 0.086, 0.086, -0.004), d(0.21, 0.094, 0.09, 0.096), d(0.27, 0.086, 0.08, 0.09, 0.004), d(0.31, 0.055, 0.05, 0.06, 0.006), d(0.33, 0.012, 0.012, 0.012)];
      b.add(
        "face",
        loft(skull, {
          // Dense enough that the baked eye slits (1 cm tall) land on vertices.
          segs: 64,
          steps: 14,
          side: [-1, 0, 0],
          paint: faceTone,
        }),
      );
      b.add("skin", loft([{ c: [0, 0.2, -0.085], rx: 0.004, ru: 0.004 }, { c: [0, 0.19, -0.1], rx: 0.016, ru: 0.012 }, { c: [0, 0.165, -0.105], rx: 0.02, ru: 0.012 }, { c: [0, 0.155, -0.095], rx: 0.004, ru: 0.004 }], { segs: 8, steps: 3, side: [1, 0, 0] }));
      // Short dark hair over the back of the head, from under the hat brim down to the neck, behind the ears.
      b.add("hair", loft(skull, { from: 2.5, to: 5.2, steps: 6, segs: 16, side: [-1, 0, 0], arc: [Math.PI + 0.5, Math.PI * 2 - 0.5], grow: 0.006 }));
      for (const sx of [-1, 1]) {
        b.add("skin", loft([{ c: [0, 0.165, 0], rx: 0.004, ru: 0.004 }, { c: [0, 0.17, 0], rx: 0.016, ru: 0.03 }, { c: [0, 0.18, 0.006], rx: 0.014, ru: 0.03 }, { c: [0, 0.19, 0.008], rx: 0.004, ru: 0.004 }], { segs: 8, steps: 3, side: [0, 0, 1] }), [sx * 0.088, 0.02, 0.005]);
      }
      // Hat: fur-lined upturned brim, peaked crown, red knot.
      b.add("fur", loft([d(0.235, 0.1, 0.105, 0.1), d(0.26, 0.112, 0.118, 0.112), d(0.3, 0.128, 0.134, 0.128, 0.004)], { segs: 20, steps: 3, arc: [-Math.PI * 1.5, Math.PI / 2], side: [-1, 0, 0] }));
      b.add("fur", loft([d(0.3, 0.128, 0.134, 0.128, 0.004), d(0.3, 0.115, 0.121, 0.115, 0.004)], { segs: 20, steps: 1, arc: [-Math.PI * 1.5, Math.PI / 2], side: [-1, 0, 0] }));
      b.add("hat", loft([d(0.25, 0.095, 0.1, 0.095), d(0.31, 0.104, 0.108, 0.104), d(0.37, 0.088, 0.09, 0.088), d(0.43, 0.052, 0.054, 0.052), d(0.47, 0.016, 0.016, 0.016), d(0.48, 0.004, 0.004, 0.004)], { segs: 18, steps: 4, side: [-1, 0, 0] }));
      b.add("knot", loft([d(0.465, 0.004, 0.004, 0.004), d(0.48, 0.024, 0.024, 0.024), d(0.505, 0.022, 0.022, 0.022), d(0.52, 0.004, 0.004, 0.004)], { segs: 10, steps: 3, side: [-1, 0, 0] }));
    });

    // Short, narrow hat ribbons (two hand-spans), so from behind they read as ribbons, not a braid.
    const ribbon = build((b) => b.add("knot", loft([d(0, 0.011, 0.003, 0.003), d(-0.07, 0.012, 0.003, 0.003, 0.006), d(-0.13, 0.013, 0.003, 0.003, 0.014), d(-0.14, 0.003, 0.002, 0.002, 0.014)], { segs: 6, steps: 4 })));

    const thigh = build((b) => {
      b.add("deelDark", loft([d(0.06, 0.06, 0.06, 0.06), d(0, 0.095, 0.1, 0.1), d(-0.2, 0.085, 0.085, 0.085), d(-THIGH, 0.068, 0.07, 0.065), d(-THIGH - 0.05, 0.04, 0.04, 0.04)], { segs: 14, steps: 4 }));
      // robe skirt over the outside of the thigh, falling past the knee
      b.add(
        "deel",
        loft([d(0.04, 0.12, 0.12, 0.12), d(-0.12, 0.135, 0.13, 0.15), d(-THIGH + 0.02, 0.13, 0.12, 0.18, 0.03), d(-THIGH - 0.08, 0.14, 0.12, 0.22, 0.06)], {
          segs: 16,
          steps: 4,
          arc: [-0.55 * Math.PI, 0.62 * Math.PI],
        }),
      );
      b.add("trim", loft([d(-THIGH - 0.07, 0.14, 0.12, 0.218, 0.058), d(-THIGH - 0.085, 0.141, 0.121, 0.222, 0.062)], { segs: 16, steps: 1, arc: [-0.55 * Math.PI, 0.62 * Math.PI], grow: 0.004 }));
    });

    const shin = build((b) => {
      b.add("boot", loft([d(0.04, 0.06, 0.06, 0.06), d(0, 0.07, 0.072, 0.07), d(-0.18, 0.06, 0.062, 0.07), d(-SHIN + 0.05, 0.048, 0.05, 0.05), d(-SHIN, 0.045, 0.045, 0.045)], { segs: 12, steps: 4 }));
      // foot with the gutal's upturned toe
      b.add(
        "boot",
        loft(
          [
            { c: [0, -SHIN + 0.01, 0.05], rx: 0.02, ru: 0.02 },
            { c: [0, -SHIN - 0.005, 0.03], rx: 0.05, ru: 0.05, rd: 0.035 },
            { c: [0, -SHIN - 0.03, -0.06], rx: 0.055, ru: 0.045, rd: 0.03 },
            { c: [0, -SHIN - 0.03, -0.15], rx: 0.045, ru: 0.03, rd: 0.025 },
            { c: [0, -SHIN - 0.0, -0.21], rx: 0.022, ru: 0.016, rd: 0.014 },
            { c: [0, -SHIN + 0.03, -0.22], rx: 0.006, ru: 0.006 },
          ],
          { segs: 12, steps: 4 },
        ),
      );
      b.add("trim", loft([d(-0.0, 0.075, 0.077, 0.075), d(-0.03, 0.074, 0.076, 0.074)], { segs: 12, steps: 1, arc: [-Math.PI * 1.5, Math.PI / 2], grow: 0.003 }));
    });

    const upper = build((b) => b.add("deel", loft([d(0.07, 0.04, 0.04, 0.04), d(0.03, 0.075, 0.075, 0.075), d(-0.06, 0.072, 0.07, 0.07), d(-UPPER, 0.058, 0.058, 0.058), d(-UPPER - 0.04, 0.04, 0.04, 0.04)], { segs: 12, steps: 4 })));
    const fore = build((b) => {
      b.add("deel", loft([d(0.05, 0.045, 0.045, 0.045), d(0, 0.06, 0.06, 0.06), d(-FORE + 0.08, 0.066, 0.066, 0.066), d(-FORE + 0.02, 0.078, 0.08, 0.076)], { segs: 12, steps: 4 }));
      // horseshoe cuff (turuu) covering the back of the hand
      b.add("trim", loft([d(-FORE + 0.02, 0.073, 0.076, 0.071), d(-FORE - 0.02, 0.064, 0.04, 0.07)], { segs: 12, steps: 2, arc: [Math.PI * 0.15, Math.PI * 1.85] }));
      b.add("skin", loft([d(-FORE + 0.02, 0.03, 0.03, 0.03), d(-FORE - 0.02, 0.038, 0.045, 0.038), d(-FORE - 0.07, 0.034, 0.04, 0.034), d(-FORE - 0.09, 0.01, 0.01, 0.01)], { segs: 10, steps: 3 }));
    });

    const stirrup = build((b) => {
      const ring: V3[] = [];
      for (let i = 0; i <= 18; i++) {
        const a = (i / 18) * Math.PI * 2;
        ring.push([Math.cos(a) * 0.075, -0.07 + Math.sin(a) * 0.075 - (Math.sin(a) < 0 ? 0 : 0), 0]);
      }
      b.add("iron", strap(ring, 0.011, { side: [0, 0, 1] }));
      b.add("iron", loft([{ c: [-0.075, -0.14, 0], rx: 0.006, ru: 0.006 }, { c: [-0.07, -0.14, 0], rx: 0.03, ru: 0.012, rd: 0.006 }, { c: [0.07, -0.14, 0], rx: 0.03, ru: 0.012, rd: 0.006 }, { c: [0.075, -0.14, 0], rx: 0.006, ru: 0.006 }], { segs: 8, steps: 2, side: [0, 0, 1] }));
      b.add("leather", loft([{ c: [0, 0, 0], rx: 0.024, ru: 0.006 }, { c: [0, -1, 0], rx: 0.024, ru: 0.006 }], { segs: 6, steps: 1, side: [0, 0, 1] }), [0, 0, 0], [0, 0, 0], 1);
    });
    return { mats, torso, skirt, head, ribbon, thigh, shin, upper, fore, stirrup };
  }, []);
}

type Part = { g: THREE.BufferGeometry; m: THREE.Material; k: string };
function Parts({ parts, shadow = true, skip }: { parts: Part[]; shadow?: boolean; skip?: string }) {
  return (
    <>
      {parts
        .filter((p) => p.k !== skip)
        .map((p) => (
          <mesh key={p.k} geometry={p.g} material={p.m} castShadow={shadow} />
        ))}
    </>
  );
}

const DOWN = new THREE.Vector3(0, -1, 0);
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _p = new THREE.Vector3();
const _m = new THREE.Matrix4();

/** Two-bone IK: from root `a` to target `c`, bending toward `pole`. Writes knee into `out`, returns reach end. */
function ik(a: THREE.Vector3, c: THREE.Vector3, l1: number, l2: number, pole: THREE.Vector3, out: THREE.Vector3) {
  const dir = _a.subVectors(c, a);
  const dist = Math.min(Math.max(dir.length(), 0.05), l1 + l2 - 1e-3);
  dir.normalize();
  const x = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  const perp = _b.copy(pole).addScaledVector(dir, -pole.dot(dir)).normalize();
  out.copy(a).addScaledVector(dir, x).addScaledVector(perp, h);
  return _c.copy(a).addScaledVector(dir, dist);
}
function aim(g: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3) {
  g.position.copy(from);
  g.quaternion.setFromUnitVectors(DOWN, _p.subVectors(to, from).normalize());
}

/**
 * Soft sky fill on skin: the face is usually in the shade of the hat brim or turned from the sun,
 * where plain Lambert goes near black. Adds a little cool skylight multiplied by the skin (and baked face tones), so features still read.
 */
function skyFill<M extends THREE.MeshStandardMaterial>(m: M) {
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      "#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * vec3(0.22, 0.23, 0.28);",
    );
  };
  return m;
}

/**
 * Baked face tones (multipliers on the skin colour), in head space: front is -z, eye line y ≈ 0.2.
 * A few soft tones read as a face at riding distance: brows, eye sockets, a lit nose ridge,
 * cheeks, a mouth line, a darker jaw, and shade under the hat brim.
 */
const EYE_MUL = (() => {
  const s = new THREE.Color(C.skin);
  const e = new THREE.Color("#3a2418");
  return new THREE.Color(e.r / s.r, e.g / s.g, e.b / s.b);
})();
function faceTone(p: THREE.Vector3, front: number) {
  const g = (v: number, c: number, w: number) => Math.exp(-(((v - c) / w) ** 2));
  const ax = Math.abs(p.x);
  const f = Math.max(0, front);
  const sockets = g(p.y, 0.198, 0.013) * g(ax, 0.037, 0.02) * f;
  const eyes = g(p.y, 0.198, 0.004) * g(ax, 0.036, 0.009) * f;
  const brows = g(p.y, 0.217, 0.005) * g(ax, 0.04, 0.022) * f;
  const nose = g(p.y, 0.172, 0.022) * g(ax, 0, 0.009) * f;
  const mouth = g(p.y, 0.127, 0.004) * g(ax, 0, 0.02) * f;
  const cheeks = g(p.y, 0.16, 0.02) * g(ax, 0.055, 0.018) * f;
  const jaw = 1 - THREE.MathUtils.smoothstep(p.y, 0.08, 0.13);
  const brim = THREE.MathUtils.smoothstep(p.y, 0.222, 0.26);
  // Eye slits: mix the skin toward a dark brown, not black, so they read without looking drawn on.
  const slits = 0.6 * g(p.y, 0.198, 0.005) * g(ax, 0.035, 0.011) * f;
  const k = Math.max(0.15, 1 - 0.38 * sockets - 0.3 * eyes - 0.75 * brows + 0.3 * nose - 0.55 * mouth - 0.2 * jaw - 0.35 * brim);
  const c = new THREE.Color(k * (1 + 0.12 * cheeks), k * (1 - 0.05 * cheeks), k * (1 - 0.06 * cheeks));
  return c.lerp(EYE_MUL, slits);
}

export const Horseman = forwardRef<HorsemanHandle>(function Horseman(_, ref) {
  const P = useParts();
  const pelvis = useRef<THREE.Group>(null);
  const torso = useRef<THREE.Group>(null);
  const headG = useRef<THREE.Group>(null);
  const legs = useRef<{ thigh: THREE.Group | null; shin: THREE.Group | null; stirrup: THREE.Group | null }[]>([0, 1].map(() => ({ thigh: null, shin: null, stirrup: null })));
  const arms = useRef<{ upper: THREE.Group | null; fore: THREE.Group | null }[]>([0, 1].map(() => ({ upper: null, fore: null })));
  const ribbons = useRef<(THREE.Group | null)[]>([]);
  const st = useRef({ lean: 0, rise: 0, roll: 0 });
  const hands = useMemo(() => [new THREE.Vector3(-0.1, 2.1, -0.45), new THREE.Vector3(0.1, 2.1, -0.45)] as [THREE.Vector3, THREE.Vector3], []);
  const tmp = useMemo(() => ({ hip: new THREE.Vector3(), foot: new THREE.Vector3(), knee: new THREE.Vector3(), pole: new THREE.Vector3(), sh: new THREE.Vector3(), hand: new THREE.Vector3(), inv: new THREE.Matrix4(), top: new THREE.Vector3() }), []);

  useImperativeHandle(
    ref,
    () => ({
      hands,
      update({ dt, walk, trot, canter, gallop, moving, ph, pitch, bob, t, turn }) {
        const s = st.current;
        const k = 1 - Math.exp(-5 * dt);
        const lope = canter + gallop;
        // Rise: sits at a walk, posts at the trot (up on one diagonal), stands in the stirrups at canter/gallop.
        const post = trot * moving * (0.5 - 0.5 * Math.cos(2 * ph + 0.2 * Math.PI)) * 0.09;
        s.rise += (0.03 * trot + 0.1 * lope * moving - s.rise) * k;
        s.lean += (-(0.06 * walk + 0.2 * trot + 0.6 * canter + 0.95 * gallop) * moving - s.lean) * k;
        s.roll += (turn * 0.16 * (0.4 + lope) - s.roll) * k;
        const pv = pelvis.current;
        const to = torso.current;
        if (!pv || !to) return;
        // Standing riders absorb the horse's bob in their knees: pelvis stays steadier than the saddle.
        pv.position.set(SEAT[0], SEAT[1] + s.rise + post - bob * 0.7 * lope + Math.sin(t * 1.4) * 0.004, SEAT[2] - 0.08 * lope * moving);
        pv.rotation.set(-pitch * 0.4 * lope, 0, s.roll * 0.5);
        to.rotation.set(s.lean + Math.sin(2 * ph) * 0.03 * moving * (walk + trot) - pitch * 0.5 * lope, Math.sin(t * 0.21) * 0.04 * (1 - moving), s.roll * 0.6 + Math.sin(ph) * 0.03 * walk * moving);
        if (headG.current) {
          headG.current.rotation.set(-s.lean * 0.8, turn * 0.25 + Math.sin(t * 0.29) * 0.25 * (1 - moving), -s.roll * 0.5);
        }
        ribbons.current.forEach((r, i) => {
          // Negative x swings the tips back (+z). They lift and stream behind with speed and flutter
          // in the steppe wind even at a standstill.
          const flow = (0.25 * walk + 0.55 * trot + 1.15 * lope) * moving;
          const flutter = Math.sin(t * (2.3 + 6 * flow) + i * 1.7) * (0.07 + 0.12 * flow);
          if (r) r.rotation.set(-(0.35 + flow + flutter), 0, (i ? 1 : -1) * (0.18 + 0.1 * flow) + Math.sin(t * 3.1 + i * 2) * 0.05);
        });
        pv.updateMatrix();
        to.updateMatrix();

        // Legs: stirrups hang from the saddle bars; feet ride in them; knees point forward and out.
        legs.current.forEach((l, i) => {
          const sx = i ? 1 : -1;
          if (!l.thigh || !l.shin || !l.stirrup) return;
          const swing = (Math.sin(2 * ph) * 0.06 * (walk + trot) + Math.sin(ph) * 0.05 * lope) * moving + 0.08 * lope;
          l.stirrup.position.set(sx * STIRRUP_TOP[0], STIRRUP_TOP[1], STIRRUP_TOP[2]);
          l.stirrup.rotation.set(swing, 0, sx * 0.16);
          l.stirrup.updateMatrix();
          tmp.foot.set(0, -LEATHER - 0.13, 0).applyMatrix4(l.stirrup.matrix);
          tmp.foot.y += 0.035;
          tmp.foot.z += 0.04;
          tmp.hip.set(sx * 0.115, -0.02, 0.0).applyMatrix4(pv.matrix);
          tmp.pole.set(sx * 0.45, 0.25, -1);
          const end = ik(tmp.hip, tmp.foot, THIGH * RS, SHIN * RS, tmp.pole, tmp.knee);
          aim(l.thigh, tmp.hip, tmp.knee);
          aim(l.shin, tmp.knee, end);
        });

        // Arms reach the reins: low over the withers, further forward at speed.
        tmp.inv.multiplyMatrices(pv.matrix, to.matrix).invert();
        arms.current.forEach((a, i) => {
          const sx = i ? 1 : -1;
          hands[i].set(sx * 0.11, 2.1 - 0.08 * lope + Math.sin(2 * ph) * 0.015 * trot, -0.24 - 0.22 * lope - 0.05 * trot);
          hands[i].y += pitch * -0.3;
          if (!a.upper || !a.fore) return;
          tmp.hand.copy(hands[i]).applyMatrix4(tmp.inv);
          tmp.sh.set(sx * 0.155, 0.37, 0.015);
          tmp.pole.set(sx * 0.9, -0.6, 0.5);
          const end = ik(tmp.sh, tmp.hand, UPPER, FORE + 0.05, tmp.pole, tmp.knee);
          aim(a.upper, tmp.sh, tmp.knee);
          aim(a.fore, tmp.knee, end);
          // Hand ends at the fist (fore length + fist), report where it really is.
          _m.multiplyMatrices(pv.matrix, to.matrix);
          hands[i].copy(end).applyMatrix4(_m);
        });
      },
    }),
    [hands, tmp],
  );

  return (
    <>
      {[0, 1].map((i) => (
        <group key={`st${i}`} ref={(el) => void (legs.current[i].stirrup = el)}>
          <group scale={[1, LEATHER, 1]}>
            <Parts parts={P.stirrup.filter((p) => p.k === "leather")} shadow={false} />
          </group>
          <group position={[0, -LEATHER, 0]}>
            <Parts parts={P.stirrup} skip="leather" />
          </group>
        </group>
      ))}
      {[0, 1].map((i) => (
        <group key={`lg${i}`}>
          <group scale={RS} ref={(el) => void (legs.current[i].thigh = el)}>
            <Parts parts={P.thigh} />
          </group>
          <group scale={RS} ref={(el) => void (legs.current[i].shin = el)}>
            <Parts parts={P.shin} />
          </group>
        </group>
      ))}
      <group ref={pelvis} position={SEAT} scale={RS}>
        <Parts parts={P.skirt} />
        <group ref={torso}>
          <Parts parts={P.torso} />
          {[0, 1].map((i) => (
            <group key={`ar${i}`}>
              <group ref={(el) => void (arms.current[i].upper = el)}>
                <Parts parts={P.upper} />
              </group>
              <group ref={(el) => void (arms.current[i].fore = el)}>
                <Parts parts={P.fore} />
              </group>
            </group>
          ))}
          <group ref={headG} position={[0, 0.44, 0]} scale={0.92}>
            <Parts parts={P.head} />
            {[0, 1].map((i) => (
              <group key={`rb${i}`} position={[(i ? 1 : -1) * 0.03, 0.29, 0.125]} ref={(el) => void (ribbons.current[i] = el)}>
                <Parts parts={P.ribbon} shadow={false} />
              </group>
            ))}
          </group>
        </group>
      </group>
    </>
  );
});

