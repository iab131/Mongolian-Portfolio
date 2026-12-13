"use client";

import { useFrame } from "@react-three/fiber";
import { useRef } from "react";
import { gerById } from "@/content/gers";
import { GER_SITES } from "@/lib/layout";
import { useStore } from "@/lib/store";
import { Camp } from "./Camp";
import { chimneyTop, Ger } from "./Ger";
import { Grass } from "./Grass";
import { Life } from "./Life";
import { Ovoo } from "./Ovoo";
import { Particles, type ParticlesHandle } from "./Particles";
import { Props } from "./Props";
import { Rider } from "./Rider";
import { SkyDome, SteppeAtmosphere } from "./SkyDome";
import { Terrain } from "./Terrain";

const CHIMNEYS = GER_SITES.map(chimneyTop);

function ChimneySmoke() {
  const pool = useRef<ParticlesHandle>(null);
  const acc = useRef(0);
  useFrame((_, dt) => {
    if (useStore.getState().paused || !pool.current) return;
    acc.current += dt;
    while (acc.current > 0.22) {
      acc.current -= 0.22;
      for (const [x, y, z] of CHIMNEYS) {
        pool.current.emit(x, y, z, 0.25 + Math.random() * 0.2, 0.9 + Math.random() * 0.3, 0.1 + Math.random() * 0.15);
      }
    }
  });
  return <Particles ref={pool} max={220} color="#efebe4" life={6} size0={0.6} size1={3.2} alpha={0.4} drag={0.35} rise={0.05} />;
}

export function WorldScene() {
  const nearGerId = useStore((s) => s.nearGerId);
  const quality = useStore((s) => s.quality);
  const high = quality === "high";
  return (
    <>
      <SteppeAtmosphere />
      {/* Key = warm sun (in Rider, follows the horse). Fill = cool sky above, warm grass bounce below. Rim = faint sky light from the side opposite the sun. */}
      <hemisphereLight args={["#a9c4ec", "#6f6136", 0.95]} />
      <directionalLight position={[-40, 25, -50]} intensity={0.35} color="#b9cdf0" />
      <SkyDome />
      <Terrain />
      <Grass count={high ? 90000 : 22000} />
      <Ovoo />
      {GER_SITES.map((site) => (
        <Ger key={site.id} site={site} ger={gerById[site.id]} highlighted={nearGerId === site.id} />
      ))}
      <Props />
      <Life />
      <Camp high={high} />
      <ChimneySmoke />
      <Rider shadows={high} />
    </>
  );
}
