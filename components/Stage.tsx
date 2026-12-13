"use client";

import { Canvas, useThree } from "@react-three/fiber";
import { Bloom, BrightnessContrast, EffectComposer, HueSaturation, Noise, ToneMapping, Vignette } from "@react-three/postprocessing";
import { BlendFunction, ToneMappingMode } from "postprocessing";
import { useEffect, useState } from "react";
import * as THREE from "three";
import { bindRideKeys } from "@/lib/input";
import { qaEnabled } from "@/lib/qa";
import { riderPose } from "@/lib/rider";
import { useStore } from "@/lib/store";
import { InteriorScene } from "./interior/InteriorScene";
import { LabelProjector } from "./LabelAnchor";
import { QaHooks } from "./QaHooks";
import { WorldScene } from "./world/WorldScene";

/** ?quality=high|low pins the tier (QA, or a user who wants it); the monitor then stays off. */
function pinnedQuality() {
  const q = new URLSearchParams(window.location.search).get("quality");
  return q === "high" || q === "low" ? q : null;
}

/** Start phones and low-memory devices on the low tier; FrameCap's tier monitor can drop desktop later. */
function initialQuality() {
  const pinned = pinnedQuality();
  if (pinned) return pinned;
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
  return coarse || mem <= 4 ? "low" : "high";
}

/**
 * Renders at most ~60 fps (less while an overlay covers the scene) instead of every display
 * refresh. On 144–240 Hz laptop panels this cuts CPU/GPU work by 2–4×. Steady pacing: a frame
 * renders when at least one target interval (minus half a refresh) has passed.
 *
 * It also runs the tier monitor. Frame rate is judged against the cap's own target (an idle 30 fps
 * is not a slow machine), only from 7 s after start (shader compiles stall the first seconds), and
 * only on 1 s windows without a hitch. Four slow seconds in a row drop to low; if the monitor
 * dropped it, four smooth 60-target seconds win high back. At most 3 switches, so it never ping-pongs.
 */
function FrameCap({ monitor }: { monitor: boolean }) {
  const advance = useThree((s) => s.advance);
  const clock = useThree((s) => s.clock);
  useEffect(() => {
    let raf = 0;
    let last = 0;
    let prev = 0;
    let refresh = 16.7; // measured display refresh interval (ms), smoothed
    // QA only: ?qa&fps=N overrides the cap (e.g. fps=1000 to compare against uncapped rendering).
    const q = new URLSearchParams(window.location.search);
    const qaFps = qaEnabled() && q.has("fps") ? Number(q.get("fps")) : 0;
    // Idle (no input for 1.5 s and the horse standing still) drops to 30 fps.
    let lastInput = 0;
    const poke = () => (lastInput = performance.now());
    const events = ["keydown", "pointerdown", "pointermove", "wheel", "touchstart"] as const;
    events.forEach((e) => window.addEventListener(e, poke, { passive: true }));
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      const gap = prev ? t - prev : 0;
      if (prev) refresh += (Math.min(50, gap) - refresh) * 0.05;
      prev = t;
      const s = useStore.getState();
      const idle = t - lastInput > 1500 && Math.abs(riderPose.speed) < 0.1;
      const fps = qaFps || (s.overlay ? 15 : s.projectSlug || idle ? 30 : 60);
      judge(t, fps, gap > 250);
      if (t - last >= 1000 / fps - refresh / 2) {
        winFrames++;
        if (!last) clock.elapsedTime = t / 1000 - 1 / 60; // no giant first delta
        last = t;
        advance(t / 1000);
      }
    };
    // Tier monitor state: current 1 s window, consecutive slow/smooth windows, switches so far.
    let winStart = 0, winFrames = 0, winFps = 0, slow = 0, smooth = 0, flips = 0, dropped = false, armAt = 0;
    const judge = (t: number, fps: number, hitch: boolean) => {
      if (!armAt) armAt = t + 7000;
      if (hitch || fps !== winFps) return void ((winStart = t), (winFrames = 0), (winFps = fps));
      if (t - winStart < 1000) return;
      const ratio = (winFrames * 1000) / (t - winStart) / fps;
      winStart = t;
      winFrames = 0;
      if (!monitor || qaFps || t < armAt || flips >= 3) return;
      slow = ratio < 0.67 ? slow + 1 : 0;
      smooth = ratio > 0.92 && fps === 60 ? smooth + 1 : 0;
      const s = useStore.getState();
      if (slow >= 4 && s.quality === "high") {
        s.setQuality("low");
        dropped = true;
        flips++;
        slow = 0;
      } else if (smooth >= 4 && dropped && s.quality === "low") {
        s.setQuality("high");
        flips++;
        smooth = 0;
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      events.forEach((e) => window.removeEventListener(e, poke));
    };
  }, [advance, clock, monitor]);
  return null;
}

/**
 * High tier only. MSAA x4, a soft bloom that only catches the sun, hearth and glints, ACES tone
 * mapping (same curve as the low tier's renderer), a light grade (a touch of contrast and warmth), vignette and a faint grain
 * so gradients never band. All of it merges into one effect pass.
 */
function Post() {
  return (
    <EffectComposer multisampling={4}>
      <Bloom mipmapBlur luminanceThreshold={1.1} luminanceSmoothing={0.3} intensity={0.35} radius={0.7} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
      <BrightnessContrast contrast={0.06} />
      <HueSaturation saturation={0.05} />
      <Vignette offset={0.3} darkness={0.38} />
      <Noise premultiply blendFunction={BlendFunction.SCREEN} opacity={0.035} />
    </EffectComposer>
  );
}

/** The WebGL canvas. Client-only, loaded with next/dynamic. */
export default function Stage() {
  const mode = useStore((s) => s.mode);
  const gerId = useStore((s) => s.gerId);
  const quality = useStore((s) => s.quality);
  const setQuality = useStore((s) => s.setQuality);
  const [qa] = useState(qaEnabled);
  const [pinned] = useState(pinnedQuality);

  useEffect(bindRideKeys, []);
  useEffect(() => setQuality(initialQuality()), [setQuality]);

  const high = quality === "high";

  return (
    <Canvas
      shadows={high ? { type: THREE.PCFSoftShadowMap } : false}
      dpr={high ? [1, 2] : [1, 1.5]}
      camera={{ fov: 55, near: 0.1, far: 900, position: [0, 6, 60] }}
      gl={{ antialias: !high, powerPreference: "high-performance", toneMappingExposure: 1.05 }}
      frameloop="never"
      onPointerMissed={() => (document.body.style.cursor = "")}
    >
      <FrameCap monitor={!pinned} />
      {qa && <QaHooks />}
      {mode === "interior" && gerId ? <InteriorScene key={gerId} gerId={gerId} /> : <WorldScene />}
      <LabelProjector />
      {high && <Post />}
    </Canvas>
  );
}
