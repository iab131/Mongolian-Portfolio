"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { forwardRef, useImperativeHandle, useMemo } from "react";
import * as THREE from "three";
import { useStore } from "@/lib/store";
import { heightAt, TERRAIN_GLSL } from "@/lib/terrain";

// Pooled soft-sprite particles (one draw call per pool). Used for hoof dust and chimney smoke.
// Puffs emitted at the ground are dust: tinted to the soil, thinner, smaller and emitted in bursts.

const vertex = /* glsl */ `
  #include <common>
  #include <fog_pars_vertex>
  ${TERRAIN_GLSL}
  attribute float aAlpha;
  attribute float aSize;
  attribute vec3 aSeed; // (random, age 0..1, dust 0/1)
  uniform float uScale;
  varying float vAlpha;
  varying vec3 vSeed;
  varying vec2 vGround; // (centre height above terrain, world size)
  varying float vNear;
  void main() {
    vAlpha = aAlpha;
    vSeed = aSeed;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vGround = vec2(wp.y - tHeight(wp.xz), aSize);
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uScale / max(-mvPosition.z, 0.1);
    vNear = smoothstep(2.0, 6.0, -mvPosition.z); // sprites grow as 1/distance, so fade dust near the lens
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;
// Each sprite is a slowly turning, evolving patch of fbm noise with a soft edge, so puffs merge
// into wisps instead of reading as discs. Lit from above-right (the sun side).
const fragment = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>
  uniform vec3 uColor;
  uniform float uSoft;
  varying float vAlpha;
  varying vec3 vSeed;
  varying vec2 vGround;
  varying float vNear;
  float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(h(i), h(i + vec2(1, 0)), u.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) { return 0.55 * n(p) + 0.3 * n(p * 2.1 + 3.7) + 0.15 * n(p * 4.3 + 7.1); }
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float ang = vSeed.x * 6.2831 + vSeed.y * (vSeed.x - 0.5) * 2.0;
    vec2 q = mat2(cos(ang), -sin(ang), sin(ang), cos(ang)) * c;
    float f = fbm(q * 3.2 + vSeed.x * 17.0 + vec2(0.0, vSeed.y * 0.9));
    // Erode the outline with two octaves of noise so no puff reads as a disc
    float d = length(c) + (n(q * 4.0 + vSeed.x * 31.0) - 0.5) * 0.22 + (n(q * 9.0 - vSeed.x * 13.0) - 0.5) * 0.1;
    float edge = smoothstep(0.5, 0.1, d);
    // Thin out as the puff ages: dense core early, ragged wisps late
    float a = smoothstep(0.25 + 0.35 * vSeed.y * uSoft, 0.85, f + edge * 0.55) * edge * vAlpha;
    // Soft particle: fade out where this pixel nears the ground, so the terrain never cuts a straight edge
    a *= smoothstep(0.0, 0.6, vGround.x - c.y * vGround.y);
    a *= 1.0 - 0.35 * vSeed.z; // dust is a haze, never a solid card
    a *= mix(1.0, vNear, vSeed.z); // only dust fades near the camera, not chimney smoke
    if (a < 0.004) discard;
    float lit = 0.78 + 0.32 * clamp(0.5 - c.y + 0.4 * c.x, 0.0, 1.0) + 0.12 * (f - 0.5);
    vec3 col = mix(uColor, vec3(0.604, 0.541, 0.388), vSeed.z * 0.85); // dust takes the soil colour (#9a8a63)
    gl_FragColor = vec4(col * lit, a);
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export type ParticleOpts = {
  life: number;
  size0: number;
  size1: number;
  alpha: number;
  drag?: number;
  rise?: number;
  /** Raggedness of the noise edge, 0 = soft round puffs, 1 = wispy. */
  soft?: number;
  /** Wind drift (m/s) that takes over as the particle ages. */
  wind?: [number, number, number];
};

/** Prevailing wind, blowing east (+x), matching the tug hair and ovoo scarves. */
export const WIND: [number, number, number] = [0.9, 0, 0.2];

export type ParticlesHandle = {
  emit: (x: number, y: number, z: number, vx: number, vy: number, vz: number) => void;
};

const BURST = 3; // dust sub-puffs per emit
const DUST_ALPHA = 0.22;

export const Particles = forwardRef<ParticlesHandle, { max: number; color: string } & ParticleOpts>(function Particles(
  { max: maxPuffs, color, life, size0, size1, alpha, drag = 1.5, rise = 0, soft = 1, wind = WIND },
  ref,
) {
  const size = useThree((s) => s.size);
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const gl = useThree((s) => s.gl);

  const max = maxPuffs * BURST;
  const sim = useMemo(() => {
    const pos = new Float32Array(max * 3);
    const vel = new Float32Array(max * 3);
    const age = new Float32Array(max).fill(Infinity);
    const alphaA = new Float32Array(max);
    const sizeA = new Float32Array(max);
    const seedA = new Float32Array(max * 3);
    const dust = new Uint8Array(max);
    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
    const alphaAttr = new THREE.BufferAttribute(alphaA, 1).setUsage(THREE.DynamicDrawUsage);
    const sizeAttr = new THREE.BufferAttribute(sizeA, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("position", posAttr);
    geo.setAttribute("aAlpha", alphaAttr);
    geo.setAttribute("aSize", sizeAttr);
    const seedAttr = new THREE.BufferAttribute(seedA, 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("aSeed", seedAttr);
    const uniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      { uColor: { value: new THREE.Color(color) }, uScale: { value: 400 }, uSoft: { value: soft } },
    ]);
    const mat = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    return { dust, pos, vel, age, alphaA, sizeA, seedA, posAttr, alphaAttr, sizeAttr, seedAttr, uniforms, points, next: 0 };
  }, [max, color, soft]);

  useImperativeHandle(
    ref,
    () => ({
      emit(x, y, z, vx, vy, vz) {
        const dust = y - heightAt(x, z) < 0.35; // hoof dust is emitted 0.15 m up; embers and smoke start higher
        for (let b = 0; b < (dust ? BURST : 1); b++) {
          const i = sim.next;
          sim.next = (sim.next + 1) % max;
          const j = dust ? 0.35 : 0;
          sim.pos.set([x + (Math.random() - 0.5) * j, y, z + (Math.random() - 0.5) * j], i * 3);
          sim.vel.set([vx * (0.6 + Math.random() * 0.6), vy * (0.5 + Math.random() * 0.7), vz * (0.6 + Math.random() * 0.6)], i * 3);
          sim.age[i] = dust ? Math.random() * 0.1 * life : 0;
          sim.dust[i] = dust ? 1 : 0;
          sim.seedA[i * 3] = Math.random();
          sim.seedA[i * 3 + 2] = dust ? 1 : 0;
        }
      },
    }),
    [sim, max, life],
  );

  useFrame((_, rawDt) => {
    const dt = useStore.getState().paused ? 0 : Math.min(rawDt, 0.05);
    sim.uniforms.uScale.value = (size.height * gl.getPixelRatio()) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    const k = Math.exp(-drag * dt);
    for (let i = 0; i < max; i++) {
      const a = sim.age[i];
      if (a > life) {
        sim.alphaA[i] = 0;
        continue;
      }
      const na = a + dt;
      sim.age[i] = na;
      const t = na / life;
      sim.vel[i * 3] *= k;
      sim.vel[i * 3 + 1] = sim.vel[i * 3 + 1] * k + rise * dt;
      sim.vel[i * 3 + 2] *= k;
      const w = Math.min(1, t * 2.5); // fresh puffs keep their launch, older ones ride the wind
      sim.pos[i * 3] += (sim.vel[i * 3] + wind[0] * w) * dt;
      sim.pos[i * 3 + 1] += (sim.vel[i * 3 + 1] + wind[1] * w) * dt;
      sim.pos[i * 3 + 2] += (sim.vel[i * 3 + 2] + wind[2] * w) * dt;
      sim.seedA[i * 3 + 1] = t;
      const d = sim.dust[i];
      const s0 = d ? Math.min(size0, 0.4) : size0;
      const s1 = d ? Math.min(size1, 1.1) : size1;
      sim.sizeA[i] = s0 + (s1 - s0) * Math.sqrt(t);
      sim.alphaA[i] = (d ? Math.min(alpha, DUST_ALPHA) : alpha) * Math.min(1, t * 5) * (1 - t) * (1 - t) * 1.6;
    }
    sim.posAttr.needsUpdate = true;
    sim.alphaAttr.needsUpdate = true;
    sim.sizeAttr.needsUpdate = true;
    sim.seedAttr.needsUpdate = true;
  });

  return <primitive object={sim.points} />;
});
