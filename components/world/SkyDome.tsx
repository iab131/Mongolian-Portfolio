"use client";

import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";

/**
 * Shared sky constants. The shadow-casting sun lives in Rider.tsx at offset (34, 42, 26) from the
 * horse; SUN.dir matches it so the disc, cloud lighting and cloud shadows agree with the shadows.
 */
export const SUN = {
  dir: new THREE.Vector3(34, 42, 26).normalize(),
  color: "#ffdcb0",
};
/** Haze colour at the horizon. The fog fades everything to this, so the land melts into the sky. */
export const HORIZON = "#bccad8";
const ZENITH = "#1d4f9c";
const CLOUD_HEIGHT = 150;

/**
 * Value-noise clouds on a flat layer at CLOUD_HEIGHT, anchored in world space. Shared by the sky
 * (the clouds you see) and the fog chunk (their shadows on the ground), so both drift together.
 */
const CLOUD_GLSL = /* glsl */ `
  float cHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float cNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(cHash(i), cHash(i + vec2(1, 0)), f.x), mix(cHash(i + vec2(0, 1)), cHash(i + vec2(1, 1)), f.x), f.y);
  }
  // Raw cloud density at world xz (about 0..1.3). t = seconds (wind drift).
  float cloudRaw(vec2 xz, float t) {
    vec2 p = xz * 0.022 + vec2(t * 0.028, t * 0.011);
    float n = 0.0, a = 0.55;
    mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
    for (int i = 0; i < 5; i++) {
      float v = cNoise(p);
      n += a * (i < 2 ? v : 1.0 - abs(2.0 * v - 1.0) * 0.9); // billowed fine octaves: lumpy cumulus edges
      p = m * p + vec2(t * 0.014, 0.0);
      a *= 0.45;
    }
    // Large-scale mask groups puffs into separate cumulus with open blue between them.
    float mask = smoothstep(0.4, 0.75, cNoise(xz * 0.006 + vec2(3.1, t * 0.006)));
    return n * mask * 1.3;
  }
  // Cumulus coverage in 0..1: the visible outline and the ground shadow.
  float cloudCover(vec2 xz, float t) { return smoothstep(0.45, 0.8, cloudRaw(xz, t)); }
`;

const SUN_GLSL = `const vec3 SUN_DIR = vec3(${SUN.dir.toArray().map((v) => v.toFixed(5)).join(",")});`;

// ───────────── Fog: height-attenuated aerial haze + drifting cloud shadows ─────────────
// Patched once into three's shared fog chunks, so every fogged material (terrain, grass, gers,
// herds, particles) gets the same haze. The scene uses SteppeFog below: fogNear carries the clock
// for the cloud drift, fogFar carries the haze density. The interior has no fog, so is untouched.
THREE.ShaderChunk.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogRay;
#endif
`;
THREE.ShaderChunk.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogRay = transpose(mat3(viewMatrix)) * mvPosition.xyz; // camera → vertex, world axes
#endif
`;
THREE.ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogRay;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
  ${SUN_GLSL}
  ${CLOUD_GLSL}
#endif
`;
THREE.ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogFactor = 1.0 - exp(- fogDensity * fogDensity * vFogDepth * vFogDepth);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
  #else
    {
      // Cloud shadow: march from this point towards the sun up to the cloud layer.
      vec3 wp = cameraPosition + vFogRay;
      vec2 hit = wp.xz + SUN_DIR.xz * ((${CLOUD_HEIGHT.toFixed(1)} - wp.y) / SUN_DIR.y);
      float shade = cloudCover(hit, fogNear);
      gl_FragColor.rgb *= 1.0 - 0.32 * shade;
      // Exponential haze thinning with height (analytic integral along the view ray).
      float d = length(vFogRay);
      float k = 0.018;
      float y0 = max(cameraPosition.y, 0.0);
      float dy = vFogRay.y;
      float kd = k * dy;
      float along = exp(-k * y0) * (abs(kd) > 1e-3 ? (1.0 - exp(-kd)) / kd : 1.0);
      float fogFactor = 1.0 - exp(- fogFar * d * along);
      // Aerial perspective also greys colour out: distant grass turns sage, not lime.
      float lum = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(lum), 0.35 * smoothstep(0.0, 0.45, fogFactor));
      // Haze in the sun's direction scatters warm light.
      float mu = max(dot(normalize(vFogRay), SUN_DIR), 0.0);
      vec3 haze = fogColor + vec3(0.16, 0.09, 0.0) * pow(mu, 6.0);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, haze, fogFactor);
    }
  #endif
#endif
`;

/** Linear Fog used as a carrier: near = cloud clock (s), far = haze density per metre. */
export class SteppeFog extends THREE.Fog {
  constructor(density: number) {
    super(HORIZON, 0, density);
  }
}

export function SteppeAtmosphere({ density = 0.0015 }: { density?: number }) {
  const fog = useMemo(() => new SteppeFog(density), [density]);
  useFrame(({ clock }) => (fog.near = clock.elapsedTime % 100000));
  return <primitive attach="fog" object={fog} />;
}

// ───────────────────────── Sky dome ─────────────────────────

const vertex = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const fragment = /* glsl */ `
  uniform vec3 uHorizon;
  uniform vec3 uZenith;
  uniform vec3 uSunColor;
  uniform float uTime;
  varying vec3 vDir;
  ${SUN_GLSL}
  ${CLOUD_GLSL}
  void main() {
    vec3 dir = normalize(vDir);
    float h = max(dir.y, 0.0);
    float mu = dot(dir, SUN_DIR);

    // Rayleigh-like gradient: deep zenith, a broad milky band near the horizon.
    vec3 col = mix(uHorizon, uZenith, pow(h, 0.42));
    col = mix(col, uHorizon * 1.04, exp(-h * 22.0) * 0.6);
    // Sky is darker opposite the sun, brighter and warmer around it (Mie forward scattering).
    col *= 0.93 + 0.1 * (mu * 0.5 + 0.5);
    // Mixed towards white, not added: adding warm light to blue sky turns it lavender. The broad
    // lobe goes to a neutral white (blue → pale blue); only the tight core near the disc is warm.
    float broad = pow(max(mu, 0.0), 8.0) * 0.18;
    float core = pow(max(mu, 0.0), 120.0) * 0.55;
    col = mix(col, vec3(1.0, 1.0, 0.97) * 1.15, broad);
    vec3 warm = uSunColor * vec3(1.0, 0.97, 0.9) * 1.3;
    col = mix(col, warm, clamp(core, 0.0, 1.0));
    col.b = min(col.b, mix(col.b, col.r, clamp(core * 4.0, 0.0, 1.0))); // blue never above red in the halo
    // Below the horizon: the haze colour, so the land edge never shows a seam.
    col = mix(col, uHorizon, smoothstep(0.02, -0.04, dir.y));

    // Clouds on a flat layer above the camera.
    float cover = 0.0;
    if (dir.y > 0.015) {
      float t = (${CLOUD_HEIGHT.toFixed(1)} - cameraPosition.y) / dir.y;
      vec2 p = cameraPosition.xz + dir.xz * t;
      float raw = cloudRaw(p, uTime);
      float c = smoothstep(0.36, 0.95, raw); // wide ramp: feathered, wispy edges
      if (c > 0.001) {
        // Self-shadow: more cloud between this point and the sun means it sits in its own shade;
        // less means it is the sun-facing side, which gets a bright rim.
        float toSun = cloudRaw(p + normalize(SUN_DIR.xz) * 5.0, uTime) - raw;
        float thick = smoothstep(0.5, 1.05, raw);
        vec3 base = vec3(0.35, 0.40, 0.52); // #9fb0c6 in linear, the shaded underside
        vec3 lit = vec3(1.0, 0.97, 0.92);
        vec3 cloud = mix(lit, base, thick * 0.85);
        cloud *= 1.0 - clamp(toSun * 1.6, 0.0, 0.55);
        cloud = mix(cloud, lit * 1.08, clamp(-toSun * 2.0, 0.0, 1.0) * (1.0 - thick * 0.5));
        cloud += vec3(1.0, 0.96, 0.88) * pow(max(mu, 0.0), 6.0) * 0.4 * (1.0 - thick); // silver lining near the sun
        float alpha = c;
        // Far clouds sink into the horizon haze.
        float far = exp(-dir.y * 9.0);
        cloud = mix(cloud, uHorizon * 1.02, far * 0.75);
        cover = alpha * (1.0 - far * 0.55);
        col = mix(col, cloud, cover);
      }
    }

    // Sun disc with a soft limb, then a tight halo.
    float disc = smoothstep(0.99955, 0.99975, mu);
    col += (vec3(1.0, 0.93, 0.80) * disc * 6.0 + uSunColor * pow(max(mu, 0.0), 900.0) * 1.2) * (1.0 - cover * 0.92);

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function SkyDome() {
  const mesh = useRef<THREE.Mesh>(null);
  const uniforms = useMemo(
    () => ({
      uHorizon: { value: new THREE.Color(HORIZON) },
      uZenith: { value: new THREE.Color(ZENITH) },
      uSunColor: { value: new THREE.Color(SUN.color) },
      uTime: { value: 0 },
    }),
    [],
  );
  useFrame(({ camera, clock }) => {
    mesh.current?.position.copy(camera.position);
    uniforms.uTime.value = clock.elapsedTime % 100000;
  });
  return (
    <mesh ref={mesh} renderOrder={-1} frustumCulled={false}>
      <sphereGeometry args={[400, 48, 24]} />
      <shaderMaterial side={THREE.BackSide} depthWrite={false} fog={false} toneMapped vertexShader={vertex} fragmentShader={fragment} uniforms={uniforms} />
    </mesh>
  );
}
