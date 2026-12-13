import * as THREE from "three";

// World-anchored labels rendered as ordinary DOM in the main React tree.
// 3D side registers an anchor; DOM side registers an element; the projector
// moves the element to the anchor's screen position every frame.

type Entry = {
  pos: THREE.Vector3;
  active: boolean;
  /** Distance at which the label is drawn at scale 1. */
  size: number;
  maxDist: number;
  minScale: number;
  el: HTMLElement | null;
};

const entries = new Map<string, Entry>();

function entry(id: string): Entry {
  let e = entries.get(id);
  if (!e) {
    e = { pos: new THREE.Vector3(), active: false, size: 10, maxDist: Infinity, minScale: 0.55, el: null };
    entries.set(id, e);
  }
  return e;
}

export function setAnchor(id: string, opts: { size: number; maxDist?: number; minScale?: number }) {
  const e = entry(id);
  e.active = true;
  e.size = opts.size;
  e.maxDist = opts.maxDist ?? Infinity;
  e.minScale = opts.minScale ?? (id.startsWith("hang-") ? 0.75 : 0.8);
  return e.pos;
}

export function clearAnchor(id: string) {
  const e = entry(id);
  e.active = false;
  if (e.el) e.el.style.visibility = "hidden";
}

export function setLabelEl(id: string, el: HTMLElement | null) {
  const e = entry(id);
  e.el = el;
  if (el) el.style.visibility = "hidden";
}

// A panel (the interior side panel) that labels must not slide under. Layout box, read on resize only.
let occluder: { l: number; t: number; r: number; b: number } | null = null;
let occluderObs: ResizeObserver | null = null;

export function setLabelOccluder(el: HTMLElement | null) {
  occluderObs?.disconnect();
  occluderObs = null;
  occluder = null;
  if (!el) return;
  // offset* ignores the panel's entry transform, so the box is where the panel settles.
  const read = () => {
    occluder = { l: el.offsetLeft, t: el.offsetTop, r: el.offsetLeft + el.offsetWidth, b: el.offsetTop + el.offsetHeight };
  };
  read();
  occluderObs = new ResizeObserver(read);
  occluderObs.observe(el);
  occluderObs.observe(document.documentElement);
}

const v = new THREE.Vector3();
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function projectLabels(camera: THREE.Camera, width: number, height: number) {
  for (const e of entries.values()) {
    if (!e.el) continue;
    if (!e.active) {
      e.el.style.visibility = "hidden";
      continue;
    }
    const dist = camera.position.distanceTo(e.pos);
    v.copy(e.pos).project(camera);
    if (v.z > 1 || dist > e.maxDist) {
      e.el.style.visibility = "hidden";
      continue;
    }
    const x = ((v.x + 1) / 2) * width;
    const y = ((1 - v.y) / 2) * height;
    // Phones get smaller tags so they don't crowd the HUD.
    const scale = Math.min(1.1, Math.max(e.minScale, e.size / dist)) * (width < 640 ? 0.82 : 1);
    // Far labels fade out before they pop off at maxDist, so the horizon stays quiet.
    let fade = Number.isFinite(e.maxDist) ? 1 - smooth(e.maxDist * 0.28, e.maxDist * 0.6, dist) : 1;
    if (occluder) {
      const hw = (e.el.offsetWidth * scale) / 2;
      const h = e.el.offsetHeight * scale;
      const top = e.el.dataset.anchor === "bottom" ? y - h : y - h / 2;
      const ox = Math.min(x + hw, occluder.r) - Math.max(x - hw, occluder.l);
      const oy = Math.min(top + h, occluder.b) - Math.max(top, occluder.t);
      // Fade over the first 24px of overlap, so a label never reads half-cut by the panel edge.
      if (ox > -8 && oy > 0) fade *= 1 - smooth(-8, 16, Math.min(ox, oy));
    }
    if (fade < 0.02) {
      e.el.style.visibility = "hidden";
      continue;
    }
    e.el.style.opacity = fade.toFixed(3);
    // World tags hang from their anchor (stem tip on the point); wall labels centre on it.
    const ty = e.el.dataset.anchor === "bottom" ? "-100%" : "-50%";
    e.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, ${ty}) scale(${scale.toFixed(3)})`;
    e.el.style.zIndex = String(Math.round(1000 - dist));
    e.el.style.visibility = "visible";
  }
}
