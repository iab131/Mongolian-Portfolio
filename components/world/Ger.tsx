"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import type { Ger as GerData } from "@/content/types";
import type { GerSite } from "@/lib/layout";
import { fieldStone, PartBuilder } from "@/lib/merge";
import { ornamentBand } from "@/lib/ornament";
import { useStore } from "@/lib/store";
import { heightAt } from "@/lib/terrain";
import { accentKit, contactTexture, worldKit } from "@/lib/worldMaterials";
import { LabelAnchor } from "../LabelAnchor";

export function gerDims(r: number) {
  return { wallH: r * 0.42, roofH: r * 0.5 };
}

/** Where the chimney smoke comes out, in world space. */
export function chimneyTop(site: GerSite): [number, number, number] {
  const { wallH, roofH } = gerDims(site.radius);
  return [site.x + site.radius * 0.18, heightAt(site.x, site.z) + wallH + roofH * 0.75 + 1.3, site.z - site.radius * 0.05];
}

const TILE = 2.4; // metres per cover texture tile
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const hash = (n: number) => {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
};
/** Smooth 1D noise around the ger (periodic in `cells`). */
const ringNoise = (theta: number, cells: number, seed: number) => {
  const x = (theta / (Math.PI * 2)) * cells;
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash(((i % cells) + cells) % cells + seed) * (1 - u) + hash((((i + 1) % cells) + cells) % cells + seed) * u;
};

/**
 * A surface of revolution sampled on a (u around, v up) grid. `at(theta, v)` returns
 * [radius, y, r, g, b, uvV]; u is arc length at radius `uR`. Seam sits at the back (north) and its normals are welded.
 */
function revolve(uR: number, nu: number, nv: number, at: (theta: number, v: number) => [number, number, number, number, number, number]) {
  const pos: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const theta = Math.PI + (i / nu) * Math.PI * 2; // start at north so the seam hides behind
      const [R, y, cr, cg, cb, tv] = at(theta, j / nv);
      pos.push(Math.sin(theta) * R, y, Math.cos(theta) * R);
      col.push(cr, cg, cb);
      uv.push(((i / nu) * Math.PI * 2 * uR) / TILE, tv / TILE); // fixed radius per column, so panels run straight
    }
  }
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i;
      const b = a + nu + 1;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const n = g.attributes.normal as THREE.BufferAttribute;
  for (let j = 0; j <= nv; j++) {
    const a = j * (nu + 1);
    const b = a + nu;
    const x = n.getX(a) + n.getX(b);
    const y = n.getY(a) + n.getY(b);
    const z = n.getZ(a) + n.getZ(b);
    const l = Math.hypot(x, y, z) || 1;
    n.setXYZ(a, x / l, y / l, z / l);
    n.setXYZ(b, x / l, y / l, z / l);
  }
  return g.toNonIndexed();
}

/** Roof surface at angle `th` and fraction `v` (0 eave, 1 crown), including the sag between poles. Returns [R, y]. */
function roofAt(r: number, th: number, v: number): [number, number] {
  const { wallH, roofH } = gerDims(r);
  const RIBS = 22; // roof poles that show through the cover
  const eaveR = r * 1.07;
  const eaveY = wallH + 0.08;
  const crownR = r * 0.215;
  const crownY = wallH + roofH * 0.82;
  const slant = Math.hypot(eaveR - crownR, crownY - eaveY);
  // Felt sags between the poles, most in the middle of the span, and a little along each pole.
  const between = 0.5 - 0.5 * Math.cos(th * RIBS);
  const along = Math.sin(Math.PI * Math.min(1, v * 1.05));
  const sag = (0.11 * between * along + 0.05 * along) * (r / 4.5);
  // push inward along the roof normal
  const R = eaveR + (crownR - eaveR) * v - (sag * (crownY - eaveY)) / slant;
  const y = eaveY + (crownY - eaveY) * v - (sag * (eaveR - crownR)) / slant;
  return [R, y];
}

/** The felt-and-canvas cover: wall, skirting, eave soffit, sagging roof, all one vertex-coloured mesh. */
function buildCover(r: number) {
  const { wallH, roofH } = gerDims(r);
  const RIBS = 22; // roof poles that show through the cover
  const eaveR = r * 1.07;
  const eaveY = wallH + 0.08;
  const crownR = r * 0.215;
  const crownY = wallH + roofH * 0.82;
  const slant = Math.hypot(eaveR - crownR, crownY - eaveY);

  const wall = revolve(r, 72, 10, (th, v) => {
    const y = 0.32 + v * (wallH - 0.32);
    // Felt bellies slightly between the lattice top and the ground; a touch of unevenness around.
    const R = r * (1 + 0.012 * Math.sin(Math.PI * v)) + (ringNoise(th, 9, 3) - 0.5) * 0.04 * Math.sin(Math.PI * v);
    // Clean white canvas; only the bottom half-metre or so picks up dust, unevenly around.
    const dirtTop = 0.45 + ringNoise(th, 13, 7) * 0.35;
    const clean = smooth(0.3, dirtTop, y);
    const ao = 0.86 + 0.14 * smooth(0.3, 1.1, y);
    const eave = 1 - 0.1 * smooth(wallH - 0.45, wallH, y); // shade under the overhang
    const k = ao * eave;
    return [R, y, k * (0.86 + 0.12 * clean), k * (0.81 + 0.16 * clean), k * (0.72 + 0.23 * clean), y];
  });

  // Skirting (khayavch): a darker, dust-stained strip that flares onto the ground.
  const skirt = revolve(r, 72, 3, (th, v) => {
    const y = v * 0.36;
    const R = r + 0.13 - v * 0.1 + (ringNoise(th, 17, 11) - 0.5) * 0.05 * (1 - v);
    const k = 0.66 + 0.2 * v + (ringNoise(th, 23, 5) - 0.5) * 0.08;
    return [R, y, k * 0.92, k * 0.87, k * 0.78, y];
  });

  // Soffit: the underside of the eave, seen when riding close.
  const soffit = revolve(r, 72, 1, (_th, v) => {
    const R = r + v * (eaveR - r);
    return [R, wallH + 0.02 + v * 0.05, 0.5, 0.5, 0.49, R];
  });

  const roof = revolve(r * 0.8, RIBS * 6, 12, (th, v) => {
    const between = 0.5 - 0.5 * Math.cos(th * RIBS);
    const [R, y] = roofAt(r, th, v);
    const weather = 0.95 + 0.05 * ringNoise(th, 31, 13);
    const soot = 1 - 0.16 * smooth(0.78, 1, v) * (0.6 + 0.4 * ringNoise(th, 7, 17));
    const k = weather * soot * (1 - 0.04 * between);
    return [R, y, k, k * 0.99, k * 0.97, v * slant];
  });

  // Eave hem: the cover turns down over the top of the wall, scalloped between poles.
  const hem = revolve(r, RIBS * 6, 2, (th, v) => {
    const scallop = (0.5 - 0.5 * Math.cos(th * RIBS)) * 0.05;
    const y = eaveY + 0.02 - v * (0.1 + scallop);
    return [eaveR + 0.005, y, 0.94, 0.93, 0.9, -v * 0.1];
  });

  return [wall, skirt, soffit, roof, hem];
}

/** Rope ring (TorusGeometry) with uv.x in rope-twist units. */
function ropeRing(R: number, y: number, tube: number, gap: number) {
  const arc = Math.PI * 2 - gap;
  const g = new THREE.TorusGeometry(R, tube, 5, 160, arc);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setX(i, (uv.getX(i) * arc * R) / 0.07);
  // Torus lies in XY starting at +x; lay it flat and centre the gap on the door (+z).
  g.rotateX(Math.PI / 2);
  g.rotateY(Math.PI / 2 - gap / 2);
  g.translate(0, y, 0);
  return g;
}

function buildDetails(r: number) {
  const { wallH, roofH } = gerDims(r);
  const b = new PartBuilder();
  const crownY = wallH + roofH * 0.82;
  const crownR = r * 0.215;
  const dw = r * 0.34;
  const dh = Math.min(wallH * 0.82, 1.6);
  const z = r + 0.04;
  // Door gap in radians at the wall, plus the frame posts.
  const gap = (dw + 0.5) / r;

  // Three girth ropes (büslüür) round the wall, stopping at the door frame.
  for (const t of [0.24, 0.55, 0.86]) {
    const y = 0.32 + t * (wallH - 0.32);
    const bulge = r * (1 + 0.012 * Math.sin(Math.PI * t));
    b.add("girthRope", ropeRing(bulge + 0.025, y, 0.028, gap));
  }

  // Toono crown: painted rim, and the örkh flap that covers it (a domed felt square, corner ropes).
  b.add("paintedWood", new THREE.CylinderGeometry(crownR, crownR + 0.05, 0.22, 28, 1, true), [0, crownY + 0.06, 0]);
  b.add("paintedWood", new THREE.TorusGeometry(crownR, 0.05, 6, 28), [0, crownY + 0.17, 0], [Math.PI / 2, 0, 0]);
  const flap = new THREE.PlaneGeometry(crownR * 2.9, crownR * 2.9, 10, 10);
  flap.rotateX(-Math.PI / 2);
  const p = flap.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const zz = p.getZ(i);
    const d = Math.hypot(x, zz) / crownR;
    // Drapes over the rim, then follows the roof slope down at the corners.
    p.setY(i, 0.28 - 0.12 * d * d + (d > 1 ? -(d - 1) * 0.55 * (roofH / r) : 0));
  }
  flap.computeVertexNormals();
  // Smoke-touched felt, a shade greyer than the roof
  flap.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(p.count * 3).map((_, i) => [0.8, 0.79, 0.76][i % 3]), 3));
  b.add("cover", flap, [0, crownY, 0]); // corners on the diagonals, so no rope crosses the door
  // Flap corner ropes lie on the roof (same profile and sag as the cover), go over the eave, and tie to the top girth rope.
  const eaveR = r * 1.07;
  const eaveY = wallH + 0.08;
  const topRopeY = 0.32 + 0.86 * (wallH - 0.32);
  const cornerR = crownR * 1.45 * Math.SQRT2;
  const vCorner = (eaveR - cornerR) / (eaveR - crownR);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const dir = (R: number, yy: number) => new THREE.Vector3(Math.sin(a) * R, yy, Math.cos(a) * R);
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k <= 7; k++) {
      const [R, yy] = roofAt(r, a, vCorner * (1 - k / 7));
      pts.push(dir(R, yy + 0.025));
    }
    pts.push(dir(eaveR + 0.03, eaveY - 0.12), dir(r + 0.05, topRopeY));
    b.add("rope", new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 32, 0.02, 4));
  }

  // Door: heavy painted frame, threshold, lintel. The leaf itself is a separate mesh (it glows).
  for (const s of [-1, 1]) {
    b.add("paintedWood", new THREE.BoxGeometry(0.16, dh + 0.2, 0.2), [s * (dw / 2 + 0.08), (dh + 0.2) / 2, z]);
  }
  b.add("paintedWood", new THREE.BoxGeometry(dw + 0.36, 0.14, 0.26), [0, 0.07, z + 0.02]);
  // Rolled-up felt door curtain above the lintel
  const roll = new THREE.CylinderGeometry(0.085, 0.085, dw + 0.2, 12);
  roll.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(roll.attributes.position.count * 3).fill(0.9), 3));
  b.add("cover", roll, [0, dh + 0.46, z + 0.07], [0, 0, Math.PI / 2]);
  for (const s of [-1, 1]) {
    b.add("rope", new THREE.TorusGeometry(0.1, 0.014, 4, 12), [s * dw * 0.32, dh + 0.46, z + 0.07], [0, Math.PI / 2, 0]);
  }

  // Step stone, sunk into the ground
  b.add("stone", fieldStone(3.1, 1), [0.05, -0.06, z + 0.75], [0.2, 0.5, 0], [0.72, 0.13, 0.44]);

  // Chimney pipe through the flap, with a rain cap
  const cx = r * 0.18;
  const cz = -r * 0.05;
  const cy = wallH + roofH * 0.75;
  b.add("iron", new THREE.CylinderGeometry(0.1, 0.1, 1.55, 10), [cx, cy + 0.48, cz]);
  b.add("iron", new THREE.ConeGeometry(0.22, 0.14, 10), [cx, cy + 1.36, cz]);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    b.add("iron", new THREE.BoxGeometry(0.015, 0.12, 0.015), [cx + Math.sin(a) * 0.1, cy + 1.25, cz + Math.cos(a) * 0.1]);
  }
  return b.build();
}

/** Authored ger: felt cover, ornament band, rope ties, painted door, chimney. Door faces south (+z). */
export function Ger({ site, ger, highlighted }: { site: GerSite; ger: GerData; highlighted: boolean }) {
  const r = site.radius;
  const { wallH } = gerDims(r);
  const y = heightAt(site.x, site.z);
  const kit = worldKit();
  const accent = accentKit(ger.accent);
  const cover = useMemo(() => buildCover(r), [r]);
  const parts = useMemo(() => buildDetails(r), [r]);
  const eaveR = r * 1.07;
  const band = useMemo(() => {
    const t = ornamentBand("#efe6d2", ger.accent, Math.round((Math.PI * 2 * eaveR) / 0.9));
    return new THREE.MeshStandardMaterial({ map: t, roughness: 0.9, side: THREE.DoubleSide });
  }, [ger.accent, eaveR]);
  const mats: Record<string, THREE.Material> = {
    felt: kit.felt,
    cover: kit.cover,
    rope: kit.rope,
    girthRope: kit.girthRope,
    paintedWood: kit.paintedWood,
    stone: kit.stone,
    iron: kit.iron,
  };

  const glow = useRef(0);
  const high = useStore((s) => s.quality) === "high";
  useFrame(({ clock }, dt) => {
    const target = highlighted ? 1 : 0;
    glow.current += (target - glow.current) * (1 - Math.exp(-6 * dt));
    const pulse = useStore.getState().paused ? 0.5 : 0.5 + 0.5 * Math.sin(clock.elapsedTime * 3);
    (accent.door as THREE.MeshStandardMaterial).emissiveIntensity = glow.current * (0.25 + 0.15 * pulse);
  });

  const dw = r * 0.34;
  const dh = Math.min(wallH * 0.82, 1.6);
  const eaveY = wallH + 0.08;

  return (
    <group position={[site.x, y, site.z]}>
      {cover.map((g, i) => (
        <mesh key={i} geometry={g} material={i === 0 ? kit.coverWall : kit.cover} castShadow receiveShadow />
      ))}
      {[...parts].map(([key, geo]) => (
        <mesh key={key} geometry={geo} material={mats[key]} castShadow receiveShadow />
      ))}
      {/* Ornament valance hanging from the eave */}
      <mesh position={[0, eaveY - 0.19, 0]} material={band} receiveShadow>
        <cylinderGeometry args={[eaveR + 0.012, eaveR + 0.012, 0.26, 96, 1, true]} />
      </mesh>
      {/* Painted door leaves and lintel */}
      <mesh position={[0, dh / 2 + 0.12, r + 0.06]} material={accent.door} receiveShadow>
        <boxGeometry args={[dw, dh - 0.1, 0.06]} />
      </mesh>
      <mesh position={[0, dh + 0.22, r + 0.1]} material={accent.lintel} castShadow receiveShadow>
        <boxGeometry args={[dw + 0.46, 0.2, 0.2]} />
      </mesh>
      {/* Contact shadow, and the trodden earth in front of the door */}
      {/* Low tier skips the decal; the painted ground already darkens around each ger. */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.03, 0]} renderOrder={1} visible={high}>
        <planeGeometry args={[r * 2.7, r * 2.7]} />
        <meshBasicMaterial map={contactTexture()} transparent depthWrite={false} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.04, r + 1.4]} scale={[1, 1.5, 1]} renderOrder={1} visible={high}>
        <planeGeometry args={[2.6, 2.6]} />
        <meshBasicMaterial map={contactTexture()} transparent opacity={0.45} depthWrite={false} />
      </mesh>
      <LabelAnchor id={`ger-${ger.id}`} position={[0, wallH + gerDims(r).roofH + 1.4, 0]} size={34} maxDist={170} />
    </group>
  );
}
