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
}

export interface FurnitureKind {
    kind: string;
    name: string;
    width: number;
    depth: number;
    height: number;
    color: string;
}

export const FURNITURE_KINDS: FurnitureKind[] = [
    { kind: 'desk', name: '책상', width: 2, depth: 1, height: 44, color: '#d9a566' },
    { kind: 'table', name: '회의 테이블', width: 3, depth: 2, height: 24, color: '#c98f55' },
    { kind: 'chair', name: '의자', width: 1, depth: 1, height: 30, color: '#5b8def' },
    { kind: 'sofa', name: '소파', width: 2, depth: 1, height: 24, color: '#9a86d1' },
    { kind: 'cabinet', name: '캐비닛', width: 1, depth: 1, height: 58, color: '#9aa5b1' },
    { kind: 'bookshelf', name: '책장', width: 2, depth: 1, height: 62, color: '#b07d4f' },
    { kind: 'drawer', name: '서랍장', width: 1, depth: 1, height: 28, color: '#c7a37c' },
    { kind: 'pc', name: '컴퓨터', width: 1, depth: 1, height: 40, color: '#4b5563' },
    { kind: 'printer', name: '프린터·복합기', width: 1, depth: 1, height: 30, color: '#7b8794' },
    { kind: 'fridge', name: '냉장고', width: 1, depth: 1, height: 64, color: '#cfd8e3' },
    { kind: 'box', name: '기타', width: 1, depth: 1, height: 24, color: '#f0a63a' },
];

type PartSpec = [x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, color: string];

const legs = (inset: number, size: number, height: number, color: string): PartSpec[] => [
    [inset, inset, inset + size, inset + size, 0, height, color],
    [1 - inset - size, inset, 1 - inset, inset + size, 0, height, color],
    [inset, 1 - inset - size, inset + size, 1 - inset, 0, height, color],
    [1 - inset - size, 1 - inset - size, 1 - inset, 1 - inset, 0, height, color],
];
const BOOK_COLORS = ['#e06c5a', '#4f8fd6', '#5fae6e', '#e2b04a', '#8e6fc9'];
const books = (shelfTop: number, offset: number): PartSpec[] => [0.09, 0.26, 0.43, 0.6, 0.77].map((x, i) => (
    [x, 0.3, x + 0.14, 0.82, shelfTop, shelfTop + 11 + ((i + offset) % 3), BOOK_COLORS[(i + offset) % BOOK_COLORS.length]] as PartSpec
));

/** Shape of each kind as boxes inside its unit floor square (x, y from 0 to 1; heights in pixels), facing the front-left. */
const PARTS: Record<string, PartSpec[]> = {
    desk: [
        ...legs(0.04, 0.07, 19, '#8b6a44'),
        [0, 0, 1, 1, 19, 23, '#d9a566'],
        [0.46, 0.2, 0.54, 0.32, 23, 27, '#475569'],
        [0.3, 0.22, 0.7, 0.3, 27, 44, '#334155'],
        [0.36, 0.56, 0.64, 0.76, 23, 24, '#e2e8f0'],
    ],
    table: [...legs(0.04, 0.06, 20, '#8b6a44'), [0, 0, 1, 1, 20, 24, '#c98f55']],
    chair: [
        ...legs(0.2, 0.09, 11, '#475569'),
        [0.16, 0.16, 0.84, 0.84, 11, 15, '#5b8def'],
        [0.16, 0.16, 0.84, 0.26, 15, 30, '#4a7be0'],
    ],
    sofa: [
        [0, 0, 1, 0.24, 0, 24, '#8a75c4'],
        [0, 0.24, 1, 1, 0, 10, '#9a86d1'],
        [0, 0.24, 0.1, 1, 10, 16, '#8a75c4'],
        [0.9, 0.24, 1, 1, 10, 16, '#8a75c4'],
        [0.12, 0.26, 0.49, 0.96, 10, 13, '#b7a7e6'],
        [0.51, 0.26, 0.88, 0.96, 10, 13, '#b7a7e6'],
    ],
    cabinet: [
        [0.06, 0.06, 0.94, 0.94, 0, 58, '#9aa5b1'],
        [0.4, 0.94, 0.46, 0.97, 24, 34, '#475569'],
        [0.54, 0.94, 0.6, 0.97, 24, 34, '#475569'],
    ],
    bookshelf: [
        [0, 0, 1, 0.14, 0, 62, '#9c6c40'],
        [0, 0.14, 0.05, 0.9, 0, 62, '#b07d4f'],
        [0.95, 0.14, 1, 0.9, 0, 62, '#b07d4f'],
        [0.05, 0.14, 0.95, 0.9, 0, 3, '#b07d4f'],
        ...books(3, 0),
        [0.05, 0.14, 0.95, 0.9, 20, 22, '#b07d4f'],
        ...books(22, 2),
        [0.05, 0.14, 0.95, 0.9, 40, 42, '#b07d4f'],
        ...books(42, 4),
        [0.05, 0.14, 0.95, 0.9, 59, 62, '#b07d4f'],
    ],
    drawer: [
        [0.08, 0.1, 0.92, 0.92, 0, 28, '#c7a37c'],
        [0.35, 0.92, 0.65, 0.95, 5, 7, '#6b4f2e'],
        [0.35, 0.92, 0.65, 0.95, 13, 15, '#6b4f2e'],
        [0.35, 0.92, 0.65, 0.95, 21, 23, '#6b4f2e'],
    ],
    pc: [
        ...legs(0.05, 0.08, 15, '#8b6a44'),
        [0.62, 0.3, 0.86, 0.8, 0, 14, '#374151'],
        [0.02, 0.06, 0.98, 0.94, 15, 18, '#d9a566'],
        [0.42, 0.26, 0.54, 0.4, 18, 22, '#475569'],
        [0.22, 0.3, 0.74, 0.37, 22, 40, '#334155'],
        [0.3, 0.6, 0.66, 0.8, 18, 19, '#e2e8f0'],
    ],
    printer: [
        [0.1, 0.12, 0.9, 0.88, 0, 18, '#7b8794'],
        [0.1, 0.12, 0.9, 0.7, 18, 24, '#9aa7b6'],
        [0.62, 0.72, 0.88, 0.86, 18, 20, '#334155'],
        [0.25, 0.88, 0.75, 0.98, 8, 10, '#f8fafc'],
        [0.3, 0.14, 0.7, 0.2, 24, 30, '#f8fafc'],
    ],
    fridge: [
        [0.08, 0.08, 0.92, 0.92, 0, 36, '#cfd8e3'],
        [0.08, 0.08, 0.92, 0.92, 37, 64, '#dbe3ec'],
        [0.78, 0.92, 0.83, 0.95, 14, 30, '#64748b'],
        [0.78, 0.92, 0.83, 0.95, 42, 58, '#64748b'],
    ],
    box: [[0.05, 0.05, 0.95, 0.95, 0, 24, '#f0a63a']],
};

const FALLBACK_KIND = FURNITURE_KINDS[FURNITURE_KINDS.length - 1];

export function furnitureKind(kind: string): FurnitureKind {
    return FURNITURE_KINDS.find(k => k.kind === kind) || FALLBACK_KIND;
}

type Footprint = Pick<LayoutObject, 'width' | 'depth' | 'rotation'>;
type Placed = Pick<LayoutObject, 'id' | 'x' | 'y' | 'width' | 'depth' | 'rotation'>;

export function footprintOf(object: Footprint): { width: number; depth: number } {
    const turned = object.rotation === 90 || object.rotation === 270;
    return { width: turned ? object.depth : object.width, depth: turned ? object.width : object.depth };
}

const overlaps = (a: Placed, b: Placed) => {
    const fa = footprintOf(a);
    const fb = footprintOf(b);
    return a.x < b.x + fb.width && a.x + fa.width > b.x && a.y < b.y + fb.depth && a.y + fa.depth > b.y;
};

export function canPlace(object: Placed, others: Placed[], gridWidth: number, gridDepth: number): boolean {
    const { width, depth } = footprintOf(object);
    if (object.x < 0 || object.y < 0 || object.x + width > gridWidth || object.y + depth > gridDepth) return false;
    return others.every(other => other.id === object.id || !overlaps(object, other));
}

export function firstFreeCell(size: { width: number; depth: number }, objects: Placed[], gridWidth: number, gridDepth: number): { x: number; y: number } | null {
    for (let y = 0; y < gridDepth; y += 1) {
        for (let x = 0; x < gridWidth; x += 1) {
            if (canPlace({ id: '', x, y, width: size.width, depth: size.depth, rotation: 0 }, objects, gridWidth, gridDepth)) return { x, y };
        }
    }
    return null;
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

export interface ScenePart { x0: number; y0: number; x1: number; y1: number; z0: number; z1: number; color: string; }

const EDGE = 1e-9;
const QUARTER_TURNS: Array<(u0: number, v0: number, u1: number, v1: number) => [number, number, number, number]> = [
    (u0, v0, u1, v1) => [u0, v0, u1, v1],
    (u0, v0, u1, v1) => [1 - v1, u0, 1 - v0, u1],
    (u0, v0, u1, v1) => [1 - u1, 1 - v1, 1 - u0, 1 - v0],
    (u0, v0, u1, v1) => [v0, 1 - u1, v1, 1 - u0],
];

/** The boxes a piece is drawn from, in room cells and pixel heights, turned with the piece and listed back to front. */
export function partsOf(object: LayoutObject): ScenePart[] {
    const { width, depth } = footprintOf(object);
    const turn = QUARTER_TURNS[(((object.rotation / 90) % 4) + 4) % 4];
    const parts = (PARTS[object.kind] || PARTS[FALLBACK_KIND.kind]).map(([u0, v0, u1, v1, z0, z1, color]) => {
        const [x0, y0, x1, y1] = turn(u0, v0, u1, v1);
        return { x0: object.x + x0 * width, y0: object.y + y0 * depth, x1: object.x + x1 * width, y1: object.y + y1 * depth, z0, z1, color };
    });
    const behind = (a: ScenePart, b: ScenePart) => a.x1 <= b.x0 + EDGE || a.y1 <= b.y0 + EDGE || a.z1 <= b.z0 + EDGE;
    return backToFront(parts, behind, part => part.x0 + part.x1 + part.y0 + part.y1 + (part.z0 + part.z1) / 100);
}

const HALF_TILE_WIDTH = 32;
const HALF_TILE_HEIGHT = 16;
const MARGIN = 28;
export const WALL_HEIGHT = 84;

/** Isometric drawing frame of a room of `gridWidth` × `gridDepth` cells: size, projection and its inverse on the floor. */
export function sceneOf(gridWidth: number, gridDepth: number) {
    const originX = gridDepth * HALF_TILE_WIDTH + MARGIN;
    const originY = WALL_HEIGHT + MARGIN;
    const pointAt = (sx: number, sy: number) => {
        const across = (sx - originX) / HALF_TILE_WIDTH;
        const down = (sy - originY) / HALF_TILE_HEIGHT;
        return { x: (across + down) / 2, y: (down - across) / 2 };
    };
    return {
        width: (gridWidth + gridDepth) * HALF_TILE_WIDTH + MARGIN * 2,
        height: (gridWidth + gridDepth) * HALF_TILE_HEIGHT + WALL_HEIGHT + MARGIN * 2,
        project: (x: number, y: number, z: number = 0) => ({
            sx: originX + (x - y) * HALF_TILE_WIDTH,
            sy: originY + (x + y) * HALF_TILE_HEIGHT - z,
        }),
        pointAt,
        cellAt: (sx: number, sy: number) => {
            const point = pointAt(sx, sy);
            return { x: Math.floor(point.x), y: Math.floor(point.y) };
        },
    };
}

export function shade(hex: string, factor: number): string {
    const channel = (start: number) => Math.round(parseInt(hex.slice(start, start + 2), 16) * factor).toString(16).padStart(2, '0');
    return `#${channel(1)}${channel(3)}${channel(5)}`;
}
