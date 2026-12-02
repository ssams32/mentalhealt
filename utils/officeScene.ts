import { FURNITURE_KINDS, FurnitureKind, Level, Shape } from './officeCatalog';

export { FURNITURE_KINDS };
export type { FurnitureKind, Level };

export interface LayoutObject {
    id: string;
    furnitureId?: string | null;
    kind: string;
    label: string;
    x: number;
    y: number;
    width: number;
    depth: number;
    rotation: number;
    level?: Level;
    userId?: string | null;
}

const KIND_BY_ID = new Map(FURNITURE_KINDS.map(kind => [kind.kind, kind]));
const FALLBACK_KIND = KIND_BY_ID.get('box') as FurnitureKind;

export function furnitureKind(kind: string): FurnitureKind {
    return KIND_BY_ID.get(kind) || FALLBACK_KIND;
}

type Footprint = Pick<LayoutObject, 'width' | 'depth' | 'rotation'>;
type Placed = Pick<LayoutObject, 'id' | 'x' | 'y' | 'width' | 'depth' | 'rotation'> & { level?: Level };

export const levelOf = (object: { level?: Level }): Level => object.level || 'floor';

export function footprintOf(object: Footprint): { width: number; depth: number } {
    const turned = object.rotation === 90 || object.rotation === 270;
    return { width: turned ? object.depth : object.width, depth: turned ? object.width : object.depth };
}

const overlaps = (a: Placed, b: Placed) => {
    const fa = footprintOf(a);
    const fb = footprintOf(b);
    return a.x < b.x + fb.width && a.x + fa.width > b.x && a.y < b.y + fb.depth && a.y + fa.depth > b.y;
};

/** A piece fits when it is inside the room and no other piece on the same level (floor, on top, underneath) is in its way. */
export function canPlace(object: Placed, others: Placed[], gridWidth: number, gridDepth: number): boolean {
    const { width, depth } = footprintOf(object);
    if (object.x < 0 || object.y < 0 || object.x + width > gridWidth || object.y + depth > gridDepth) return false;
    return others.every(other => other.id === object.id || levelOf(other) !== levelOf(object) || !overlaps(object, other));
}

export function firstFreeCell(piece: { width: number; depth: number; level?: Level }, objects: Placed[], gridWidth: number, gridDepth: number): { x: number; y: number } | null {
    for (let y = 0; y < gridDepth; y += 1) {
        for (let x = 0; x < gridWidth; x += 1) {
            if (canPlace({ id: '', x, y, width: piece.width, depth: piece.depth, rotation: 0, level: piece.level }, objects, gridWidth, gridDepth)) return { x, y };
        }
    }
    return null;
}

/** Height a piece rests at: the floor, or for a piece put on top, the surface of the tallest floor piece beneath it. */
export function elevationOf(object: LayoutObject, objects: LayoutObject[]): number {
    if (levelOf(object) !== 'top') return 0;
    const supports = objects.filter(other => other.id !== object.id && levelOf(other) === 'floor' && overlaps(object, other));
    return Math.max(0, ...supports.map(support => { const kind = furnitureKind(support.kind); return kind.surface ?? kind.height; }));
}

function backToFront<T>(items: T[], behind: (a: T, b: T) => boolean, nearness: (item: T) => number): T[] {
    const waiting = [...items].sort((a, b) => nearness(a) - nearness(b));
    const ordered: T[] = [];
    while (waiting.length) {
        const next = waiting.findIndex(candidate => waiting.every(other => other === candidate || !(behind(other, candidate) && !behind(candidate, other))));
        ordered.push(...waiting.splice(next === -1 ? 0 : next, 1));
    }
    return ordered;
}

/** Back-to-front painting order: a piece wholly behind another along either floor axis is drawn first. */
export function drawOrder<T extends Placed>(objects: T[]): T[] {
    const behind = (a: T, b: T) => {
        const fa = footprintOf(a);
        return a.x + fa.width <= b.x || a.y + fa.depth <= b.y;
    };
    return backToFront(objects, behind, (o) => { const f = footprintOf(o); return o.x + o.y + (f.width + f.depth) / 2; });
}

export interface ScenePart {
    type: 'box' | 'cyl';
    x0: number; y0: number; x1: number; y1: number; z0: number; z1: number;
    color: string;
    top?: string;
    front?: string;
    frontFace?: 'x' | 'y';
}

const EDGE = 1e-9;
const FRONT_FACE_BY_QUARTER: Array<'x' | 'y' | undefined> = ['y', undefined, undefined, 'x'];
const partBehind = (a: ScenePart, b: ScenePart) => a.x1 <= b.x0 + EDGE || a.y1 <= b.y0 + EDGE || a.z1 <= b.z0 + EDGE;
const partNearness = (part: ScenePart) => part.x0 + part.x1 + part.y0 + part.y1 + (part.z0 + part.z1) / 100;

function placedParts(object: LayoutObject, elevation: number): ScenePart[] {
    const kind = furnitureKind(object.kind);
    const quarter = (((object.rotation / 90) % 4) + 4) % 4;
    const [scaleX, scaleY] = [object.width / kind.width, object.depth / kind.depth];
    const turn = (u: number, v: number): [number, number] => {
        const [a, b] = [u * scaleX, v * scaleY];
        return [[a, b], [object.depth - b, a], [object.width - a, object.depth - b], [b, object.width - a]][quarter] as [number, number];
    };
    return kind.shapes.map((shape: Shape) => {
        const [ua, va, ub, vb] = shape.type === 'box' ? [shape.x0, shape.y0, shape.x1, shape.y1] : [shape.cx - shape.r, shape.cy - shape.r, shape.cx + shape.r, shape.cy + shape.r];
        const [[xa, ya], [xb, yb]] = [turn(ua, va), turn(ub, vb)];
        const frontFace = shape.type === 'box' && shape.front ? FRONT_FACE_BY_QUARTER[quarter] : undefined;
        return {
            type: shape.type,
            x0: object.x + Math.min(xa, xb), y0: object.y + Math.min(ya, yb), x1: object.x + Math.max(xa, xb), y1: object.y + Math.max(ya, yb),
            z0: elevation + shape.z0, z1: elevation + shape.z1,
            color: shape.color,
            ...(shape.top ? { top: shape.top } : {}),
            ...(frontFace && shape.type === 'box' ? { front: shape.front, frontFace } : {}),
        };
    });
}

/** The boxes and cylinders a piece is drawn from, in room cells and pixel heights, turned with the piece and listed back to front. */
export function partsOf(object: LayoutObject, elevation: number = 0): ScenePart[] {
    return backToFront(placedParts(object, elevation), partBehind, partNearness);
}

/**
 * Everything to paint for a room, back to front. Pieces that share floor space (one under or on top of
 * another) are sorted together part by part, so a drawer under a desk shows between the desk's legs and top.
 */
export function sceneParts(objects: LayoutObject[]): Array<{ objectId: string; part: ScenePart }> {
    const group = objects.map((_, index) => index);
    const find = (index: number): number => (group[index] === index ? index : (group[index] = find(group[index])));
    objects.forEach((a, i) => objects.forEach((b, j) => { if (j > i && overlaps(a, b)) group[find(i)] = find(j); }));
    const stacks = new Map<number, LayoutObject[]>();
    objects.forEach((object, index) => stacks.set(find(index), [...(stacks.get(find(index)) || []), object]));
    const bounds = [...stacks.values()].map((stack, index) => {
        const x0 = Math.min(...stack.map(o => o.x));
        const y0 = Math.min(...stack.map(o => o.y));
        return {
            id: String(index), stack, x: x0, y: y0, rotation: 0,
            width: Math.max(...stack.map(o => o.x + footprintOf(o).width)) - x0,
            depth: Math.max(...stack.map(o => o.y + footprintOf(o).depth)) - y0,
        };
    });
    return drawOrder(bounds).flatMap(({ stack }) => {
        const tagged = stack.flatMap(object => placedParts(object, elevationOf(object, objects)).map(part => ({ objectId: object.id, part })));
        return backToFront(tagged, (a, b) => partBehind(a.part, b.part), item => partNearness(item.part));
    });
}

const HALF_TILE_WIDTH = 32;
const HALF_TILE_HEIGHT = 16;
const MARGIN = 28;
export const WALL_HEIGHT = 84;

type Project = (x: number, y: number, z?: number) => { sx: number; sy: number };

/** Isometric drawing frame of a room of `gridWidth` × `gridDepth` cells: size, projection and its inverse on the floor. */
export function sceneOf(gridWidth: number, gridDepth: number) {
    const originX = gridDepth * HALF_TILE_WIDTH + MARGIN;
    const originY = WALL_HEIGHT + MARGIN;
    const pointAt = (sx: number, sy: number) => {
        const across = (sx - originX) / HALF_TILE_WIDTH;
        const down = (sy - originY) / HALF_TILE_HEIGHT;
        return { x: (across + down) / 2, y: (down - across) / 2 };
    };
    const project: Project = (x, y, z = 0) => ({
        sx: originX + (x - y) * HALF_TILE_WIDTH,
        sy: originY + (x + y) * HALF_TILE_HEIGHT - z,
    });
    return {
        width: (gridWidth + gridDepth) * HALF_TILE_WIDTH + MARGIN * 2,
        height: (gridWidth + gridDepth) * HALF_TILE_HEIGHT + WALL_HEIGHT + MARGIN * 2,
        project,
        pointAt,
        cellAt: (sx: number, sy: number) => {
            const point = pointAt(sx, sy);
            return { x: Math.floor(point.x), y: Math.floor(point.y) };
        },
    };
}

export function shade(hex: string, factor: number): string {
    const channel = (start: number) => Math.min(255, Math.round(parseInt(hex.slice(start, start + 2), 16) * factor)).toString(16).padStart(2, '0');
    return `#${channel(1)}${channel(3)}${channel(5)}`;
}

const ROUND_STEPS = 14;
const pointsText = (corners: Array<{ sx: number; sy: number }>) => corners.map(corner => `${Math.round(corner.sx * 10) / 10},${Math.round(corner.sy * 10) / 10}`).join(' ');

function hullOf(points: Array<{ sx: number; sy: number }>) {
    const sorted = [...points].sort((a, b) => a.sx - b.sx || a.sy - b.sy);
    const cross = (o: typeof sorted[0], a: typeof sorted[0], b: typeof sorted[0]) => (a.sx - o.sx) * (b.sy - o.sy) - (a.sy - o.sy) * (b.sx - o.sx);
    const half = (list: typeof sorted) => list.reduce<typeof sorted>((chain, point) => {
        while (chain.length >= 2 && cross(chain[chain.length - 2], chain[chain.length - 1], point) <= 0) chain.pop();
        return [...chain, point];
    }, []);
    const lower = half(sorted);
    const upper = half([...sorted].reverse());
    return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The visible faces of a part as SVG polygons, with the lighting applied: side faces darker, a lit front (a screen) kept bright. */
export function facesOf(part: ScenePart, project: Project): Array<{ points: string; fill: string }> {
    const { x0, y0, x1, y1, z0, z1, color } = part;
    if (part.type === 'cyl') {
        const [cx, cy, rx, ry] = [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2];
        const ring = (z: number) => Array.from({ length: ROUND_STEPS }, (_, i) => {
            const angle = (i / ROUND_STEPS) * Math.PI * 2;
            return project(cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry, z);
        });
        return [
            { points: pointsText(hullOf([...ring(z0), ...ring(z1)])), fill: shade(color, 0.78) },
            { points: pointsText(ring(z1)), fill: part.top || color },
        ];
    }
    return [
        { points: pointsText([project(x0, y1, z0), project(x1, y1, z0), project(x1, y1, z1), project(x0, y1, z1)]), fill: part.frontFace === 'y' && part.front ? part.front : shade(color, 0.86) },
        { points: pointsText([project(x1, y0, z0), project(x1, y1, z0), project(x1, y1, z1), project(x1, y0, z1)]), fill: part.frontFace === 'x' && part.front ? shade(part.front, 0.9) : shade(color, 0.7) },
        { points: pointsText([project(x0, y0, z1), project(x1, y0, z1), project(x1, y1, z1), project(x0, y1, z1)]), fill: part.top || color },
    ];
}

type Sample = [kind: string, x: number, y: number, rotation?: number, level?: Level, label?: string];
const SAMPLE_OFFICE: Sample[] = [
    ['plant', 0, 0],
    ['desk-dual', 1, 1, 0, 'floor', '1번 자리'], ['drawer-mobile', 2, 1, 0, 'under'], ['pc-tower', 1, 1, 0, 'under'], ['chair-office', 1, 2, 180],
    ['desk-dual-drawer', 4, 1, 0, 'floor', '2번 자리'], ['pc-tower', 4, 1, 0, 'under'], ['chair-mesh', 4, 2, 180],
    ['desk-empty', 7, 1, 0, 'floor', '3번 자리'], ['monitor-dual', 7, 1, 0, 'top'], ['drawer-mobile', 8, 1, 0, 'under'], ['chair-office', 7, 2, 180],
    ['cabinet', 10, 0], ['file-cabinet', 11, 0], ['trash', 3, 2],
    ['bookshelf', 0, 3, 270], ['cabinet-low', 0, 5, 270], ['printer', 0, 5, 270, 'top'], ['mfp', 0, 6, 270], ['water', 0, 7, 270], ['fridge-small', 0, 8, 270], ['microwave', 0, 8, 270, 'top'],
    ['table', 4, 6, 0, 'floor', '회의 테이블'], ['laptop', 5, 6, 0, 'top'], ['chair', 4, 5], ['chair', 5, 5], ['chair', 6, 5], ['chair', 4, 8, 180], ['chair', 5, 8, 180], ['chair', 6, 8, 180],
    ['whiteboard', 8, 4], ['rug', 9, 6, 0, 'under'], ['sofa', 9, 6, 270], ['table-tea', 10, 6, 90], ['plant-large', 11, 9], ['air-conditioner', 11, 2],
];

/** A furnished example office for an empty room; pieces that do not fit the room are left out. */
export function sampleLayout(gridWidth: number, gridDepth: number): LayoutObject[] {
    return SAMPLE_OFFICE.reduce<LayoutObject[]>((placed, [kindId, x, y, rotation = 0, level, label], index) => {
        const kind = furnitureKind(kindId);
        const piece: LayoutObject = { id: `sample-${index}`, kind: kind.kind, label: label || kind.name, x, y, width: kind.width, depth: kind.depth, rotation, level: level || kind.level };
        return canPlace(piece, placed, gridWidth, gridDepth) ? [...placed, piece] : placed;
    }, []);
}
