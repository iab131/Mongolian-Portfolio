"use client";

import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { readRide } from "@/lib/input";
import { ENTER_RANGE, GER_SITES, OVOO, WORLD_RADIUS } from "@/lib/layout";
import { riderPose } from "@/lib/rider";
import { isUiBlocking, useStore } from "@/lib/store";
import { heightAt } from "@/lib/terrain";
import { contactTexture } from "@/lib/worldMaterials";
import { Horse, type HorseHandle } from "./Horse";
import { Particles, type ParticlesHandle } from "./Particles";
import { CAMP_COLLIDERS } from "./Camp";
import { SUN } from "./SkyDome";
import { PROP_COLLIDERS } from "./Props";

// Kinematic horse: no physics engine. Heavy, smoothed acceleration and turning.
const TROT = 8;
const GALLOP = 17;
const REVERSE = -2.5;
const ACCEL = 1.5; // spring rate (1/s) when speeding up
const BRAKE = 2.1;
const HORSE_RADIUS = 1.3;
const COLLIDERS = [...GER_SITES, OVOO, ...PROP_COLLIDERS, ...CAMP_COLLIDERS];
const want = new THREE.Vector3();
const lookWant = new THREE.Vector3();
const camPos = new THREE.Vector3();
const camTmp = new THREE.Vector3();
const reduceMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const damp = (k: number, dt: number) => 1 - Math.exp(-k * dt);

export function Rider({ shadows }: { shadows: boolean }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const group = useRef<THREE.Group>(null);
  const pitchGroup = useRef<THREE.Group>(null);
  const horse = useRef<HorseHandle>(null);
  const dust = useRef<ParticlesHandle>(null);
  const blob = useRef<THREE.Mesh>(null);
  const sun = useRef<THREE.DirectionalLight>(null);
  const spawnVersion = useStore((s) => s.spawnVersion);

  const st = useRef({
    pos: new THREE.Vector3(),
    yaw: 0,
    yawVel: 0,
    speed: 0,
    accel: 0,
    camYaw: 0,
    camVel: new THREE.Vector3(),
    bob: 0,
    cruise: 0,
    pitch: 0,
    roll: 0,
    snap: true,
    look: new THREE.Vector3(),
    fov: 55,
    t: 0,
  });

  useEffect(() => {
    const { spawn } = useStore.getState();
    const s = st.current;
    s.pos.set(spawn.x, heightAt(spawn.x, spawn.z), spawn.z);
    s.yaw = spawn.yaw;
    s.speed = spawn.speed ?? 0;
    s.cruise = spawn.speed ?? 0; // QA can start the horse cruising; any input takes over
    s.yawVel = 0;
    s.accel = 0;
    s.camYaw = spawn.yaw;
    s.camVel.set(0, 0, 0);
    s.snap = true;
  }, [spawnVersion]);

  useFrame((_, rawDt) => {
    const paused = useStore.getState().paused;
    const dt = paused ? 0 : Math.min(rawDt, 0.05);
    const s = st.current;
    s.t += dt;
    const input = isUiBlocking() ? { throttle: 0, steer: 0, gallop: false } : readRide();
    if (input.throttle !== 0) s.cruise = 0;

    // Speed: trot by default, gallop with Shift. A critically damped spring on speed gives an
    // S-shaped pickup (no jerk off the mark) and a firmer, still smooth, stop.
    let target = input.throttle > 0 ? (input.gallop ? GALLOP : TROT) : input.throttle < 0 ? REVERSE : 0;
    if (input.throttle === 0 && s.cruise) target = s.cruise;
    const w = Math.abs(target) > Math.abs(s.speed) ? ACCEL : BRAKE;
    s.accel += (w * w * (target - s.speed) - 2 * w * s.accel) * dt;
    s.speed += s.accel * dt;
    if (Math.abs(s.speed) < 0.02 && target === 0) {
      s.speed = 0;
      s.accel = 0;
    }

    // Turning with inertia; wider turns at a gallop; the horse banks into the turn.
    const sp01 = Math.min(1, Math.abs(s.speed) / GALLOP);
    const turnRate = THREE.MathUtils.lerp(1.7, 1.0, sp01);
    s.yawVel += (input.steer * turnRate - s.yawVel) * damp(4.5, dt);
    s.yaw += s.yawVel * dt * (s.speed < -0.1 ? -1 : 1);
    const bank = THREE.MathUtils.clamp(s.yawVel * Math.abs(s.speed) * 0.011, -0.13, 0.13);
    s.roll += (bank - s.roll) * damp(4, dt);

    const fx = -Math.sin(s.yaw);
    const fz = -Math.cos(s.yaw);
    s.pos.x += fx * s.speed * dt;
    s.pos.z += fz * s.speed * dt;

    for (const c of COLLIDERS) {
      const dx = s.pos.x - c.x;
      const dz = s.pos.z - c.z;
      const d = Math.hypot(dx, dz);
      const min = c.radius + HORSE_RADIUS;
      if (d < min && d > 1e-4) {
        s.pos.x = c.x + (dx / d) * min;
        s.pos.z = c.z + (dz / d) * min;
      }
    }
    const r = Math.hypot(s.pos.x, s.pos.z);
    if (r > WORLD_RADIUS) {
      s.pos.x *= WORLD_RADIUS / r;
      s.pos.z *= WORLD_RADIUS / r;
      s.speed *= 0.9;
    }

    s.pos.y = heightAt(s.pos.x, s.pos.z);
    const hF = heightAt(s.pos.x + fx * 1.2, s.pos.z + fz * 1.2);
    const hB = heightAt(s.pos.x - fx * 1.2, s.pos.z - fz * 1.2);
    s.pitch += (Math.atan2(hF - hB, 2.4) - s.pitch) * damp(8, dt);

    if (group.current) {
      group.current.position.copy(s.pos);
      group.current.rotation.set(0, s.yaw, 0);
    }
    if (pitchGroup.current) pitchGroup.current.rotation.set(s.pitch, 0, s.roll);
    horse.current?.update(dt, s.speed, s.t, s.yawVel);
    riderPose.gait += horse.current?.strideDelta ?? 0;

    // Hoof dust on contact, stronger at speed
    const sp = Math.abs(s.speed);
    if (dust.current && horse.current && sp > 5) {
      for (const c of horse.current.contacts) {
        const n = sp > 12 ? 3 : 1;
        for (let i = 0; i < n; i++) {
          dust.current.emit(
            c.x + (Math.random() - 0.5) * 0.3,
            heightAt(c.x, c.z) + 0.15,
            c.z + (Math.random() - 0.5) * 0.3,
            -fx * sp * 0.12 + (Math.random() - 0.5) * 1.2,
            0.6 + Math.random() * 0.8,
            -fz * sp * 0.12 + (Math.random() - 0.5) * 1.2,
          );
        }
      }
    }
    if (blob.current) {
      blob.current.position.set(s.pos.x, s.pos.y + 0.04, s.pos.z);
      blob.current.rotation.set(-Math.PI / 2, 0, -s.yaw);
    }

    riderPose.x = s.pos.x;
    riderPose.y = s.pos.y;
    riderPose.z = s.pos.z;
    riderPose.yaw = s.yaw;
    riderPose.speed = s.speed;

    // Chase camera: its heading trails the horse's (so turns show the horse's flank), position on
    // a critically damped spring (slight lag, no overshoot), FOV opens at the gallop, a little of
    // the horse's bob comes through unless the visitor prefers reduced motion. Never under terrain.
    const portrait = size.width / size.height < 1;
    let dy = s.yaw - s.camYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    s.camYaw += dy * damp(2.6, dt);
    const cfx = -Math.sin(s.camYaw);
    const cfz = -Math.cos(s.camYaw);
    const fwd = Math.max(0, s.speed);
    const dist = (portrait ? 9 : 6.0) + fwd * 0.06;
    const height = (portrait ? 4.2 : 2.6) + fwd * 0.015;
    s.bob += ((reduceMotion ? 0 : (horse.current?.bob ?? 0)) - s.bob) * damp(10, dt);
    want.set(s.pos.x - cfx * dist, s.pos.y + height + s.bob * 0.35, s.pos.z - cfz * dist);
    for (const f of [0.5, 0.8, 1]) {
      const x = s.pos.x - cfx * dist * f;
      const z = s.pos.z - cfz * dist * f;
      want.y = Math.max(want.y, heightAt(x, z) + 1.3 + (1 - f) * 0.6);
    }
    lookWant.set(s.pos.x + fx * (4 + fwd * 0.2), s.pos.y + 1.8 + s.bob * 0.2, s.pos.z + fz * (4 + fwd * 0.2));
    const fovWant = (portrait ? 62 : 54) + Math.max(0, s.speed - TROT) * 0.55;
    if (s.snap) {
      camera.position.copy(want);
      s.look.copy(lookWant);
      s.fov = fovWant;
      s.camVel.set(0, 0, 0);
      s.snap = false;
    } else if (!paused && dt > 0) {
      // smoothDamp-style spring, ~0.28 s to settle
      const omega = 2 / 0.28;
      const x = omega * dt;
      const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
      const change = camPos.subVectors(camera.position, want);
      const temp = camTmp.copy(s.camVel).addScaledVector(change, omega).multiplyScalar(dt);
      s.camVel.addScaledVector(temp, -omega).multiplyScalar(e);
      camera.position.copy(want).add(change.add(temp).multiplyScalar(e));
      // Keep the lens out of gers and other solids: slide it around their rims.
      for (const c of COLLIDERS) {
        const dx = camera.position.x - c.x;
        const dz = camera.position.z - c.z;
        const d = Math.hypot(dx, dz);
        const min = c.radius + 0.6;
        if (d < min && d > 1e-4) {
          camera.position.x = c.x + (dx / d) * min;
          camera.position.z = c.z + (dz / d) * min;
        }
      }
      camera.position.y = Math.max(camera.position.y, heightAt(camera.position.x, camera.position.z) + 1.0);
      s.look.lerp(lookWant, damp(7, dt));
      s.fov += (fovWant - s.fov) * damp(1.8, dt);
    }
    // While paused (screenshots) leave the camera alone after the initial snap, so QA can frame shots.
    if (!paused || s.t === 0) {
      if (Math.abs(camera.fov - s.fov) > 0.01) {
        camera.fov = s.fov;
        camera.updateProjectionMatrix();
      }
      camera.lookAt(s.look);
    }

    // Shadow-casting sun follows the horse with a small frustum (sharp near-field shadows)
    if (sun.current) {
      // Placed along SUN.dir so the sky disc, cloud shadows and real shadows always agree.
      sun.current.position.copy(s.pos).addScaledVector(SUN.dir, 60);
      sun.current.target.position.copy(s.pos);
      sun.current.target.updateMatrixWorld();
    }

    let near: (typeof GER_SITES)[number]["id"] | null = null;
    let best = Infinity;
    for (const g of GER_SITES) {
      const d = Math.hypot(s.pos.x - g.x, s.pos.z - g.z) - g.radius;
      if (d < ENTER_RANGE && d < best) {
        best = d;
        near = g.id;
      }
    }
    useStore.getState().setNearGer(near);
  }, -1);

  return (
    <>
      <directionalLight
        ref={sun}
        intensity={3.0}
        color="#ffd9aa"
        castShadow={shadows}
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-30}
        shadow-camera-right={30}
        shadow-camera-top={30}
        shadow-camera-bottom={-30}
        shadow-camera-near={1}
        shadow-camera-far={140}
        shadow-bias={-0.0004}
        shadow-normalBias={0.04}
      />
      <group ref={group}>
        <group ref={pitchGroup}>
          <Horse ref={horse} />
        </group>
      </group>
      <mesh ref={blob} renderOrder={1}>
        <planeGeometry args={[2.0, 3.6]} />
        <meshBasicMaterial map={contactTexture()} transparent depthWrite={false} />
      </mesh>
      <Particles ref={dust} max={160} color="#cdb68c" life={1.3} size0={0.5} size1={2.4} alpha={0.55} drag={1.8} rise={0.25} />
    </>
  );
}
