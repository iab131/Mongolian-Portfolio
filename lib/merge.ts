import * as THREE from "three";
import { mergeGeometries, mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";

// Static prop builder: add primitive parts with transforms, get one merged mesh per material.
// Keeps authored detail without paying a draw call per part.

export class PartBuilder {
  private parts = new Map<string, THREE.BufferGeometry[]>();
  private o = new THREE.Object3D();

  add(
    mat: string,
    geo: THREE.BufferGeometry,
    pos: [number, number, number] = [0, 0, 0],
    rot: [number, number, number] = [0, 0, 0],
    scale: [number, number, number] | number = 1,
  ) {
    this.o.position.set(...pos);
    this.o.rotation.set(...rot);
    if (typeof scale === "number") this.o.scale.setScalar(scale);
    else this.o.scale.set(...scale);
    this.o.updateMatrix();
    return this.addMatrix(mat, geo, this.o.matrix);
  }

  /** Add a part with an explicit transform matrix. */
  addMatrix(mat: string, geo: THREE.BufferGeometry, matrix: THREE.Matrix4) {
    // Non-indexed + only position/normal/uv/color so every primitive merges cleanly.
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    for (const name of Object.keys(g.attributes)) {
      if (!["position", "normal", "uv", "color"].includes(name)) g.deleteAttribute(name);
    }
    if (!g.attributes.uv) {
      g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    g.applyMatrix4(matrix);
    const list = this.parts.get(mat) ?? [];
    list.push(g);
    this.parts.set(mat, list);
    geo.dispose();
    return this;
  }

  /** One merged geometry per material key. */
  build(): Map<string, THREE.BufferGeometry> {
    const out = new Map<string, THREE.BufferGeometry>();
    for (const [mat, list] of this.parts) {
      // Parts without vertex colours get white when any part of the same material has them.
      if (list.some((g) => g.attributes.color) && list.some((g) => !g.attributes.color)) {
        for (const g of list) {
          if (!g.attributes.color) g.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3).fill(1), 3));
        }
      }
      const merged = mergeGeometries(list, false);
      if (merged) {
        merged.computeBoundingSphere();
        out.set(mat, merged);
      }
      list.forEach((g) => g.dispose());
    }
    return out;
  }
}

const UP = new THREE.Vector3(0, 1, 0);

/** Matrix that places a Y-aligned, origin-centred part so it spans from a to b. */
export function spanMatrix(a: [number, number, number], b: [number, number, number]) {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const dir = vb.clone().sub(va);
  const len = dir.length();
  const q = new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize());
  return { matrix: new THREE.Matrix4().compose(va.add(vb).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)), len };
}

/**
 * A smooth weathered fieldstone of radius ~1: subdivided icosahedron pushed out by sine noise,
 * welded so normals come out smooth. `seed` varies the shape; `tint` adds a vertex colour.
 */
export function fieldStone(seed: number, detail = 2, tint?: THREE.Color) {
  const ico = new THREE.IcosahedronGeometry(1, detail);
  ico.deleteAttribute("normal");
  ico.deleteAttribute("uv");
  const g = mergeVertices(ico);
  const p = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const a = seed * 1.37;
  const b = seed * 2.71;
  const cuts = [0, 1, 2, 3].map((k) => {
    const t = a * 3.1 + k * 2.4;
    const ph = Math.sin(b + k * 1.9) * 0.9;
    return [Math.cos(t) * Math.cos(ph), Math.sin(ph), Math.sin(t) * Math.cos(ph), 0.7 + 0.15 * Math.sin(seed + k * 4.1)];
  });
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const n =
      0.17 * Math.sin(v.x * 2.1 + a) * Math.sin(v.y * 1.7 + b) * Math.sin(v.z * 2.3 + a * 0.5) +
      0.07 * Math.sin(v.x * 5.3 + v.z * 3.1 + b) * Math.sin(v.y * 4.7 + a) +
      0.025 * Math.sin(v.x * 11.0 + v.y * 9.0 - v.z * 7.0 + a);
    v.multiplyScalar(1 + n);
    v.y = Math.sign(v.y) * Math.min(Math.abs(v.y), 0.62 + 0.1 * Math.sin(v.x * 3.0 + b)); // worn flat faces, like a slab
    // Granite splits along joints: a few seeded planes shave flat fracture faces off the round.
    for (const [nx, ny, nz, c] of cuts) {
      const d = v.x * nx + v.y * ny + v.z * nz - c;
      if (d > 0) v.set(v.x - nx * d, v.y - ny * d, v.z - nz * d);
    }
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  if (tint) {
    const c = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      // a little darker underneath, where the stone rests on its neighbours
      const k = 0.78 + 0.22 * Math.min(1, Math.max(0, p.getY(i) * 0.6 + 0.6));
      c.set([tint.r * k, tint.g * k, tint.b * k], i * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(c, 3));
  }
  return g;
}
