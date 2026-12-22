import * as THREE from 'three';
import { FurnitureKind } from '../../../utils/officeScene';
import { HEIGHT_SCALE } from '../../../utils/office3d';
import { Piece, at, mergePieces, softBox } from './meshParts';

const FACE_THICKNESS = 0.012;
const ROUND_SEGMENTS = 20;
const geometries = new Map<string, THREE.BufferGeometry>();

/**
 * The 3D shape of a kind of furniture, centred on its floor space with the floor at height 0.
 * Catalogue x runs along X, catalogue y (depth, front at the largest y) along Z, heights along Y.
 */
export function kindGeometry(kind: FurnitureKind): THREE.BufferGeometry {
    const cached = geometries.get(kind.kind);
    if (cached) return cached;
    const pieces: Piece[] = kind.shapes.flatMap((shape): Piece[] => {
        const [bottom, top] = [shape.z0 * HEIGHT_SCALE, shape.z1 * HEIGHT_SCALE];
        const [height, middle] = [top - bottom, (top + bottom) / 2];
        if (shape.type === 'cyl') {
            const [x, z] = [shape.cx - kind.width / 2, shape.cy - kind.depth / 2];
            return [
                { geometry: new THREE.CylinderGeometry(shape.r, shape.r, height, ROUND_SEGMENTS), color: shape.color, matrix: at(x, middle, z) },
                ...(shape.top ? [{ geometry: new THREE.CylinderGeometry(shape.r * 0.92, shape.r * 0.92, FACE_THICKNESS, ROUND_SEGMENTS), color: shape.top, matrix: at(x, top, z) }] : []),
            ];
        }
        const [width, depth] = [shape.x1 - shape.x0, shape.y1 - shape.y0];
        const [x, z] = [(shape.x0 + shape.x1) / 2 - kind.width / 2, (shape.y0 + shape.y1) / 2 - kind.depth / 2];
        return [
            { geometry: softBox(width, height, depth), color: shape.color, matrix: at(x, middle, z) },
            ...(shape.front ? [{ geometry: new THREE.BoxGeometry(width * 0.9, height * 0.88, FACE_THICKNESS), color: shape.front, matrix: at(x, middle, z + depth / 2) }] : []),
            ...(shape.top ? [{ geometry: new THREE.BoxGeometry(width * 0.94, FACE_THICKNESS, depth * 0.94), color: shape.top, matrix: at(x, top, z) }] : []),
        ];
    });
    const geometry = mergePieces(pieces);
    geometries.set(kind.kind, geometry);
    return geometry;
}
