"use client";

import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { GER_SITES, OVOO, WORLD_RADIUS } from "@/lib/layout";
import { SUN } from "./SkyDome";
import { heightAt, STEPPE_GLSL, TERRAIN_GLSL, windTime } from "@/lib/terrain";

const SIZE = WORLD_RADIUS * 4.2;
const SEGMENTS = 320;

// Ground colour is computed per pixel from world position: the same grass colour field as the
// blades (so no mud shows past the last blade), worn tracks and trampled rings with ragged edges,
// then slope- and height-driven rock and snow on the mountains. Haze comes from the shared fog chunk.
const groundGLSL = /* glsl */ `
  ${TERRAIN_GLSL}
  ${STEPPE_GLSL}
  varying vec3 vWPos;
  varying vec3 vWNormal;
  uniform float uTime;
  uniform vec3 uSunDir;
  float fbm(vec2 p) { return sNoise(p) * 0.5 + sNoise(p * 2.1 + 3.7) * 0.3 + sNoise(p * 4.3 + 7.1) * 0.2; }
  // Gullies run downhill, and the mountains ring the valley, so downhill is roughly radial. Polar
  // noise (tight across the slope, long down it) makes streaks that follow the fall line. Near the
  // atan seam (angle = +-PI) two samples are mixed half and half so the seam doesn't show.
  float gully(vec2 p) {
    float a = atan(p.y, p.x), r = length(p) * 0.035;
    float w = 0.5 * smoothstep(2.7, 3.1416, abs(a));
    return mix(fbm(vec2(a * 22.0, r)), fbm(vec2((a - sign(a) * 6.2832) * 22.0, r)), w);
  }
  vec3 terrainNormal(vec3 wp, vec3 n) {
    float m = smoothstep(2.0, 10.0, tMountains(wp.xz));
    float slope = 1.0 - n.y;
    if (m <= 0.0 || slope < 0.05) return n;
    float e = 0.6;
    float h0 = gully(wp.xz), hx = gully(wp.xz + vec2(e, 0.0)), hz = gully(wp.xz + vec2(0.0, e));
    vec2 g = vec2(hx - h0, hz - h0) / e;
    // Steeper ground carries deeper gullies; flat benches stay smooth.
    return normalize(n - vec3(g.x, 0.0, g.y) * 9.0 * m * smoothstep(0.08, 0.45, slope));
  }
  vec3 groundColor(vec3 wp, vec3 n, float dist) {
    vec2 p = wp.xz;
    float fine = fbm(p * 0.9);
    // Grass layer, x PI because the blades' shader lights albedo directly while three's Lambert
    // divides by PI. sFloorShade takes it from the dark root shade between near blades to the
    // canopy colour from afar, the same curve the far blades use.
    vec3 grass = sCanopy(p) * PI * mix(0.9, 1.07, fine);
    // Micro-blades: octaves of fine noise, combed a little downwind, stand in for grass too small to
    // draw. Each octave fades out once a pixel covers half its period, so nothing shimmers.
    float px = max(length(fwidth(p)), 1e-4);
    vec2 r = vec2(dot(p, WIND_DIR), dot(p, vec2(-WIND_DIR.y, WIND_DIR.x)));
    float blades = 0.0;
    for (int i = 0; i < 5; i++) {
      float f = 0.8 * pow(2.6, float(i));
      float a = 1.0 - smoothstep(0.18, 0.4, px * f);
      blades += (sNoise(vec2(r.x * f * 0.45, r.y * f) + float(i) * 7.3) - 0.5) * a * (0.25 + 0.1 * float(i));
    }
    vec3 col = grass * sFloorShade(dist) * (1.0 + blades) * mix(vec3(0.92, 0.95, 0.9), vec3(1.06, 1.03, 0.98), sNoise(p * 1.3 + 4.0));
    // Gust fronts brighten the field as they bend the blades over: the same waves roll on past the last blade.
    col *= 1.0 + sGust(p, uTime) * 0.16;
    col *= sBacklit(normalize(cameraPosition - wp), uSunDir);

    // Worn tracks: bare packed earth with ragged edges and two faint ruts.
    // Width wanders along the track, and a thinner strip of grass survives down the middle between the ruts.
    float d = tTrack(p) * (0.75 + 0.6 * fbm(p * 0.07)) + (fbm(p * 0.6) - 0.5) * 0.9;
    float track = 1.0 - smoothstep(0.3, 1.25, d);
    track *= mix(0.55, 1.0, smoothstep(0.08, 0.4, abs(d - 0.05)));
    vec3 dirt = mix(vec3(0.20, 0.155, 0.10), vec3(0.27, 0.215, 0.145), fine);
    col = mix(col, dirt, track * 0.8);
    col *= 1.0 - (1.0 - smoothstep(0.0, 0.3, abs(d - 0.55))) * track * 0.18;

    // Trampled ground around gers and the ovoo.
    float ring = 1.0;
${[...GER_SITES, OVOO].map((s) => `    ring = min(ring, smoothstep(0.0, 4.5, length(p - vec2(${s.x.toFixed(2)}, ${s.z.toFixed(2)})) - ${s.radius.toFixed(2)} + (fine - 0.5) * 2.0));`).join("\n")}
    col = mix(col, mix(dirt, grass, 0.45), (1.0 - ring) * 0.55);

    // Mountains: olive lower slopes, rock on steep faces and high ground, snow on flatter high ground.
    float m = tMountains(p);
    float slope = 1.0 - n.y;
    float strata = fbm(vec2(p.x * 0.05, wp.y * 0.35));
    vec3 olive = vec3(0.14, 0.13, 0.065) * mix(0.85, 1.1, fine);
    vec3 rock = mix(vec3(0.075, 0.07, 0.065), vec3(0.15, 0.135, 0.12), strata);
    col = mix(col, olive, smoothstep(1.0, 8.0, m) * 0.8);
    col = mix(col, rock, clamp(smoothstep(10.0, 30.0, wp.y) * 0.75 + smoothstep(0.28, 0.55, slope), 0.0, 1.0) * smoothstep(1.0, 6.0, m));
    float snowLine = 34.0 + (fbm(p * 0.04) - 0.5) * 14.0;
    // Snow lies in the gullies first and breaks up on the ribs between them.
    float snow = smoothstep(snowLine, snowLine + 7.0, wp.y + (gully(p) - 0.5) * 14.0) * (1.0 - smoothstep(0.38, 0.6, slope));
    col = mix(col, vec3(0.80, 0.82, 0.86), snow);
    return col;
  }
`;

function groundMaterial() {
  // Lambert: grass, rock and snow here are all matte; a specular lobe made the slopes look like plastic.
  const mat = new THREE.MeshLambertMaterial();
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = windTime;
    shader.uniforms.uSunDir = { value: SUN.dir };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNormal;")
      .replace(
        "#include <fog_vertex>",
        "#include <fog_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWNormal = normalize(mat3(modelMatrix) * objectNormal);",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${groundGLSL}`)
      .replace(
        "#include <map_fragment>",
        "diffuseColor.rgb = groundColor(vWPos, terrainNormal(vWPos, normalize(vWNormal)), length(cameraPosition - vWPos));",
      )
      .replace(
        "#include <normal_fragment_maps>",
        // Fine relief on the mountains (gullies, scree) that the mesh is too coarse to carry.
        "#include <normal_fragment_maps>\nnormal = normalize((viewMatrix * vec4(terrainNormal(vWPos, normalize(vWNormal)), 0.0)).xyz);",
      );
  };
  return mat;
}

export function Terrain() {
  const { geometry, material } = useMemo(() => {
    const g = new THREE.PlaneGeometry(SIZE, SIZE, SEGMENTS, SEGMENTS);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(pos.getX(i), pos.getZ(i)));
    g.computeVertexNormals();
    return { geometry: g, material: groundMaterial() };
  }, []);
  useEffect(() => () => (geometry.dispose(), material.dispose()), [geometry, material]);

  return <mesh geometry={geometry} material={material} receiveShadow />;
}
