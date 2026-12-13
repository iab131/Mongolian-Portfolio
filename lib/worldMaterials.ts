import * as THREE from "three";
import { coverTexture, doorTexture, feltTexture, ornamentBand, ropeTexture } from "./ornament";

// Shared material roles for the outdoor world. One instance per role, reused everywhere.

let kit: ReturnType<typeof makeKit> | null = null;

/** Adds a second, larger-scale sample of the felt map (mottling that still reads at riding distance), and optional wall folds. */
function feltCover(m: THREE.MeshStandardMaterial, folds: boolean) {
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      "#include <map_fragment>",
      `#include <map_fragment>
      {
        float macro = texture2D(map, vMapUv * 0.21 + 0.37).r;
        diffuseColor.rgb *= 1.0 + (macro - 0.9) * 0.9; // gentle: clean canvas, not mud
        ${
          folds
            ? `// uv.x is arc length / 2.4 m: a soft fold every 0.5 m, strongest below the lattice heads
        float f = 0.5 + 0.5 * cos(vMapUv.x * 2.4 * 12.566);
        diffuseColor.rgb *= 1.0 - 0.06 * f * f;`
            : ""
        }
      }`,
    );
    // Wall only: a little neutral bounce so the shaded side reads cool light grey, not dark concrete.
    if (folds)
      sh.fragmentShader = sh.fragmentShader.replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vec3(0.07, 0.075, 0.085);",
      );
  };
  m.customProgramCacheKey = () => (folds ? "felt-wall" : "felt-cover");
  return m;
}

/**
 * Weathered granite, from world position alone (works on merged and instanced meshes):
 * feldspar/mica speckle, darker wind-cut cracks, pale lichen crusts on the upward faces, and a damp, darker foot.
 * Exported so the scattered rocks can share it.
 */
export function graniteStone(m: THREE.MeshStandardMaterial, key: string) {
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vGranite;")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\n{ vec4 gp = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\n gp = instanceMatrix * gp;\n#endif\n vGranite = (modelMatrix * gp).xyz; }");
    sh.fragmentShader = sh.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
      varying vec3 vGranite;
      float gH(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
      float gN(vec3 p) {
        vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(gH(i), gH(i + vec3(1,0,0)), f.x), mix(gH(i + vec3(0,1,0)), gH(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(gH(i + vec3(0,0,1)), gH(i + vec3(1,0,1)), f.x), mix(gH(i + vec3(0,1,1)), gH(i + vec3(1,1,1)), f.x), f.y), f.z);
      }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
      {
        vec3 p = vGranite;
        vec3 wn = normalize((vec4(vNormal, 0.0) * viewMatrix).xyz);
        float grain = gH(floor(p * 38.0));
        float tone = gN(p * 1.7) * 0.6 + gN(p * 5.0) * 0.4;
        vec3 c = diffuseColor.rgb * (0.86 + 0.24 * tone);
        c *= 1.0 + (step(0.86, grain) * 0.22 - step(grain, 0.1) * 0.35); // light feldspar and dark mica flecks
        float crack = smoothstep(0.035, 0.0, abs(gN(p * vec3(2.2, 6.0, 2.2)) - 0.5));
        c *= 1.0 - 0.3 * crack;
        float up = smoothstep(0.15, 0.75, wn.y);
        // Lichen grows in small rosettes, clustered by a coarser field, only where rain and light reach.
        float colony = smoothstep(0.45, 0.75, gN(p * 1.3 + 3.0)) * up;
        float lich = smoothstep(0.55, 0.72, gN(p * 11.0 + 7.0)) * colony;
        float rust = smoothstep(0.74, 0.84, gN(p * 14.0 + 19.0)) * colony;
        c = mix(c, c * vec3(1.12, 1.16, 0.95) + vec3(0.03, 0.04, 0.0), lich * 0.8); // pale grey-green crust
        c = mix(c, vec3(0.7, 0.48, 0.18), rust * 0.55);                              // orange Xanthoria spots
        c *= mix(0.62, 1.0, smoothstep(-0.7, 0.2, wn.y));  // undersides stay dark
        diffuseColor.rgb = c;
      }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        "#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor - 0.12 * step(0.86, gH(floor(vGranite * 38.0))), 0.0, 1.0); // mica glints",
      );
  };
  m.customProgramCacheKey = () => key;
  return m;
}

function makeKit() {
  const felt = feltTexture();
  const std = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial({ roughness: 0.85, ...p });
  const cover = coverTexture();
  const rope = ropeTexture().clone();
  rope.repeat.set(1, 1);
  rope.needsUpdate = true;
  return {
    // Ger outer cover: canvas grain x baked vertex colour (ground dirt, eave shade, crown soot).
    cover: feltCover(std({ color: "#faf7f0", map: cover, vertexColors: true, roughness: 0.93 }), false),
    // The wall: same felt, plus soft vertical folds where the felt drapes over the lattice heads.
    coverWall: feltCover(std({ color: "#faf7f0", map: cover, vertexColors: true, roughness: 0.93 }), true),
    // Twisted horsehair girth rope; uv.x is pre-scaled in metres by the builder.
    girthRope: std({ color: "#ffffff", map: rope, roughness: 1 }),
    felt: std({ color: "#f3eee3", map: felt, roughness: 0.95 }),
    feltShade: std({ color: "#ddd3c0", map: felt, roughness: 0.95 }),
    paintedWood: std({ color: "#c4521c", roughness: 0.55 }),
    saddleCloth: std({ color: "#2c4f8a", roughness: 1 }),
    rawWood: std({ color: "#7a5434", roughness: 0.9, flatShading: true }),
    darkWood: std({ color: "#4a3221", roughness: 0.9, flatShading: true }),
    rope: std({ color: "#6b4a2c", roughness: 1 }),
    stone: graniteStone(std({ color: "#8c867c", roughness: 0.92 }), "granite"),
    stoneLight: graniteStone(std({ color: "#a39d92", roughness: 0.92 }), "granite"),
    stoneDark: graniteStone(std({ color: "#5e5850", roughness: 0.92 }), "granite"),
    // Fieldstones that carry their own per-stone colour (warm grey, ochre, lichen) in vertex colours.
    stoneTint: graniteStone(std({ color: "#ffffff", roughness: 0.92, vertexColors: true }), "granite-tint"),
    iron: std({ color: "#2e2b28", roughness: 0.55, metalness: 0.6 }),
    silver: std({ color: "#d6d2c6", roughness: 0.3, metalness: 0.85 }),
    wool: std({ color: "#efe9dc", roughness: 1, flatShading: true }),
    woolDark: std({ color: "#3a2f28", roughness: 1, flatShading: true }),
    feather: std({ color: "#4a3322", roughness: 0.9 }),
    featherLight: std({ color: "#d9c8a8", roughness: 0.9 }),
    beak: std({ color: "#e0a92b", roughness: 0.5 }),
  };
}

export function worldKit() {
  if (!kit) kit = makeKit();
  return kit;
}

const accentCache = new Map<string, ReturnType<typeof makeAccent>>();

function makeAccent(accent: string) {
  const band = ornamentBand("#f6efe0", accent, 1);
  return {
    accent: new THREE.MeshStandardMaterial({ color: accent, roughness: 0.6 }),
    band: new THREE.MeshStandardMaterial({ map: band, roughness: 0.85 }),
    door: new THREE.MeshStandardMaterial({ map: doorTexture(accent), roughness: 0.62, emissive: "#ffb066", emissiveIntensity: 0 }),
    lintel: new THREE.MeshStandardMaterial({ map: ornamentBand("#f2c14e", accent, 1), roughness: 0.6 }),
  };
}

/** Per-ger accent materials (door, ornament bands). */
export function accentKit(accent: string) {
  let k = accentCache.get(accent);
  if (!k) {
    k = makeAccent(accent);
    accentCache.set(accent, k);
  }
  return k;
}

let contactTex: THREE.CanvasTexture | null = null;
/** Soft radial dark blob for fake contact shadows. */
export function contactTexture() {
  if (contactTex) return contactTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, "rgba(30,22,10,0.55)");
  grad.addColorStop(0.55, "rgba(30,22,10,0.25)");
  grad.addColorStop(1, "rgba(30,22,10,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  contactTex = new THREE.CanvasTexture(c);
  return contactTex;
}
