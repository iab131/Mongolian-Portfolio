"use client";

import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { riderPose } from "@/lib/rider";
import { useStore } from "@/lib/store";
import { STEPPE_GLSL, TERRAIN_GLSL, windTime } from "@/lib/terrain";
import { SUN } from "./SkyDome";

// Copies of the outdoor lights so the blades match the lit ground. Keep in sync with the sun in
// Rider.tsx and the hemisphere light in WorldScene.tsx (neither exports these values yet).
const SUN_INTENSITY = 2.9;
const HEMI = { sky: "#a9c4ec", ground: "#6f6136", intensity: 0.95 };

// Instanced grass in three rings that travel with the camera. Blades are world-anchored (lattice
// offsets wrapped around each patch centre) and placed on the GLSL twin of heightAt.
//  - near: dense, curved 5-triangle blades in small tufts, seed stalks and a few flowers
//  - mid: wider 3-triangle blades, lit the same way
//  - far: single-triangle blades coloured like the ground under them, so they only add texture
// More blades with fewer segments beats fewer, smoother blades: the gaps are what read as fake.
// Each blade bends along a circular arc (length is kept, nothing shears). The bend comes from the
// shared wind field (gust fronts rolling downwind) and from a trail texture: a small world-space
// ping-pong target around the horse that records where it trampled, then decays so the wake
// springs back with a little overshoot.

// Each ring: wrap size of its patch, how far ahead of the camera the patch is centred, and the
// distances from the camera where it fades in and out (neighbours overlap; each blade's band is jittered).
const RINGS = {
  near: { patch: 24, ahead: 8, lod: [-1, 0, 9, 12] },
  mid: { patch: 56, ahead: 22, lod: [8, 11, 24, 36] },
  far: { patch: 110, ahead: 44, lod: [22, 30, 52, 62] },
};
// The low tier has about a quarter of the blades: a tighter near ring keeps them as dense.
const RINGS_LOW = { ...RINGS, near: { patch: 16, ahead: 5, lod: [-1, 0, 6, 8.5] }, mid: { patch: 50, ahead: 18, lod: [5.5, 8, 22, 32] } };
const TRAIL_SIZE = 56; // world units covered by the trail texture
const TRAIL_RES = 256;
const RECOVER = 3.4; // seconds for a trampled blade to stand back up

const vertex = /* glsl */ `
  #include <common>
  #include <fog_pars_vertex>
  ${TERRAIN_GLSL}
  ${STEPPE_GLSL}
  attribute vec2 aOffset;
  attribute vec4 aRand;
  uniform vec2 uCenter;
  uniform vec4 uLod;
  uniform float uPatch;
  uniform float uTime;
  uniform float uWidth;
  uniform sampler2D uTrail;
  uniform vec2 uTrailCenter;
  varying vec3 vN;
  varying vec3 vWP;
  varying float vY;
  varying vec3 vTint;
  varying float vDry;
  varying float vGust;
  varying float vFlower;
  varying float vPress;

  void main() {
    vec2 rel = mod(aOffset - uCenter + uPatch * 0.5, uPatch) - uPatch * 0.5;
    vec2 wp = uCenter + rel;

    // LOD: rings swap over jittered, overlapping bands so there is no visible seam, and every blade
    // shrinks to nothing before its patch edge, where the wrap would make it pop.
    float rc = length(wp - cameraPosition.xz) + (fract(aRand.w * 53.7) - 0.5) * 4.0;
    float lod = smoothstep(uLod.x, uLod.y, rc) * (1.0 - smoothstep(uLod.z, uLod.w, rc))
              * (1.0 - smoothstep(0.42, 0.5, max(abs(rel.x), abs(rel.y)) / uPatch));

    // Height: tussock clumps, thinned on tracks, cleared around gers, none up the mountains.
    // Same wandering width as the ground's dirt (Terrain.tsx), from its fbm's main octave only to save noise calls.
    float track = smoothstep(0.4, 1.5, tTrack(wp) * (0.75 + 0.6 * (0.5 * sNoise(wp * 0.07) + 0.25)) + (sNoise(wp * 0.9) - 0.5) * 0.7);
    float clump = sNoise(wp * 0.42 + 11.0);
    float dry = sDry(wp);
    // aRand.y is roughly normal, so heights are log-normal between about 0.18 and 0.6 m.
    float h = 0.18 * pow(3.333, aRand.y) * (0.7 + 0.45 * clump * clump) * (1.0 - dry * 0.25)
            * mix(0.06, 1.0, track) * tClear(wp) * lod * (1.0 - smoothstep(1.0, 6.0, tMountains(wp)));
    // A few blades are seed stalks: taller and thin, with a seed head. A few more are wildflowers.
    float stalk = 0.0;
    #ifndef FAR
      stalk = step(0.968, fract(aRand.w * 31.1)) * step(0.15, h);
      h *= 1.0 + stalk * 0.8;
    #endif
    float flower = step(0.982, aRand.w) * step(0.3, h) * (1.0 - stalk);

    // Trail: xy = push direction, z = 1 while trampled, then falls to 0 over RECOVER seconds.
    vec2 tuv = (wp - uTrailCenter) / ${TRAIL_SIZE.toFixed(1)} + 0.5;
    vec4 tr = (tuv.x > 0.0 && tuv.x < 1.0 && tuv.y > 0.0 && tuv.y < 1.0) ? texture2D(uTrail, tuv) : vec4(0.0);
    float since = (1.0 - tr.z) * ${RECOVER.toFixed(2)};
    // Held flat, then an under-damped spring back up (overshoots a little past upright).
    float press = tr.z > 0.002 ? (since < 0.8 ? 1.0 : exp(-(since - 0.8) * 2.0) * cos((since - 0.8) * 3.8)) : 0.0;
    vec2 pdir = length(tr.xy) > 1e-3 ? normalize(tr.xy) : WIND_DIR;

    // Wind: travelling gust fronts plus a per-blade flutter.
    float g = sGust(wp, uTime);
    float flut = sin(uTime * (2.0 + aRand.z * 1.7) + aRand.x * 17.0 + dot(wp, WIND_DIR) * 0.7);
    vec2 cross2 = vec2(-WIND_DIR.y, WIND_DIR.x);
    vec2 wind = WIND_DIR * (0.16 + 0.9 * g + flut * (0.04 + 0.12 * g)) + cross2 * flut * 0.06;
    // Rest pose: every blade already arcs over a little, taller ones more.
    float la = aRand.x * 6.2831 + 1.3;
    vec2 lean = vec2(cos(la), sin(la)) * (0.25 + 0.55 * aRand.y) + (aRand.zy - 0.5) * 0.3;
    vec2 bend = (lean + wind * (0.6 + 0.5 * aRand.y)) * (1.0 - abs(press)) + pdir * 1.4 * press;
    // Only trampled blades may lie nearly flat; standing ones stop short of that.
    float B = min(length(bend), mix(1.0, 1.45, abs(press)));
    vec2 bd = B > 1e-4 ? normalize(bend) : WIND_DIR;
    vec3 bdir = vec3(bd.x, 0.0, bd.y);

    // Blade frame: width axis turns to lie across the bend so blades fold rather than fan.
    float ang = aRand.x * 6.2831;
    vec3 right = vec3(cos(ang), 0.0, sin(ang));
    right -= bdir * dot(right, bdir) * min(B, 1.0) * 0.8;
    right = length(right) > 0.2 ? normalize(right) : vec3(-bd.y, 0.0, bd.x);

    // Circular arc of length h with total bend B.
    float t = position.y;
    float Bt = B * t;
    float along = B > 1e-3 ? (1.0 - cos(Bt)) / B : 0.0;
    float up = B > 1e-3 ? sin(Bt) / B : t;
    // Nearly parallel sides, then a sharp taper over the last 35%.
    float w = uWidth * (0.75 + aRand.z * 0.6) * min(1.0, (1.0 - t) / 0.35) * (1.0 - 0.25 * t) * (1.0 + flower * 0.5) * smoothstep(0.0, 0.12, h);
    // Stalk: a thin stem, then a spindle-shaped head over the top third.
    w = mix(w, uWidth * (t > 0.6 ? 1.1 : 0.3), stalk);
    vec3 world = vec3(wp.x, tHeight(wp) - 0.03, wp.y)
               + right * position.x * w
               + (bdir * along + vec3(0.0, up, 0.0)) * h;

    vec3 T = bdir * sin(Bt) + vec3(0.0, cos(Bt), 0.0);
    vec3 N = normalize(cross(right, T));
    vN = normalize(N + right * position.x * 1.6); // rounded blade: edges face sideways

    vWP = world;
    vY = t;
    #ifdef FAR
      // The ground's colour at this distance, so far blades only add texture.
      vTint = sCanopy(wp) * sFloorShade(length(cameraPosition - world)) * (0.95 + aRand.z * 0.1);
    #else
      vTint = sGrassTint(wp) * (0.8 + aRand.z * 0.4) * mix(1.0, 0.8, clump);
    #endif
    vDry = dry;
    vGust = g;
    vFlower = flower + stalk * 2.0;
    vPress = clamp(press, 0.0, 1.0);
    vec4 mvPosition = viewMatrix * vec4(world, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const fragment = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>
  ${STEPPE_GLSL}
  uniform vec3 uSunDir;
  uniform vec3 uSunCol;
  uniform vec3 uSkyCol;
  uniform vec3 uGroundCol;
  uniform vec3 uBodyPos;
  uniform vec2 uBodyFwd;
  varying vec3 vN;
  varying vec3 vWP;
  varying float vY;
  varying vec3 vTint;
  varying float vDry;
  varying float vGust;
  varying float vFlower;
  varying float vPress;

  void main() {
    vec3 V = normalize(cameraPosition - vWP);
    vec3 n = normalize(vN);
    // The back of a blade faces the other way; without this flip it lit as if facing away from the sun.
    if (!gl_FrontFacing) n = -n;

    // Albedo: deep green at the root, tint in the middle, sunlit gold-green tips that dry to straw in gold patches.
    vec3 root = vTint * vec3(0.42, 0.62, 0.42);
    vec3 tip = vTint * vec3(1.32, 1.2, 0.72);
    vec3 straw = vec3(0.30, 0.25, 0.11);
    vec3 alb = mix(root, vTint, smoothstep(0.0, 0.5, vY));
    alb = mix(alb, tip, smoothstep(0.5, 1.0, vY));
    alb = mix(alb, straw, smoothstep(0.55, 1.0, vY) * (0.05 + 0.35 * vDry));
    float pick = fract(vTint.g * 97.0);
    if (vFlower > 1.5) alb = vY > 0.6 ? vec3(0.17, 0.135, 0.06) : mix(root, straw, 0.4); // seed stalk
    else if (vFlower > 0.5 && vY > 0.8) alb = pick < 0.4 ? vec3(0.55, 0.45, 0.06) : pick < 0.75 ? vec3(0.62, 0.62, 0.58) : vec3(0.26, 0.15, 0.40);

    // Horse and rider shadow: march to the body's height along the sun ray and test an ellipse.
    vec2 q = vWP.xz + uSunDir.xz / uSunDir.y * (uBodyPos.y - vWP.y) - uBodyPos.xz;
    vec2 ql = vec2(dot(q, uBodyFwd), dot(q, vec2(-uBodyFwd.y, uBodyFwd.x)));
    float shadow = mix(0.35, 1.0, smoothstep(0.75, 1.15, length(ql / vec2(1.35, 0.5))));

    // Flattened blades lie in the open, so they lose most of their root shade and look paler.
    float ao = mix(mix(0.45, 1.0, smoothstep(0.0, 0.9, vY)), 1.1, vPress * 0.7);
    #ifdef MID
      // Mid blades are seen from above, against the brighter canopy-coloured ground: dark roots read as specks.
      ao = mix(0.75, 1.0, vY);
      alb = mix(vTint, alb, 0.5);
    #endif
    #ifdef FAR
      // Far blades are a few pixels each: colour and shade them like the ground under them, so they
      // add texture and a soft silhouette on rises instead of reading as confetti.
      ao = 1.0;
      // Same colour as the ground at this distance (vTint carries sFloorShade), a slight lift at the tips.
      alb = vTint * mix(0.9, 1.1, vY);
      n = vec3(0.0, 1.0, 0.0);
    #endif
    // Wrap lighting at 0.5 and a hemisphere floor: a thin blade is never darker than the open sky makes it.
    float wrap = clamp(dot(n, uSunDir) * 0.5 + 0.5, 0.0, 1.0);
    #ifdef FAR
      wrap = max(dot(n, uSunDir), 0.0); // plain Lambert, exactly like the ground under it
    #endif
    vec3 hemi = mix(uGroundCol, uSkyCol, 0.5 + 0.5 * max(n.y, 0.2));
    // Light through the blade when looking towards the sun.
    // The sun is high, so judge "towards the sun" mostly by heading.
    float toSun = max(dot(normalize(-V.xz), normalize(uSunDir.xz)), 0.0) * smoothstep(-0.2, 0.3, -V.y + 0.3);
    float trans = (pow(toSun, 2.5) * 0.8 + pow(clamp(dot(-V, uSunDir), 0.0, 1.0), 3.0) * 0.4) * smoothstep(0.15, 1.0, vY);
    float spec = pow(max(dot(n, normalize(uSunDir + V)), 0.0), 20.0) * 0.06 * vY;

    #ifdef FAR
      // Same backlight as the ground under it, so the far blades stay the ground's colour.
      alb *= sBacklit(V, uSunDir);
      trans = 0.0;
      spec = 0.0;
    #endif
    vec3 col = alb * (hemi * ao + uSunCol * wrap * ao * shadow)
             + alb * vec3(1.15, 1.1, 0.55) * uSunCol * trans * 0.9 * shadow
             + uSunCol * spec * shadow;
    // Bent blades show their paler sides: this is what makes gusts read as waves.
    #ifdef FAR
      col *= 1.0 + vGust * 0.16; // exactly like the ground under it (Terrain.tsx)
    #else
      col *= 1.0 + vGust * 0.22 * smoothstep(0.3, 1.0, vY);
    #endif
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

// Trail update: scroll last frame's texture with the moving centre, decay, stamp the horse.
const trailVert = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const trailFrag = /* glsl */ `
  uniform sampler2D uPrev;
  uniform vec2 uShift;
  uniform vec2 uCenter;
  uniform vec2 uPlayer;
  uniform vec2 uFwd;
  uniform float uSpeed;
  uniform float uDecay;
  varying vec2 vUv;
  void main() {
    vec2 puv = vUv + uShift;
    vec4 prev = (puv.x > 0.0 && puv.x < 1.0 && puv.y > 0.0 && puv.y < 1.0) ? texture2D(uPrev, puv) : vec4(0.0);
    prev.z = max(prev.z - uDecay, 0.0);

    vec2 wp = uCenter + (vUv - 0.5) * ${TRAIL_SIZE.toFixed(1)};
    vec2 d = wp - uPlayer;
    vec2 side = vec2(-uFwd.y, uFwd.x);
    vec2 l = vec2(dot(d, uFwd), dot(d, side));
    // Hooves and body: an ellipse under the horse, a little wider at speed.
    float e = length(l / vec2(1.45, 0.62 + 0.12 * min(uSpeed / 10.0, 1.0)));
    float s = 1.0 - smoothstep(0.7, 1.0, e);
    // Blades go down along the direction of travel and out to the side.
    vec2 dir = normalize(uFwd * (0.35 + 0.65 * min(abs(uSpeed) / 8.0, 1.0)) * sign(uSpeed + 0.01) + side * sign(l.y) * 0.8);
    if (s > 0.01) {
      prev.xy = normalize(mix(prev.xy + 1e-4, dir, s));
      prev.z = max(prev.z, s);
    }
    gl_FragColor = prev;
  }
`;

function bladeGeometry(levels: number[]) {
  // Pairs of vertices at each level, then one tip vertex. x is -0.5..0.5 across, y is 0..1 along.
  const pos: number[] = [];
  const idx: number[] = [];
  levels.forEach((y) => pos.push(-0.5, y, 0, 0.5, y, 0));
  pos.push(0, 1, 0);
  for (let i = 0; i < levels.length - 1; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  }
  const last = (levels.length - 1) * 2;
  idx.push(last, last + 1, last + 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

type Ring = { patch: number; ahead: number; lod: number[] };

function makeLayer(count: number, ring: Ring, levels: number[], width: number, far: boolean, tufts: boolean, shared: Record<string, THREE.IUniform>, seed0: number) {
  const { patch } = ring;
  const base = bladeGeometry(levels);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute("position", base.attributes.position);
  const offsets = new Float32Array(count * 2);
  const rand = new Float32Array(count * 4);
  let seed = seed0;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // Roughly normal 0..1 (sum of three uniforms), used for log-normal blade heights.
  const gauss = () => Math.min(1, Math.max(0, 0.5 + (rnd() + rnd() + rnd() - 1.5) * 0.4));
  // Near blades grow as small tufts: 2-4 blades around a shared root, each leaning outward from it
  // within +-25 deg. Roots (and the single mid/far blades) sit on a jittered grid, so the cover is
  // even, with no bare patches and no rows.
  const roots = tufts ? Math.ceil(count / 3) : count;
  const side = Math.ceil(Math.sqrt(roots));
  const cell = patch / side;
  for (let i = 0, n = 0; i < count; n++) {
    const cx = ((n % side) + rnd()) * cell;
    const cz = ((Math.floor(n / side) % side) + rnd()) * cell;
    const k = tufts ? 2 + Math.floor(rnd() * 3) : 1;
    for (let j = 0; j < k && i < count; j++, i++) {
      const a = rnd() * Math.PI * 2;
      const r = tufts ? 0.01 + rnd() * 0.05 : 0;
      offsets[i * 2] = cx + Math.cos(a) * r;
      offsets[i * 2 + 1] = cz + Math.sin(a) * r;
      // The shader leans a blade toward angle aRand.x * 2PI + 1.3 (offsets are x,z = cos,sin).
      const lean = a + (rnd() - 0.5) * 0.87 - 1.3;
      rand.set([!tufts ? rnd() : (((lean / (Math.PI * 2)) % 1) + 1) % 1, gauss(), rnd(), rnd()], i * 4);
    }
  }
  geo.setAttribute("aOffset", new THREE.InstancedBufferAttribute(offsets, 2));
  geo.setAttribute("aRand", new THREE.InstancedBufferAttribute(rand, 4));
  geo.instanceCount = count;
  const uniforms = { ...shared, uCenter: { value: new THREE.Vector2() }, uPatch: { value: patch }, uWidth: { value: width }, uLod: { value: new THREE.Vector4().fromArray(ring.lod) } };
  const mat = new THREE.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    uniforms,
    fog: true,
    side: THREE.DoubleSide,
    defines: far ? { FAR: "" } : tufts ? {} : { MID: "" },
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return { mesh, ring, center: uniforms.uCenter.value as THREE.Vector2 };
}

function makeTrail() {
  const opts = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
  const targets = [new THREE.WebGLRenderTarget(TRAIL_RES, TRAIL_RES, opts), new THREE.WebGLRenderTarget(TRAIL_RES, TRAIL_RES, opts)];
  const uniforms = {
    uPrev: { value: targets[0].texture },
    uShift: { value: new THREE.Vector2() },
    uCenter: { value: new THREE.Vector2() },
    uPlayer: { value: new THREE.Vector2() },
    uFwd: { value: new THREE.Vector2(0, -1) },
    uSpeed: { value: 0 },
    uDecay: { value: 0 },
  };
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: trailVert, fragmentShader: trailFrag, uniforms, depthTest: false, depthWrite: false }));
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  return { targets, uniforms, scene, camera: new THREE.Camera(), quad, read: 0, primed: false };
}

export function Grass({ count }: { count: number }) {
  const { layers, shared, trail } = useMemo(() => {
    const trail = makeTrail();
    const shared: Record<string, THREE.IUniform> = {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uTime: windTime,
      uTrail: { value: trail.targets[0].texture },
      uTrailCenter: { value: new THREE.Vector2() },
      uSunDir: { value: SUN.dir.clone() },
      uSunCol: { value: new THREE.Color(SUN.color).multiplyScalar(SUN_INTENSITY) },
      uSkyCol: { value: new THREE.Color(HEMI.sky).multiplyScalar(HEMI.intensity) },
      uGroundCol: { value: new THREE.Color(HEMI.ground).multiplyScalar(HEMI.intensity) },
      uBodyPos: { value: new THREE.Vector3() },
      uBodyFwd: { value: new THREE.Vector2(0, -1) },
    };
    // Blade counts are 0.75 / 0.45 / 0.4 x count, at 7 / 5 / 3 vertices each: about 783k vertices on
    // the high tier (was 871k) and 191k on low (was 213k). The low tier has far fewer blades, so they
    // are wider to keep the cover.
    const high = count >= 60000;
    const rings = high ? RINGS : RINGS_LOW;
    const layers = [
      makeLayer(Math.round(count * 0.75), rings.near, [0, 0.4, 0.72], high ? 0.042 : 0.06, false, true, shared, 1337),
      makeLayer(Math.round(count * 0.45), rings.mid, [0, 0.5], high ? 0.075 : 0.13, false, false, shared, 4242),
      makeLayer(Math.round(count * 0.4), rings.far, [0], high ? 0.2 : 0.24, true, false, shared, 7331),
    ];
    return { layers, shared, trail };
  }, [count]);

  useEffect(
    () => () => {
      for (const l of layers) {
        l.mesh.geometry.dispose();
        (l.mesh.material as THREE.Material).dispose();
      }
      trail.targets.forEach((t) => t.dispose());
      trail.quad.geometry.dispose();
      (trail.quad.material as THREE.Material).dispose();
    },
    [layers, trail],
  );

  useFrame(({ camera, gl }, dt) => {
    const paused = useStore.getState().paused;
    if (!paused) shared.uTime.value += dt;
    // Centre each patch ahead of the camera so the visible field is covered.
    const dir = camera.getWorldDirection(tmp);
    const len = Math.hypot(dir.x, dir.z) || 1;
    const fx = dir.x / len;
    const fz = dir.z / len;
    for (const l of layers) l.center.set(camera.position.x + fx * l.ring.ahead, camera.position.z + fz * l.ring.ahead);

    const p = riderPose;
    const hx = -Math.sin(p.yaw);
    const hz = -Math.cos(p.yaw);
    shared.uBodyPos.value.set(p.x, p.y + 1.45, p.z);
    shared.uBodyFwd.value.set(hx, hz);

    // Trail pass, centred on the horse and snapped to whole texels so it doesn't swim.
    if (paused && trail.primed) return;
    const texel = TRAIL_SIZE / TRAIL_RES;
    const cx = Math.round(p.x / texel) * texel;
    const cz = Math.round(p.z / texel) * texel;
    const u = trail.uniforms;
    const old = shared.uTrailCenter.value as THREE.Vector2;
    u.uShift.value.set((cx - old.x) / TRAIL_SIZE, (cz - old.y) / TRAIL_SIZE);
    if (!trail.primed || Math.abs(u.uShift.value.x) > 0.5 || Math.abs(u.uShift.value.y) > 0.5) u.uShift.value.set(9, 9); // teleport: start clean
    u.uCenter.value.set(cx, cz);
    u.uPlayer.value.set(p.x, p.z);
    u.uFwd.value.set(hx, hz);
    u.uSpeed.value = p.speed;
    u.uDecay.value = Math.min(dt, 0.1) / RECOVER;
    u.uPrev.value = trail.targets[trail.read].texture;
    const write = trail.targets[1 - trail.read];
    const prevTarget = gl.getRenderTarget();
    gl.setRenderTarget(write);
    gl.render(trail.scene, trail.camera);
    gl.setRenderTarget(prevTarget);
    trail.read = 1 - trail.read;
    trail.primed = true;
    shared.uTrail.value = write.texture;
    old.set(cx, cz);
  });

  return (
    <>
      {layers.map((l) => (
        <primitive key={l.ring.patch} object={l.mesh} />
      ))}
    </>
  );
}

const tmp = new THREE.Vector3();
