import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface Piece { geometry: THREE.BufferGeometry; color: string; matrix?: THREE.Matrix4 }

const ROUND_FROM = 0.1;
const MAX_ROUNDING = 0.05;

/** A box with softened edges when it is big enough to show them. Sizes are along X (width), Y (height) and Z (depth). */
export function softBox(width: number, height: number, depth: number): THREE.BufferGeometry {
    const smallest = Math.min(width, height, depth);
    return smallest >= ROUND_FROM
        ? new RoundedBoxGeometry(width, height, depth, 2, Math.min(MAX_ROUNDING, smallest / 3))
        : new THREE.BoxGeometry(width, height, depth);
}

export const at = (x: number, y: number, z: number, rotation?: THREE.Euler, scale?: THREE.Vector3) => (
    new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(rotation || new THREE.Euler()), scale || new THREE.Vector3(1, 1, 1))
);

/** One geometry out of many coloured pieces, so a whole piece of furniture or a character is drawn in a single call. */
export function mergePieces(pieces: Piece[]): THREE.BufferGeometry {
    const coloured = pieces.map(({ geometry, color, matrix }) => {
        const flat = geometry.index ? geometry.toNonIndexed() : geometry.clone();
        if (matrix) flat.applyMatrix4(matrix);
        const tint = new THREE.Color(color);
        const count = flat.getAttribute('position').count;
        const values = new Float32Array(count * 3);
        for (let i = 0; i < count; i += 1) values.set([tint.r, tint.g, tint.b], i * 3);
        flat.setAttribute('color', new THREE.BufferAttribute(values, 3));
        flat.deleteAttribute('uv');
        geometry.dispose();
        return flat;
    });
    const merged = mergeGeometries(coloured, false);
    coloured.forEach(geometry => geometry.dispose());
    return merged;
}

export const sharedMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.04, side: THREE.DoubleSide });
