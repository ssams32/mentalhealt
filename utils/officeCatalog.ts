export type Level = 'floor' | 'top' | 'under';

export type Shape =
    | { type: 'box'; x0: number; y0: number; x1: number; y1: number; z0: number; z1: number; color: string; front?: string; top?: string }
    | { type: 'cyl'; cx: number; cy: number; r: number; z0: number; z1: number; color: string; top?: string };

/**
 * One kind of furniture or equipment. `shapes` are boxes and cylinders inside its floor space, in cells
 * (x across `width`, y across `depth`) and pixel heights; the piece faces the side where y is largest.
 * `surface` is the height things placed on top of it rest at; `level` is where a new piece goes first.
 */
export interface FurnitureKind {
    kind: string;
    name: string;
    group: string;
    width: number;
    depth: number;
    height: number;
    color: string;
    shapes: Shape[];
    surface?: number;
    level: Level;
}

const WOOD = '#d9a566';
const WOOD_DARK = '#8b6a44';
const WOOD_LIGHT = '#e8c690';
const WALNUT = '#9c6c40';
const WHITE = '#f1f5f9';
const IVORY = '#ede6d6';
const STEEL = '#cbd5e1';
const METAL = '#9aa5b1';
const METAL_DARK = '#64748b';
const DARK = '#374151';
const BLACK = '#1f2937';
const SCREEN = '#7dd3fc';
const GLASS = '#bfe3fb';
const KEY = '#e2e8f0';
const BLUE = '#5b8def';
const NAVY = '#3b5fb8';
const PURPLE = '#9a86d1';
const PURPLE_DARK = '#8a75c4';
const GREEN = '#5fae6e';
const GREEN_DARK = '#3f8f56';
const RED = '#e06c5a';
const YELLOW = '#f0c04a';
const ORANGE = '#f0a63a';
const BEIGE = '#e9dcc3';
const PINK = '#f3a6b8';
const TEAL = '#4fb3a5';
const POT = '#b9774f';
const FABRIC = '#8b95a5';
const SAND = '#ecd9a0';

const DESK_HEIGHT = 19;
const DESK_TOP = DESK_HEIGHT + 4;

type Face = { front?: string; top?: string };
const box = (x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, color: string, face: Face = {}): Shape => ({ type: 'box', x0, y0, x1, y1, z0, z1, color, ...face });
const cyl = (cx: number, cy: number, r: number, z0: number, z1: number, color: string, top?: string): Shape => ({ type: 'cyl', cx, cy, r, z0, z1, color, ...(top ? { top } : {}) });

const legs = (w: number, d: number, h: number, color: string = WOOD_DARK, inset: number = 0.05, size: number = 0.08): Shape[] => (
    [[inset, inset], [w - inset - size, inset], [inset, d - inset - size], [w - inset - size, d - inset - size]].map(([x, y]) => box(x, y, x + size, y + size, 0, h, color))
);
const tabletop = (w: number, d: number, color: string = WOOD, h: number = DESK_HEIGHT, legColor: string = WOOD_DARK): Shape[] => [...legs(w, d, h, legColor), box(0, 0, w, d, h, h + 4, color)];
const monitor = (cx: number, cy: number, z: number, width: number = 0.56, height: number = 16): Shape[] => [
    box(cx - 0.13, cy - 0.07, cx + 0.13, cy + 0.07, z, z + 1, BLACK),
    box(cx - 0.025, cy - 0.025, cx + 0.025, cy + 0.025, z + 1, z + 5, BLACK),
    box(cx - width / 2, cy - 0.02, cx + width / 2, cy + 0.025, z + 4, z + 4 + height, BLACK, { front: SCREEN }),
];
const keyboard = (cx: number, cy: number, z: number): Shape[] => [
    box(cx - 0.24, cy - 0.07, cx + 0.2, cy + 0.07, z, z + 1, KEY),
    box(cx + 0.27, cy - 0.04, cx + 0.33, cy + 0.05, z, z + 1.3, BLACK),
];
const laptop = (cx: number, cy: number, z: number): Shape[] => [
    box(cx - 0.2, cy - 0.02, cx + 0.2, cy + 0.22, z, z + 1, STEEL, { top: KEY }),
    box(cx - 0.2, cy - 0.06, cx + 0.2, cy - 0.02, z + 1, z + 13, STEEL, { front: SCREEN }),
];
const drawers = (x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, color: string, rows: number, line: string = WOOD_DARK): Shape[] => {
    const face = y1 - 0.03;
    const step = (z1 - z0) / rows;
    const middle = (x0 + x1) / 2;
    const grip = Math.min(0.14, (x1 - x0) / 4);
    return [
        box(x0, y0, x1, face, z0, z1, color),
        ...Array.from({ length: rows }, (_, i) => box(middle - grip, face, middle + grip, y1, z0 + step * (i + 0.5) - 1, z0 + step * (i + 0.5) + 1, line)),
        ...Array.from({ length: rows - 1 }, (_, i) => box(x0 + 0.02, face, x1 - 0.02, face + 0.008, z0 + step * (i + 1) - 0.4, z0 + step * (i + 1) + 0.4, line)),
    ];
};
const doors = (x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, color: string, count: number, line: string = METAL_DARK, front?: string): Shape[] => {
    const face = y1 - 0.03;
    const step = (x1 - x0) / count;
    const middle = (z0 + z1) / 2;
    return [
        box(x0, y0, x1, face, z0, z1, color, front ? { front } : {}),
        ...Array.from({ length: count - 1 }, (_, i) => box(x0 + step * (i + 1) - 0.006, face, x0 + step * (i + 1) + 0.006, face + 0.008, z0 + 1, z1 - 1, line)),
        ...Array.from({ length: count }, (_, i) => {
            const x = x0 + step * i + (i % 2 === 0 ? step - 0.1 : 0.06);
            return box(x, face, x + 0.04, y1, middle - 4, middle + 4, line);
        }),
    ];
};
const officeChair = (seat: string, backTop: number = 32, headrest: boolean = false): Shape[] => [
    cyl(0.5, 0.5, 0.3, 0, 1.5, BLACK),
    cyl(0.5, 0.5, 0.05, 1.5, 10, METAL),
    box(0.2, 0.24, 0.8, 0.84, 10, 14, seat),
    box(0.14, 0.34, 0.2, 0.76, 14, 19, BLACK),
    box(0.8, 0.34, 0.86, 0.76, 14, 19, BLACK),
    box(0.22, 0.16, 0.78, 0.25, 14, backTop, seat),
    ...(headrest ? [box(0.32, 0.17, 0.68, 0.24, backTop + 1, backTop + 7, seat)] : []),
];
const simpleChair = (seat: string, leg: string, backTop: number = 30, seatHeight: number = 11): Shape[] => [
    ...legs(1, 1, seatHeight, leg, 0.2, 0.08),
    box(0.16, 0.16, 0.84, 0.84, seatHeight, seatHeight + 4, seat),
    box(0.16, 0.16, 0.84, 0.25, seatHeight + 4, backTop, seat),
];
const sofa = (w: number, base: string, back: string, cushion: string): Shape[] => {
    const seats = Math.max(1, Math.round(w));
    const inner = (w - 0.24) / seats;
    return [
        box(0, 0, w, 0.24, 0, 24, back),
        box(0, 0.24, w, 1, 0, 10, base),
        box(0, 0.24, 0.1, 1, 10, 16, back),
        box(w - 0.1, 0.24, w, 1, 10, 16, back),
        ...Array.from({ length: seats }, (_, i) => box(0.12 + inner * i + 0.01, 0.26, 0.12 + inner * (i + 1) - 0.01, 0.96, 10, 13, cushion)),
    ];
};
const BOOKS = [RED, BLUE, GREEN, YELLOW, PURPLE];
const books = (x0: number, x1: number, y0: number, y1: number, z: number, offset: number): Shape[] => {
    const count = Math.max(2, Math.round((x1 - x0) / 0.17));
    const step = (x1 - x0) / count;
    return Array.from({ length: count }, (_, i) => box(x0 + step * i + 0.01, y0, x0 + step * (i + 1) - 0.01, y1, z, z + 10 + ((i + offset) % 3) * 1.5, BOOKS[(i + offset) % BOOKS.length]));
};
const bookshelf = (w: number, levels: number, color: string = WALNUT, back: string = '#8a5d36'): Shape[] => {
    const top = levels * 20 + 2;
    return [
        box(0, 0, w, 0.14, 0, top, back),
        box(0, 0.14, 0.05, 0.9, 0, top, color),
        box(w - 0.05, 0.14, w, 0.9, 0, top, color),
        ...Array.from({ length: levels }, (_, i) => [box(0.05, 0.14, w - 0.05, 0.9, i * 20, i * 20 + 2.5, color), ...books(0.09, w - 0.09, 0.3, 0.82, i * 20 + 2.5, i * 2)]).flat(),
        box(0.05, 0.14, w - 0.05, 0.9, top - 2.5, top, color),
    ];
};
const plant = (cx: number, cy: number, pot: number, potHeight: number, leaf: number, leafHeight: number, z: number = 0): Shape[] => [
    cyl(cx, cy, pot, z, z + potHeight, POT, '#6b4f2e'),
    cyl(cx, cy, leaf, z + potHeight, z + potHeight + leafHeight * 0.6, GREEN),
    cyl(cx, cy, leaf * 0.65, z + potHeight + leafHeight * 0.6, z + potHeight + leafHeight, GREEN_DARK),
];
const standBoard = (w: number, board: string, front: string, bottom: number = 22, top: number = 62): Shape[] => [
    box(0.1, 0.3, 0.16, 0.7, 0, 2, METAL_DARK),
    box(w - 0.16, 0.3, w - 0.1, 0.7, 0, 2, METAL_DARK),
    box(0.11, 0.47, 0.15, 0.53, 2, top, METAL),
    box(w - 0.15, 0.47, w - 0.11, 0.53, 2, top, METAL),
    box(0.15, 0.47, w - 0.15, 0.53, bottom, top, board, { front }),
];

type Options = { surface?: number; level?: Level };
const kind = (id: string, name: string, group: string, width: number, depth: number, shapes: Shape[], options: Options = {}): FurnitureKind => ({
    kind: id, name, group, width, depth, shapes,
    height: Math.max(...shapes.map(shape => shape.z1)),
    color: shapes.reduce((largest, shape) => (shape.z1 - shape.z0 > largest.z1 - largest.z0 ? shape : largest)).color,
    level: options.level || 'floor',
    ...(options.surface === undefined ? {} : { surface: options.surface }),
});

const DESKS = '책상·테이블';
const SEATS = '의자·소파';
const STORAGE = '수납';
const COMPUTERS = '컴퓨터·모니터';
const MACHINES = '사무기기';
const APPLIANCES = '가전·탕비';
const MEETING = '회의·교육';
const PROGRAM = '상담·프로그램';
const FACILITY = '시설·기타';
const onDesk: Options = { level: 'top' };
const deskSurface: Options = { surface: DESK_TOP };

export const FURNITURE_KINDS: FurnitureKind[] = [
    kind('desk', '책상(모니터 1대)', DESKS, 2, 1, [...tabletop(2, 1), ...monitor(1, 0.25, DESK_TOP), ...keyboard(1, 0.64, DESK_TOP)], deskSurface),
    kind('desk-dual', '듀얼모니터 책상', DESKS, 2, 1, [...tabletop(2, 1), ...monitor(0.66, 0.25, DESK_TOP, 0.6), ...monitor(1.34, 0.25, DESK_TOP, 0.6), ...keyboard(1, 0.64, DESK_TOP)], deskSurface),
    kind('desk-dual-drawer', '듀얼모니터 책상(서랍)', DESKS, 2, 1, [
        ...legs(2, 1, DESK_HEIGHT).slice(0, 1), ...legs(2, 1, DESK_HEIGHT).slice(2, 3), ...drawers(1.42, 0.08, 1.95, 0.95, 0, DESK_HEIGHT, WOOD_LIGHT, 3),
        box(0, 0, 2, 1, DESK_HEIGHT, DESK_TOP, WOOD), ...monitor(0.6, 0.25, DESK_TOP, 0.6), ...monitor(1.28, 0.25, DESK_TOP, 0.6), ...keyboard(0.9, 0.64, DESK_TOP),
    ], deskSurface),
    kind('desk-empty', '빈 책상', DESKS, 2, 1, tabletop(2, 1), deskSurface),
    kind('desk-laptop', '노트북 책상', DESKS, 2, 1, [...tabletop(2, 1), ...laptop(1, 0.4, DESK_TOP)], deskSurface),
    kind('desk-wide', '넓은 책상(듀얼모니터)', DESKS, 3, 1, [...tabletop(3, 1), ...monitor(1.12, 0.25, DESK_TOP, 0.66), ...monitor(1.88, 0.25, DESK_TOP, 0.66), ...keyboard(1.5, 0.64, DESK_TOP), box(2.45, 0.2, 2.85, 0.6, DESK_TOP, DESK_TOP + 3, STEEL)], deskSurface),
    kind('desk-triple', '모니터 3대 책상', DESKS, 3, 1, [...tabletop(3, 1), ...monitor(0.8, 0.25, DESK_TOP, 0.62), ...monitor(1.5, 0.25, DESK_TOP, 0.62), ...monitor(2.2, 0.25, DESK_TOP, 0.62), ...keyboard(1.5, 0.64, DESK_TOP)], deskSurface),
    kind('desk-l', 'L자 책상', DESKS, 2, 2, [
        ...legs(2, 1, DESK_HEIGHT), box(0.05, 1.87, 0.13, 1.95, 0, DESK_HEIGHT, WOOD_DARK), box(0.87, 1.87, 0.95, 1.95, 0, DESK_HEIGHT, WOOD_DARK),
        box(0, 0, 2, 1, DESK_HEIGHT, DESK_TOP, WOOD), box(0, 1, 1, 2, DESK_HEIGHT, DESK_TOP, WOOD), ...monitor(1.1, 0.25, DESK_TOP), ...keyboard(1.1, 0.64, DESK_TOP),
    ], deskSurface),
    kind('desk-l-dual', 'L자 듀얼모니터 책상', DESKS, 2, 2, [
        ...legs(2, 1, DESK_HEIGHT), box(0.05, 1.87, 0.13, 1.95, 0, DESK_HEIGHT, WOOD_DARK), box(0.87, 1.87, 0.95, 1.95, 0, DESK_HEIGHT, WOOD_DARK),
        box(0, 0, 2, 1, DESK_HEIGHT, DESK_TOP, WOOD), box(0, 1, 1, 2, DESK_HEIGHT, DESK_TOP, WOOD),
        ...monitor(0.72, 0.25, DESK_TOP, 0.6), ...monitor(1.4, 0.25, DESK_TOP, 0.6), ...keyboard(1.05, 0.64, DESK_TOP), ...laptop(0.5, 1.4, DESK_TOP),
    ], deskSurface),
    kind('desk-standing', '높이조절 책상', DESKS, 2, 1, [
        box(0.15, 0.2, 0.3, 0.8, 0, 1.5, METAL_DARK), box(1.7, 0.2, 1.85, 0.8, 0, 1.5, METAL_DARK), box(0.19, 0.44, 0.26, 0.56, 1.5, 29, METAL), box(1.74, 0.44, 1.81, 0.56, 1.5, 29, METAL),
        box(0, 0, 2, 1, 29, 32, WHITE), ...monitor(0.66, 0.25, 32, 0.6), ...monitor(1.34, 0.25, 32, 0.6), ...keyboard(1, 0.64, 32),
    ], { surface: 32 }),
    kind('desk-partition', '칸막이 책상(듀얼모니터)', DESKS, 2, 1, [
        ...tabletop(2, 1, WHITE, DESK_HEIGHT, METAL_DARK), box(0, 0, 2, 0.05, DESK_TOP, 46, FABRIC), box(0, 0.05, 0.04, 1, DESK_TOP, 40, FABRIC), box(1.96, 0.05, 2, 1, DESK_TOP, 40, FABRIC),
        ...monitor(0.68, 0.28, DESK_TOP, 0.58), ...monitor(1.32, 0.28, DESK_TOP, 0.58), ...keyboard(1, 0.66, DESK_TOP),
    ], deskSurface),
    kind('table', '회의 테이블', DESKS, 3, 2, tabletop(3, 2, '#c98f55', 20), { surface: 24 }),
    kind('table-large', '대회의 테이블', DESKS, 4, 2, [...tabletop(4, 2, '#c98f55', 20), box(1.6, 0.8, 2.4, 1.2, 24, 25, BLACK)], { surface: 24 }),
    kind('table-round', '원형 테이블', DESKS, 2, 2, [cyl(1, 1, 0.45, 0, 1.5, METAL_DARK), cyl(1, 1, 0.09, 1.5, 20, METAL), cyl(1, 1, 0.95, 20, 23, WOOD_LIGHT)], { surface: 23 }),
    kind('table-side', '보조 테이블', DESKS, 1, 1, tabletop(1, 1, WOOD_LIGHT, 17), { surface: 21 }),
    kind('table-folding', '접이식 테이블', DESKS, 2, 1, [box(0.15, 0.1, 0.2, 0.9, 0, 19, METAL), box(1.8, 0.1, 1.85, 0.9, 0, 19, METAL), box(0.2, 0.47, 1.8, 0.53, 6, 8, METAL), box(0, 0, 2, 1, 19, 21, WHITE)], { surface: 21 }),
    kind('table-tea', '응접 테이블', DESKS, 2, 1, [...legs(2, 1, 9, WOOD_DARK, 0.08, 0.1), box(0, 0, 2, 1, 9, 12, WALNUT), box(0.7, 0.3, 1.3, 0.7, 12, 13, IVORY)], { surface: 12 }),
    kind('table-high', '바 테이블', DESKS, 1, 1, [cyl(0.5, 0.5, 0.28, 0, 1.5, METAL_DARK), cyl(0.5, 0.5, 0.05, 1.5, 32, METAL), cyl(0.5, 0.5, 0.46, 32, 35, WOOD)], { surface: 35 }),
    kind('reception', '안내 데스크', DESKS, 3, 1, [
        box(0, 0.5, 3, 0.95, 0, 32, WOOD_LIGHT), box(0, 0.42, 3, 1, 32, 35, WALNUT), box(0, 0, 0.08, 0.5, 0, 21, WOOD_LIGHT), box(2.92, 0, 3, 0.5, 0, 21, WOOD_LIGHT),
        box(0.08, 0, 2.92, 0.5, 21, 24, WOOD), ...monitor(1.5, 0.2, 24, 0.56, 12), box(1, 0.97, 2, 1, 14, 24, WHITE),
    ], { surface: 35 }),

    kind('chair-office', '사무용 의자', SEATS, 1, 1, officeChair('#475569')),
    kind('chair-mesh', '메쉬 의자', SEATS, 1, 1, officeChair(TEAL, 34)),
    kind('chair-executive', '중역 의자', SEATS, 1, 1, officeChair(BLACK, 36, true)),
    kind('chair', '회의용 의자', SEATS, 1, 1, simpleChair(BLUE, '#475569')),
    kind('chair-visitor', '방문객 의자', SEATS, 1, 1, simpleChair(BEIGE, WOOD_DARK, 28)),
    kind('chair-folding', '접이식 의자', SEATS, 1, 1, [box(0.22, 0.2, 0.26, 0.8, 0, 12, METAL), box(0.74, 0.2, 0.78, 0.8, 0, 12, METAL), box(0.2, 0.25, 0.8, 0.8, 12, 13.5, FABRIC), box(0.2, 0.2, 0.8, 0.25, 13.5, 29, FABRIC)]),
    kind('chair-stool', '스툴', SEATS, 1, 1, [cyl(0.5, 0.5, 0.26, 0, 1.5, METAL_DARK), cyl(0.5, 0.5, 0.05, 1.5, 14, METAL), cyl(0.5, 0.5, 0.3, 14, 18, RED)]),
    kind('chair-kids', '유아용 의자', SEATS, 1, 1, simpleChair(YELLOW, RED, 20, 7).map(shape => (shape.type === 'box' ? { ...shape, x0: 0.15 + shape.x0 * 0.7, x1: 0.15 + shape.x1 * 0.7, y0: 0.15 + shape.y0 * 0.7, y1: 0.15 + shape.y1 * 0.7 } : shape))),
    kind('chair-armchair', '상담용 안락의자', SEATS, 1, 1, sofa(1, TEAL, '#3f9d90', '#7fd0c4')),
    kind('sofa-1', '1인 소파', SEATS, 1, 1, sofa(1, PURPLE, PURPLE_DARK, '#b7a7e6')),
    kind('sofa', '2인 소파', SEATS, 2, 1, sofa(2, PURPLE, PURPLE_DARK, '#b7a7e6')),
    kind('sofa-3', '3인 소파', SEATS, 3, 1, sofa(3, '#8fa3bf', '#7b90ad', '#aebdd3')),
    kind('bench', '벤치', SEATS, 2, 1, [...legs(2, 1, 10, METAL_DARK, 0.1, 0.07), box(0, 0.15, 2, 0.85, 10, 13, WOOD_LIGHT)], { surface: 13 }),
    kind('beanbag', '빈백', SEATS, 1, 1, [cyl(0.5, 0.5, 0.45, 0, 8, ORANGE), cyl(0.5, 0.45, 0.34, 8, 15, '#f4b860')]),
    kind('massage-chair', '안마의자', SEATS, 1, 1, [box(0.1, 0.05, 0.9, 0.95, 0, 9, BLACK), box(0.18, 0.3, 0.82, 0.95, 9, 14, '#6b4f3a'), box(0.18, 0.05, 0.82, 0.3, 9, 36, '#6b4f3a'), box(0.1, 0.3, 0.18, 0.9, 9, 20, BLACK), box(0.82, 0.3, 0.9, 0.9, 9, 20, BLACK)]),

    kind('cabinet', '철제 캐비닛', STORAGE, 1, 1, doors(0.06, 0.08, 0.94, 0.95, 0, 58, METAL, 2)),
    kind('cabinet-wide', '넓은 캐비닛', STORAGE, 2, 1, doors(0.05, 0.08, 1.95, 0.95, 0, 58, METAL, 4)),
    kind('cabinet-low', '낮은 캐비닛', STORAGE, 1, 1, doors(0.06, 0.08, 0.94, 0.95, 0, 30, STEEL, 2), { surface: 30 }),
    kind('cabinet-low-wide', '낮은 캐비닛(넓은)', STORAGE, 2, 1, doors(0.05, 0.08, 1.95, 0.95, 0, 30, STEEL, 4), { surface: 30 }),
    kind('cabinet-glass', '유리문 장식장', STORAGE, 1, 1, [...doors(0.06, 0.08, 0.94, 0.95, 26, 60, WALNUT, 2, WOOD_DARK, GLASS), ...doors(0.06, 0.08, 0.94, 0.95, 0, 26, WALNUT, 2, WOOD_DARK)]),
    kind('locker', '사물함', STORAGE, 1, 1, [...doors(0.06, 0.08, 0.94, 0.95, 0, 20, '#8fb3d9', 2, NAVY), ...doors(0.06, 0.08, 0.94, 0.95, 20, 40, '#8fb3d9', 2, NAVY), ...doors(0.06, 0.08, 0.94, 0.95, 40, 60, '#8fb3d9', 2, NAVY)]),
    kind('locker-wide', '사물함(넓은)', STORAGE, 2, 1, [...doors(0.05, 0.08, 1.95, 0.95, 0, 20, '#8fb3d9', 4, NAVY), ...doors(0.05, 0.08, 1.95, 0.95, 20, 40, '#8fb3d9', 4, NAVY), ...doors(0.05, 0.08, 1.95, 0.95, 40, 60, '#8fb3d9', 4, NAVY)]),
    kind('bookshelf', '책장', STORAGE, 2, 1, bookshelf(2, 3)),
    kind('bookshelf-narrow', '좁은 책장', STORAGE, 1, 1, bookshelf(1, 3)),
    kind('bookshelf-low', '낮은 책장', STORAGE, 2, 1, bookshelf(2, 1, WOOD_LIGHT, WOOD), { surface: 22 }),
    kind('bookshelf-tall', '높은 책장', STORAGE, 2, 1, bookshelf(2, 4, WOOD_LIGHT, WOOD)),
    kind('drawer', '서랍장', STORAGE, 1, 1, drawers(0.08, 0.1, 0.92, 0.95, 0, 28, '#c7a37c', 3), { surface: 28 }),
    kind('drawer-mobile', '이동 서랍(책상 밑)', STORAGE, 1, 1, [cyl(0.2, 0.3, 0.05, 0, 2, BLACK), cyl(0.8, 0.3, 0.05, 0, 2, BLACK), cyl(0.2, 0.8, 0.05, 0, 2, BLACK), cyl(0.8, 0.8, 0.05, 0, 2, BLACK), ...drawers(0.12, 0.12, 0.88, 0.95, 2, 17, STEEL, 3, METAL_DARK)], { surface: 17 }),
    kind('drawer-wide', '넓은 서랍장', STORAGE, 2, 1, [...drawers(0.05, 0.1, 1, 0.95, 0, 30, WOOD_LIGHT, 3), ...drawers(1, 0.1, 1.95, 0.95, 0, 30, WOOD_LIGHT, 3)], { surface: 30 }),
    kind('file-cabinet', '파일 캐비닛(4단)', STORAGE, 1, 1, drawers(0.12, 0.08, 0.88, 0.95, 0, 50, METAL, 4, METAL_DARK)),
    kind('safe', '금고', STORAGE, 1, 1, [box(0.12, 0.12, 0.88, 0.92, 0, 30, DARK), box(0.2, 0.92, 0.8, 0.95, 4, 26, '#4b5563'), cyl(0.5, 0.955, 0.04, 13, 17, STEEL)], { surface: 30 }),
    kind('rack', '철제 선반', STORAGE, 2, 1, [
        ...legs(2, 1, 60, METAL_DARK, 0.03, 0.05), ...[2, 21, 40, 58].map(z => box(0.03, 0.03, 1.97, 0.97, z, z + 2, STEEL)),
        box(0.2, 0.2, 0.8, 0.8, 4, 16, '#c9a36b'), box(1.1, 0.2, 1.8, 0.8, 4, 14, BLUE), box(0.3, 0.2, 1, 0.8, 23, 35, WHITE), box(1.2, 0.25, 1.7, 0.75, 23, 33, '#c9a36b'), box(0.5, 0.2, 1.5, 0.8, 42, 52, GREEN),
    ]),
    kind('storage-box', '수납 상자', STORAGE, 1, 1, [box(0.1, 0.1, 0.9, 0.9, 0, 12, WHITE), box(0.08, 0.08, 0.92, 0.92, 12, 14, BLUE), box(0.14, 0.14, 0.86, 0.86, 14, 25, WHITE), box(0.12, 0.12, 0.88, 0.88, 25, 27, TEAL)]),
    kind('cardboard', '종이 상자', STORAGE, 1, 1, [box(0.1, 0.1, 0.9, 0.9, 0, 16, '#c9a36b'), box(0.46, 0.1, 0.54, 0.9, 16, 16.4, '#a8834f')]),
    kind('shoe-rack', '신발장', STORAGE, 2, 1, doors(0.05, 0.15, 1.95, 0.95, 0, 34, IVORY, 4, WOOD_DARK), { surface: 34 }),
    kind('wardrobe', '옷장', STORAGE, 2, 1, doors(0.05, 0.08, 1.95, 0.95, 0, 64, WOOD_LIGHT, 2, WOOD_DARK)),
    kind('coat-rack', '옷걸이', STORAGE, 1, 1, [cyl(0.5, 0.5, 0.26, 0, 1.5, WOOD_DARK), cyl(0.5, 0.5, 0.04, 1.5, 56, WALNUT), box(0.25, 0.47, 0.75, 0.53, 50, 52, WALNUT), box(0.47, 0.25, 0.53, 0.75, 53, 55, WALNUT), box(0.2, 0.42, 0.34, 0.58, 30, 50, NAVY)]),
    kind('magazine-rack', '잡지꽂이', STORAGE, 1, 1, [box(0.15, 0.3, 0.85, 0.42, 0, 34, WALNUT), ...[4, 15, 26].map(z => box(0.15, 0.42, 0.85, 0.62, z, z + 1.5, WALNUT)), ...books(0.2, 0.8, 0.44, 0.58, 5.5, 1).map(shape => ({ ...shape, z1: shape.z1 - 2 })), ...books(0.2, 0.8, 0.44, 0.58, 16.5, 3).map(shape => ({ ...shape, z1: shape.z1 - 2 }))]),
    kind('document-tray', '서류 트레이', STORAGE, 1, 1, [0, 3, 6].flatMap(z => [box(0.25, 0.2, 0.75, 0.85, z, z + 0.6, DARK), box(0.27, 0.22, 0.73, 0.8, z + 0.6, z + 1.6, WHITE)]), onDesk),
    kind('key-cabinet', '열쇠 보관함', STORAGE, 1, 1, [box(0.25, 0.3, 0.75, 0.6, 0, 16, METAL, { front: STEEL }), cyl(0.68, 0.61, 0.02, 7, 9, BLACK)], onDesk),

    kind('monitor', '모니터', COMPUTERS, 1, 1, monitor(0.5, 0.4, 0, 0.7), onDesk),
    kind('monitor-dual', '듀얼 모니터', COMPUTERS, 2, 1, [...monitor(0.66, 0.3, 0, 0.6), ...monitor(1.34, 0.3, 0, 0.6), ...keyboard(1, 0.68, 0)], onDesk),
    kind('monitor-wide', '와이드 모니터', COMPUTERS, 2, 1, [...monitor(1, 0.3, 0, 1.1, 15), ...keyboard(1, 0.68, 0)], onDesk),
    kind('monitor-arm', '모니터 암(듀얼)', COMPUTERS, 2, 1, [cyl(1, 0.2, 0.05, 0, 14, METAL_DARK), box(0.55, 0.18, 1.45, 0.22, 12, 14, METAL_DARK), box(0.36, 0.24, 0.96, 0.28, 6, 22, BLACK, { front: SCREEN }), box(1.04, 0.24, 1.64, 0.28, 6, 22, BLACK, { front: SCREEN })], onDesk),
    kind('aio', '일체형 PC', COMPUTERS, 1, 1, [...monitor(0.5, 0.35, 0, 0.78, 19), ...keyboard(0.5, 0.72, 0)], onDesk),
    kind('laptop', '노트북', COMPUTERS, 1, 1, laptop(0.5, 0.4, 0), onDesk),
    kind('laptop-dock', '노트북+보조 모니터', COMPUTERS, 2, 1, [...laptop(0.5, 0.45, 0), ...monitor(1.35, 0.3, 0, 0.64), ...keyboard(1.3, 0.7, 0)], onDesk),
    kind('tablet', '태블릿', COMPUTERS, 1, 1, [box(0.3, 0.3, 0.7, 0.36, 0, 1, DARK), box(0.3, 0.36, 0.7, 0.4, 0, 12, BLACK, { front: SCREEN })], onDesk),
    kind('keyboard', '키보드·마우스', COMPUTERS, 1, 1, keyboard(0.5, 0.5, 0), onDesk),
    kind('pc-tower', '본체', COMPUTERS, 1, 1, [box(0.32, 0.15, 0.68, 0.92, 0, 16, BLACK), box(0.36, 0.92, 0.64, 0.94, 2, 14, DARK), cyl(0.5, 0.945, 0.03, 10, 12, SCREEN)]),
    kind('pc-mini', '미니 PC', COMPUTERS, 1, 1, [box(0.3, 0.3, 0.7, 0.7, 0, 3.5, DARK), cyl(0.62, 0.705, 0.02, 1, 2.5, SCREEN)], onDesk),
    kind('pc', '컴퓨터 책상(1인)', COMPUTERS, 1, 1, [...legs(1, 1, 15, WOOD_DARK, 0.05, 0.08), box(0.62, 0.3, 0.86, 0.8, 0, 14, BLACK), box(0, 0.04, 1, 0.96, 15, 18, WOOD), ...monitor(0.45, 0.3, 18, 0.56, 14), box(0.2, 0.6, 0.62, 0.74, 18, 19, KEY)], { surface: 18 }),
    kind('server-rack', '서버 랙', COMPUTERS, 1, 1, [box(0.1, 0.05, 0.9, 0.93, 0, 60, BLACK), ...[6, 14, 22, 30, 38, 46].map(z => box(0.16, 0.93, 0.84, 0.95, z, z + 5, DARK)), ...[8, 24, 40].map(z => cyl(0.76, 0.955, 0.015, z, z + 1.5, GREEN))]),
    kind('nas', 'NAS·소형 서버', COMPUTERS, 1, 1, [box(0.3, 0.25, 0.7, 0.75, 0, 12, BLACK), ...[2, 5, 8].map(z => box(0.34, 0.75, 0.66, 0.77, z, z + 2, DARK)), cyl(0.62, 0.775, 0.012, 10, 11, SCREEN)], onDesk),
    kind('router', '공유기', COMPUTERS, 1, 1, [box(0.25, 0.35, 0.75, 0.7, 0, 2.5, WHITE), cyl(0.3, 0.38, 0.015, 2.5, 11, BLACK), cyl(0.7, 0.38, 0.015, 2.5, 11, BLACK), cyl(0.5, 0.705, 0.012, 1, 2, GREEN)], onDesk),
    kind('switch-hub', '네트워크 허브', COMPUTERS, 1, 1, [box(0.15, 0.35, 0.85, 0.7, 0, 3, DARK), ...[0.22, 0.34, 0.46, 0.58, 0.7].map(x => box(x, 0.7, x + 0.07, 0.715, 0.8, 2.2, SCREEN))], onDesk),
    kind('ups', '무정전 전원장치', COMPUTERS, 1, 1, [box(0.3, 0.15, 0.7, 0.9, 0, 15, DARK), box(0.36, 0.9, 0.64, 0.92, 8, 13, BLACK, { front: GREEN })]),
    kind('speaker-pc', 'PC 스피커', COMPUTERS, 1, 1, [box(0.15, 0.4, 0.33, 0.6, 0, 9, BLACK), box(0.67, 0.4, 0.85, 0.6, 0, 9, BLACK), cyl(0.24, 0.605, 0.05, 3, 7, DARK), cyl(0.76, 0.605, 0.05, 3, 7, DARK)], onDesk),
    kind('phone', '전화기', COMPUTERS, 1, 1, [box(0.28, 0.3, 0.72, 0.75, 0, 2.5, DARK), box(0.3, 0.32, 0.42, 0.72, 2.5, 4.5, BLACK), box(0.48, 0.34, 0.68, 0.5, 2.5, 3, SCREEN)], onDesk),
    kind('external-hdd', '외장하드', COMPUTERS, 1, 1, [box(0.38, 0.35, 0.62, 0.7, 0, 1.6, BLACK), cyl(0.58, 0.68, 0.012, 1.6, 1.8, SCREEN)], onDesk),
    kind('power-strip', '멀티탭', COMPUTERS, 1, 1, [box(0.15, 0.42, 0.85, 0.58, 0, 1.6, WHITE), ...[0.22, 0.38, 0.54, 0.7].map(x => box(x, 0.46, x + 0.09, 0.54, 1.6, 1.9, DARK))]),

    kind('printer', '프린터', MACHINES, 1, 1, [box(0.12, 0.14, 0.88, 0.86, 0, 14, '#7b8794'), box(0.12, 0.14, 0.88, 0.7, 14, 19, '#9aa7b6'), box(0.62, 0.72, 0.86, 0.84, 14, 16, BLACK, { top: SCREEN }), box(0.26, 0.86, 0.74, 0.98, 6, 8, WHITE), box(0.3, 0.16, 0.7, 0.22, 19, 25, WHITE)], onDesk),
    kind('printer-laser', '레이저 프린터', MACHINES, 1, 1, [box(0.15, 0.15, 0.85, 0.85, 0, 17, WHITE), box(0.15, 0.15, 0.85, 0.55, 17, 20, IVORY), box(0.2, 0.85, 0.8, 0.87, 2, 6, STEEL), box(0.24, 0.87, 0.76, 0.98, 9, 10, WHITE), box(0.64, 0.6, 0.82, 0.8, 17, 18, BLACK, { top: SCREEN })], onDesk),
    kind('mfp', '복합기(대형)', MACHINES, 1, 1, [
        ...drawers(0.1, 0.1, 0.9, 0.92, 0, 28, IVORY, 3, METAL_DARK), box(0.1, 0.1, 0.9, 0.89, 28, 38, WHITE), box(0.2, 0.89, 0.8, 0.98, 30, 31, STEEL),
        box(0.08, 0.08, 0.92, 0.8, 38, 44, '#d5dbe3'), box(0.5, 0.8, 0.9, 0.95, 38, 41, BLACK, { top: SCREEN }), box(0.15, 0.12, 0.85, 0.5, 44, 48, STEEL),
    ]),
    kind('scanner', '스캐너', MACHINES, 1, 1, [box(0.12, 0.2, 0.88, 0.85, 0, 4, WHITE), box(0.12, 0.2, 0.88, 0.85, 4, 5.5, DARK), box(0.7, 0.85, 0.84, 0.87, 1, 3, SCREEN)], onDesk),
    kind('fax', '팩스', MACHINES, 1, 1, [box(0.18, 0.25, 0.82, 0.8, 0, 7, IVORY), box(0.2, 0.27, 0.36, 0.78, 7, 9.5, DARK), box(0.42, 0.5, 0.78, 0.76, 7, 7.6, BLACK), box(0.42, 0.27, 0.78, 0.33, 7, 14, WHITE)], onDesk),
    kind('shredder', '문서 세단기', MACHINES, 1, 1, [box(0.2, 0.2, 0.8, 0.85, 0, 22, STEEL), box(0.18, 0.18, 0.82, 0.87, 22, 28, DARK), box(0.28, 0.45, 0.72, 0.5, 28, 28.6, BLACK), box(0.3, 0.85, 0.7, 0.87, 5, 16, GLASS)]),
    kind('laminator', '코팅기', MACHINES, 1, 1, [box(0.15, 0.35, 0.85, 0.7, 0, 6, '#5b8def'), box(0.2, 0.5, 0.8, 0.54, 6, 6.5, BLACK), box(0.25, 0.7, 0.75, 0.9, 2, 2.6, GLASS)], onDesk),
    kind('binding', '제본기', MACHINES, 1, 1, [box(0.15, 0.3, 0.85, 0.75, 0, 5, DARK), box(0.2, 0.32, 0.8, 0.4, 5, 12, METAL), box(0.76, 0.42, 0.82, 0.7, 5, 14, RED)], onDesk),
    kind('label-printer', '라벨 프린터', MACHINES, 1, 1, [box(0.3, 0.3, 0.7, 0.72, 0, 9, WHITE), box(0.36, 0.72, 0.64, 0.82, 2, 2.6, YELLOW), box(0.34, 0.34, 0.66, 0.5, 9, 9.6, BLACK, { top: SCREEN })], onDesk),
    kind('paper-cutter', '재단기', MACHINES, 1, 1, [box(0.1, 0.2, 0.9, 0.85, 0, 2, GREEN), box(0.1, 0.2, 0.16, 0.85, 2, 3, STEEL), box(0.12, 0.8, 0.9, 0.84, 2, 6, BLACK)], onDesk),
    kind('projector', '빔프로젝터', MACHINES, 1, 1, [box(0.2, 0.3, 0.8, 0.75, 0, 7, WHITE), cyl(0.36, 0.755, 0.08, 1.5, 6, BLACK, GLASS), box(0.55, 0.4, 0.75, 0.6, 7, 7.5, DARK)], onDesk),
    kind('screen', '스크린(이동식)', MACHINES, 2, 1, [cyl(1, 0.5, 0.3, 0, 1.5, BLACK), cyl(1, 0.5, 0.035, 1.5, 66, METAL_DARK), box(0.05, 0.5, 1.95, 0.54, 20, 64, WHITE, { front: '#ffffff' }), box(0.03, 0.48, 1.97, 0.56, 64, 67, BLACK)]),
    kind('whiteboard', '화이트보드', MACHINES, 2, 1, [...standBoard(2, STEEL, '#ffffff'), box(0.3, 0.53, 1.7, 0.58, 22, 23, METAL), box(0.5, 0.535, 0.62, 0.575, 23, 24, RED), box(0.7, 0.535, 0.82, 0.575, 23, 24, BLUE)]),
    kind('tv', 'TV(스탠드)', MACHINES, 2, 1, [box(0.5, 0.3, 1.5, 0.7, 0, 2, BLACK), cyl(1, 0.5, 0.05, 2, 30, METAL_DARK), box(0.1, 0.48, 1.9, 0.54, 26, 60, BLACK, { front: '#60a5fa' })]),
    kind('tv-low', 'TV+거실장', MACHINES, 2, 1, [...doors(0.05, 0.2, 1.95, 0.9, 0, 14, WALNUT, 4, WOOD_DARK), box(0.8, 0.4, 1.2, 0.7, 14, 15, BLACK), box(0.25, 0.52, 1.75, 0.57, 15, 44, BLACK, { front: '#60a5fa' })]),
    kind('kiosk', '키오스크(무인 접수)', MACHINES, 1, 1, [box(0.25, 0.3, 0.75, 0.7, 0, 2, DARK), box(0.36, 0.42, 0.64, 0.58, 2, 30, METAL_DARK), box(0.2, 0.44, 0.8, 0.52, 30, 56, BLACK, { front: SCREEN })]),
    kind('time-clock', '출퇴근 기록기', MACHINES, 1, 1, [box(0.32, 0.4, 0.68, 0.6, 0, 12, DARK, { front: SCREEN }), box(0.38, 0.6, 0.62, 0.62, 2, 5, BLACK)], onDesk),
    kind('calculator', '계산기', MACHINES, 1, 1, [box(0.35, 0.35, 0.65, 0.75, 0, 1.2, DARK, { top: KEY }), box(0.37, 0.37, 0.63, 0.47, 1.2, 1.8, BLACK, { top: SCREEN })], onDesk),

    kind('fridge', '냉장고', APPLIANCES, 1, 1, [box(0.08, 0.08, 0.92, 0.92, 0, 36, '#cfd8e3'), box(0.08, 0.08, 0.92, 0.92, 37, 64, '#dbe3ec'), box(0.78, 0.92, 0.83, 0.95, 14, 30, METAL_DARK), box(0.78, 0.92, 0.83, 0.95, 42, 58, METAL_DARK)]),
    kind('fridge-small', '소형 냉장고', APPLIANCES, 1, 1, [box(0.12, 0.12, 0.88, 0.92, 0, 28, WHITE), box(0.76, 0.92, 0.8, 0.95, 8, 22, METAL_DARK), box(0.12, 0.12, 0.88, 0.92, 28, 29, STEEL)], { surface: 29 }),
    kind('fridge-showcase', '음료 쇼케이스', APPLIANCES, 1, 1, [box(0.1, 0.08, 0.9, 0.9, 0, 8, DARK), box(0.1, 0.08, 0.9, 0.9, 8, 54, BLACK, { front: GLASS }), box(0.1, 0.08, 0.9, 0.9, 54, 62, RED), box(0.82, 0.9, 0.86, 0.93, 22, 40, STEEL)]),
    kind('water', '정수기(스탠드)', APPLIANCES, 1, 1, [box(0.22, 0.2, 0.78, 0.85, 0, 46, WHITE), box(0.26, 0.85, 0.74, 0.87, 26, 40, BLACK), box(0.3, 0.87, 0.7, 0.97, 22, 23.5, STEEL), cyl(0.4, 0.9, 0.025, 28, 31, RED), cyl(0.6, 0.9, 0.025, 28, 31, BLUE)]),
    kind('water-bottle', '냉온수기(생수통)', APPLIANCES, 1, 1, [box(0.24, 0.24, 0.76, 0.82, 0, 36, WHITE), box(0.3, 0.82, 0.7, 0.92, 20, 21.5, STEEL), cyl(0.4, 0.85, 0.025, 25, 28, RED), cyl(0.6, 0.85, 0.025, 25, 28, BLUE), cyl(0.5, 0.52, 0.2, 36, 54, GLASS, '#a5d8f8'), cyl(0.5, 0.52, 0.08, 54, 57, GLASS)]),
    kind('water-desk', '정수기(탁상)', APPLIANCES, 1, 1, [box(0.28, 0.25, 0.72, 0.75, 0, 18, WHITE), box(0.34, 0.75, 0.66, 0.85, 2, 3, STEEL), cyl(0.5, 0.78, 0.03, 9, 12, BLUE), box(0.34, 0.75, 0.66, 0.77, 13, 16, BLACK)], onDesk),
    kind('microwave', '전자레인지', APPLIANCES, 1, 1, [box(0.12, 0.25, 0.88, 0.8, 0, 12, WHITE), box(0.16, 0.8, 0.64, 0.82, 1.5, 10.5, BLACK, { front: '#475569' }), box(0.7, 0.8, 0.84, 0.82, 2, 10, DARK)], onDesk),
    kind('coffee', '커피머신', APPLIANCES, 1, 1, [box(0.28, 0.25, 0.72, 0.6, 0, 16, BLACK), box(0.28, 0.6, 0.72, 0.85, 0, 2, DARK), box(0.3, 0.6, 0.7, 0.72, 11, 16, DARK), cyl(0.5, 0.74, 0.07, 2, 6, WHITE)], onDesk),
    kind('kettle', '전기포트', APPLIANCES, 1, 1, [cyl(0.5, 0.5, 0.16, 0, 1.5, BLACK), cyl(0.5, 0.5, 0.14, 1.5, 11, STEEL), box(0.64, 0.46, 0.74, 0.54, 3, 9, BLACK)], onDesk),
    kind('toaster', '토스터·오븐', APPLIANCES, 1, 1, [box(0.18, 0.28, 0.82, 0.78, 0, 10, METAL), box(0.22, 0.78, 0.66, 0.8, 1.5, 8.5, BLACK, { front: '#f6ad55' }), cyl(0.74, 0.805, 0.025, 6, 8, BLACK)], onDesk),
    kind('rice-cooker', '전기밥솥', APPLIANCES, 1, 1, [cyl(0.5, 0.5, 0.26, 0, 9, WHITE), cyl(0.5, 0.5, 0.22, 9, 11, STEEL), box(0.42, 0.74, 0.58, 0.78, 3, 6, BLACK)], onDesk),
    kind('dish-dryer', '식기 건조기', APPLIANCES, 1, 1, [box(0.14, 0.2, 0.86, 0.8, 0, 3, WHITE), box(0.14, 0.2, 0.86, 0.8, 3, 16, STEEL, { front: GLASS })], onDesk),
    kind('sink', '싱크대', APPLIANCES, 2, 1, [...doors(0.03, 0.1, 1.97, 0.95, 0, 27, IVORY, 4, METAL_DARK), box(0, 0.06, 2, 1, 27, 30, STEEL), box(0.35, 0.3, 1.05, 0.8, 30, 30.5, METAL_DARK, { top: '#94a3b8' }), cyl(0.7, 0.2, 0.025, 30, 38, METAL), box(0.67, 0.2, 0.73, 0.42, 37, 38.5, METAL)], { surface: 30 }),
    kind('cupboard', '탕비장', APPLIANCES, 2, 1, [...doors(0.03, 0.1, 1.97, 0.95, 0, 27, WOOD_LIGHT, 4, WOOD_DARK), box(0, 0.06, 2, 1, 27, 30, IVORY)], { surface: 30 }),
    kind('air-conditioner', '스탠드 에어컨', APPLIANCES, 1, 1, [box(0.25, 0.25, 0.75, 0.8, 0, 66, WHITE), box(0.3, 0.8, 0.7, 0.82, 44, 60, DARK), box(0.3, 0.8, 0.7, 0.82, 6, 24, STEEL), box(0.44, 0.8, 0.56, 0.82, 32, 36, BLACK, { front: SCREEN })]),
    kind('air-purifier', '공기청정기', APPLIANCES, 1, 1, [box(0.25, 0.25, 0.75, 0.8, 0, 32, WHITE), box(0.3, 0.8, 0.7, 0.82, 4, 22, STEEL), box(0.3, 0.3, 0.7, 0.75, 32, 33, DARK), cyl(0.5, 0.52, 0.06, 33, 33.6, SCREEN)]),
    kind('fan', '선풍기', APPLIANCES, 1, 1, [cyl(0.5, 0.5, 0.24, 0, 2, DARK), cyl(0.5, 0.5, 0.035, 2, 34, METAL), box(0.3, 0.5, 0.7, 0.56, 30, 48, STEEL, { front: GLASS }), cyl(0.5, 0.565, 0.05, 37, 41, BLUE)]),
    kind('heater', '전기 히터', APPLIANCES, 1, 1, [box(0.25, 0.35, 0.75, 0.65, 0, 2, DARK), box(0.28, 0.4, 0.72, 0.6, 2, 26, DARK, { front: '#f6ad55' }), box(0.28, 0.4, 0.72, 0.6, 26, 28, BLACK)]),
    kind('humidifier', '가습기', APPLIANCES, 1, 1, [cyl(0.5, 0.5, 0.2, 0, 14, WHITE), cyl(0.5, 0.5, 0.16, 14, 17, GLASS), cyl(0.5, 0.5, 0.04, 17, 19, STEEL)], onDesk),
    kind('dehumidifier', '제습기', APPLIANCES, 1, 1, [cyl(0.3, 0.3, 0.04, 0, 2, BLACK), cyl(0.7, 0.3, 0.04, 0, 2, BLACK), cyl(0.3, 0.75, 0.04, 0, 2, BLACK), cyl(0.7, 0.75, 0.04, 0, 2, BLACK), box(0.22, 0.22, 0.78, 0.82, 2, 30, WHITE), box(0.28, 0.82, 0.72, 0.84, 5, 14, GLASS), box(0.28, 0.28, 0.72, 0.5, 30, 30.6, DARK)]),
    kind('vacuum', '청소기', APPLIANCES, 1, 1, [cyl(0.4, 0.5, 0.2, 0, 10, RED), cyl(0.4, 0.5, 0.1, 10, 12, DARK), cyl(0.75, 0.5, 0.03, 0, 40, METAL), box(0.66, 0.42, 0.84, 0.58, 0, 2, DARK)]),
    kind('trash', '휴지통', APPLIANCES, 1, 1, [cyl(0.5, 0.5, 0.24, 0, 16, METAL, BLACK)]),
    kind('recycle', '분리수거함', APPLIANCES, 2, 1, [[0.08, BLUE], [0.7, GREEN], [1.32, YELLOW]].flatMap(([x, color]) => [box(x as number, 0.2, (x as number) + 0.58, 0.85, 0, 24, color as string), box(x as number, 0.2, (x as number) + 0.58, 0.85, 24, 26, DARK), box((x as number) + 0.14, 0.85, (x as number) + 0.44, 0.87, 16, 21, BLACK)])),

    kind('podium', '강연대', MEETING, 1, 1, [box(0.2, 0.25, 0.8, 0.75, 0, 38, WALNUT), box(0.14, 0.2, 0.86, 0.8, 38, 41, WOOD_DARK), cyl(0.7, 0.4, 0.015, 41, 52, BLACK), box(0.3, 0.4, 0.6, 0.7, 41, 41.6, WHITE)]),
    kind('flipchart', '플립차트(이젤)', MEETING, 1, 1, [box(0.2, 0.3, 0.24, 0.34, 0, 56, WOOD_DARK), box(0.76, 0.3, 0.8, 0.34, 0, 56, WOOD_DARK), box(0.48, 0.7, 0.52, 0.74, 0, 30, WOOD_DARK), box(0.16, 0.36, 0.84, 0.4, 20, 56, WHITE, { front: '#ffffff' }), box(0.16, 0.4, 0.84, 0.46, 19, 20, WOOD_DARK)]),
    kind('bulletin', '게시판(이동식)', MEETING, 2, 1, [...standBoard(2, '#c9a36b', '#d8b47a'), box(0.4, 0.53, 0.75, 0.535, 40, 54, WHITE), box(0.9, 0.53, 1.2, 0.535, 34, 50, YELLOW), box(1.3, 0.53, 1.6, 0.535, 42, 56, PINK)]),
    kind('partition', '파티션', MEETING, 2, 1, [box(0.05, 0.3, 0.2, 0.7, 0, 1.5, METAL_DARK), box(1.8, 0.3, 1.95, 0.7, 0, 1.5, METAL_DARK), box(0.02, 0.46, 1.98, 0.54, 1.5, 46, FABRIC), box(0, 0.45, 2, 0.55, 46, 47.5, METAL_DARK)]),
    kind('partition-1', '파티션(1칸)', MEETING, 1, 1, [box(0.1, 0.3, 0.25, 0.7, 0, 1.5, METAL_DARK), box(0.75, 0.3, 0.9, 0.7, 0, 1.5, METAL_DARK), box(0.02, 0.46, 0.98, 0.54, 1.5, 46, FABRIC), box(0, 0.45, 1, 0.55, 46, 47.5, METAL_DARK)]),
    kind('partition-glass', '유리 파티션', MEETING, 2, 1, [box(0.02, 0.46, 1.98, 0.54, 0, 20, STEEL), box(0.02, 0.47, 1.98, 0.53, 20, 50, GLASS, { front: GLASS }), box(0, 0.45, 2, 0.55, 50, 51.5, METAL_DARK)]),
    kind('speaker-stand', '스피커(스탠드)', MEETING, 1, 1, [cyl(0.5, 0.5, 0.26, 0, 1.5, BLACK), cyl(0.5, 0.5, 0.03, 1.5, 34, METAL_DARK), box(0.32, 0.36, 0.68, 0.64, 34, 54, BLACK), cyl(0.5, 0.645, 0.1, 38, 46, DARK)]),
    kind('amp', '앰프·믹서', MEETING, 1, 1, [box(0.15, 0.25, 0.85, 0.8, 0, 6, BLACK), ...[0.22, 0.36, 0.5, 0.64].map(x => cyl(x + 0.04, 0.5, 0.035, 6, 7.5, STEEL)), box(0.2, 0.8, 0.8, 0.82, 1.5, 4.5, DARK)], onDesk),
    kind('mic-stand', '마이크 스탠드', MEETING, 1, 1, [cyl(0.5, 0.5, 0.2, 0, 1.5, BLACK), cyl(0.5, 0.5, 0.02, 1.5, 44, METAL_DARK), cyl(0.5, 0.55, 0.035, 44, 50, DARK)]),
    kind('cart', '이동 카트', MEETING, 1, 1, [cyl(0.2, 0.2, 0.05, 0, 2.5, BLACK), cyl(0.8, 0.2, 0.05, 0, 2.5, BLACK), cyl(0.2, 0.8, 0.05, 0, 2.5, BLACK), cyl(0.8, 0.8, 0.05, 0, 2.5, BLACK), ...legs(1, 1, 30, METAL, 0.12, 0.05).map(shape => ({ ...shape, z0: 2.5 })), box(0.12, 0.12, 0.88, 0.88, 5, 7, STEEL), box(0.12, 0.12, 0.88, 0.88, 17, 19, STEEL), box(0.12, 0.12, 0.88, 0.88, 28, 30, STEEL)], { surface: 30 }),
    kind('chair-stack', '의자 묶음(적재)', MEETING, 1, 1, [...legs(1, 1, 11, '#475569', 0.2, 0.08), ...[11, 15, 19, 23].map(z => box(0.16, 0.16, 0.84, 0.84, z, z + 3, BLUE)), box(0.16, 0.16, 0.84, 0.25, 26, 44, BLUE)]),

    kind('bed', '침대(안정실)', PROGRAM, 1, 2, [...legs(1, 2, 8, WOOD_DARK, 0.04, 0.08), box(0, 0, 1, 2, 8, 11, WALNUT), box(0.04, 0.04, 0.96, 1.96, 11, 16, WHITE), box(0.15, 0.1, 0.85, 0.42, 16, 19, IVORY), box(0.04, 0.7, 0.96, 1.96, 16, 17.5, '#9cc3e6'), box(0, 0, 1, 0.05, 11, 26, WALNUT)]),
    kind('sandbox', '모래놀이 상자', PROGRAM, 2, 1, [...legs(2, 1, 18, WOOD_DARK), box(0, 0, 2, 1, 18, 24, '#5b8def'), box(0.06, 0.06, 1.94, 0.94, 24, 24.6, SAND, { top: SAND }), box(0.4, 0.3, 0.52, 0.42, 24.6, 28, GREEN), box(1.2, 0.5, 1.34, 0.64, 24.6, 27, RED), cyl(1.6, 0.35, 0.07, 24.6, 26.5, YELLOW)]),
    kind('toy-shelf', '장난감 선반', PROGRAM, 2, 1, [box(0, 0, 2, 0.12, 0, 34, WOOD_LIGHT), box(0, 0.12, 0.05, 0.9, 0, 34, WOOD_LIGHT), box(1.95, 0.12, 2, 0.9, 0, 34, WOOD_LIGHT), ...[0, 16, 32].map(z => box(0.05, 0.12, 1.95, 0.9, z, z + 2, WOOD_LIGHT)), ...[[0.12, RED], [0.6, YELLOW], [1.08, BLUE], [1.5, GREEN]].map(([x, color]) => box(x as number, 0.25, (x as number) + 0.38, 0.85, 2, 12, color as string)), ...[[0.2, PINK], [0.8, TEAL], [1.4, ORANGE]].map(([x, color]) => box(x as number, 0.25, (x as number) + 0.42, 0.85, 18, 28, color as string))], { surface: 34 }),
    kind('play-mat', '놀이 매트', PROGRAM, 2, 2, [[0, 0, RED], [1, 0, YELLOW], [0, 1, BLUE], [1, 1, GREEN]].map(([x, y, color]) => box((x as number) + 0.02, (y as number) + 0.02, (x as number) + 0.98, (y as number) + 0.98, 0, 1.2, color as string)), { level: 'under' }),
    kind('kids-table', '유아용 테이블', PROGRAM, 1, 1, [...legs(1, 1, 10, RED, 0.08, 0.09), box(0, 0, 1, 1, 10, 13, YELLOW)], { surface: 13 }),
    kind('craft-table', '공예 작업대', PROGRAM, 2, 1, [...tabletop(2, 1, WOOD_LIGHT), box(0.2, 0.2, 0.7, 0.6, DESK_TOP, DESK_TOP + 0.6, WHITE), cyl(1.2, 0.35, 0.07, DESK_TOP, DESK_TOP + 6, BLUE), cyl(1.42, 0.35, 0.07, DESK_TOP, DESK_TOP + 6, RED), cyl(1.64, 0.35, 0.07, DESK_TOP, DESK_TOP + 6, YELLOW), box(1.1, 0.6, 1.7, 0.8, DESK_TOP, DESK_TOP + 2, '#c9a36b')], deskSurface),
    kind('piano', '디지털 피아노', PROGRAM, 2, 1, [box(0.08, 0.2, 0.16, 0.8, 0, 22, BLACK), box(1.84, 0.2, 1.92, 0.8, 0, 22, BLACK), box(0.05, 0.15, 1.95, 0.85, 22, 26, BLACK), box(0.12, 0.5, 1.88, 0.82, 26, 26.6, WHITE, { top: '#ffffff' }), box(0.05, 0.15, 1.95, 0.3, 26, 34, BLACK)]),
    kind('treadmill', '러닝머신', PROGRAM, 1, 2, [box(0.15, 0.3, 0.85, 1.95, 0, 5, DARK), box(0.2, 0.35, 0.8, 1.9, 5, 5.5, BLACK), box(0.15, 0.2, 0.2, 0.3, 0, 40, METAL), box(0.8, 0.2, 0.85, 0.3, 0, 40, METAL), box(0.15, 0.15, 0.85, 0.3, 40, 46, BLACK, { front: SCREEN })]),
    kind('exercise-bike', '실내 자전거', PROGRAM, 1, 1, [box(0.25, 0.2, 0.75, 0.8, 0, 2, DARK), cyl(0.5, 0.3, 0.16, 2, 16, METAL_DARK), box(0.46, 0.3, 0.54, 0.7, 12, 15, METAL), box(0.4, 0.62, 0.6, 0.78, 22, 25, BLACK), cyl(0.5, 0.7, 0.025, 2, 22, METAL), cyl(0.5, 0.26, 0.025, 16, 34, METAL), box(0.3, 0.22, 0.7, 0.3, 34, 36, BLACK)]),
    kind('yoga-mat', '요가 매트', PROGRAM, 1, 2, [box(0.15, 0.05, 0.85, 1.95, 0, 0.8, TEAL)], { level: 'under' }),
    kind('gym-ball', '짐볼', PROGRAM, 1, 1, [cyl(0.5, 0.5, 0.36, 0, 7, PURPLE), cyl(0.5, 0.5, 0.42, 7, 18, PURPLE), cyl(0.5, 0.5, 0.3, 18, 24, '#b7a7e6')]),
    kind('easel-art', '미술 이젤', PROGRAM, 1, 1, [box(0.22, 0.3, 0.26, 0.34, 0, 50, WOOD), box(0.74, 0.3, 0.78, 0.34, 0, 50, WOOD), box(0.48, 0.72, 0.52, 0.76, 0, 28, WOOD), box(0.2, 0.36, 0.8, 0.4, 16, 46, IVORY, { front: '#fde68a' }), box(0.18, 0.4, 0.82, 0.48, 15, 16, WOOD)]),
    kind('tissue-table', '상담 탁자(티슈)', PROGRAM, 1, 1, [cyl(0.5, 0.5, 0.22, 0, 1.5, WOOD_DARK), cyl(0.5, 0.5, 0.05, 1.5, 16, WALNUT), cyl(0.5, 0.5, 0.42, 16, 18.5, WOOD_LIGHT), box(0.38, 0.4, 0.62, 0.6, 18.5, 22, WHITE), box(0.47, 0.47, 0.53, 0.53, 22, 23.5, IVORY)], { surface: 18.5 }),

    kind('plant', '화분', FACILITY, 1, 1, plant(0.5, 0.5, 0.2, 10, 0.32, 22)),
    kind('plant-large', '큰 화분(나무)', FACILITY, 1, 1, [cyl(0.5, 0.5, 0.26, 0, 12, POT, '#6b4f2e'), cyl(0.5, 0.5, 0.04, 12, 30, WOOD_DARK), cyl(0.5, 0.5, 0.36, 30, 46, GREEN), cyl(0.5, 0.5, 0.26, 46, 58, GREEN_DARK), cyl(0.5, 0.5, 0.14, 58, 64, GREEN)]),
    kind('plant-desk', '탁상 화분', FACILITY, 1, 1, plant(0.5, 0.5, 0.1, 4, 0.16, 9), onDesk),
    kind('lamp', '스탠드 조명', FACILITY, 1, 1, [cyl(0.5, 0.5, 0.2, 0, 1.5, DARK), cyl(0.5, 0.5, 0.025, 1.5, 46, METAL_DARK), cyl(0.5, 0.5, 0.22, 46, 56, '#fde68a', '#fff7c2')]),
    kind('desk-lamp', '탁상 스탠드', FACILITY, 1, 1, [cyl(0.5, 0.5, 0.1, 0, 1, DARK), cyl(0.5, 0.5, 0.015, 1, 12, METAL_DARK), box(0.42, 0.46, 0.72, 0.54, 12, 13.5, DARK, { top: '#fde68a' })], onDesk),
    kind('mirror', '전신거울', FACILITY, 1, 1, [box(0.2, 0.4, 0.8, 0.6, 0, 2, WOOD_DARK), box(0.24, 0.47, 0.76, 0.53, 2, 56, WOOD, { front: GLASS })]),
    kind('extinguisher', '소화기', FACILITY, 1, 1, [cyl(0.5, 0.5, 0.12, 0, 16, RED), cyl(0.5, 0.5, 0.05, 16, 19, BLACK), box(0.5, 0.47, 0.66, 0.53, 17, 18.5, BLACK)]),
    kind('first-aid', '구급함', FACILITY, 1, 1, [box(0.25, 0.3, 0.75, 0.7, 0, 9, WHITE, { front: '#fecaca' }), box(0.46, 0.7, 0.54, 0.715, 2, 7, RED), box(0.4, 0.7, 0.6, 0.715, 3.8, 5.2, RED)], onDesk),
    kind('aed', '자동심장충격기', FACILITY, 1, 1, [box(0.3, 0.35, 0.7, 0.65, 0, 2, DARK), box(0.42, 0.44, 0.58, 0.56, 2, 26, METAL), box(0.24, 0.38, 0.76, 0.62, 26, 44, WHITE, { front: '#bbf7d0' }), box(0.36, 0.62, 0.64, 0.635, 30, 40, GREEN)]),
    kind('umbrella', '우산꽂이', FACILITY, 1, 1, [cyl(0.5, 0.5, 0.2, 0, 14, DARK, BLACK), cyl(0.42, 0.46, 0.02, 14, 28, NAVY), cyl(0.58, 0.54, 0.02, 14, 26, RED)]),
    kind('signboard', '안내 입간판', FACILITY, 1, 1, [box(0.25, 0.3, 0.75, 0.7, 0, 2, DARK), box(0.47, 0.47, 0.53, 0.53, 2, 22, METAL), box(0.2, 0.46, 0.8, 0.54, 22, 48, WHITE, { front: '#dbeafe' })]),
    kind('sanitizer', '손소독제 스탠드', FACILITY, 1, 1, [cyl(0.5, 0.5, 0.18, 0, 1.5, DARK), cyl(0.5, 0.5, 0.025, 1.5, 30, METAL), box(0.4, 0.44, 0.6, 0.58, 30, 38, WHITE), cyl(0.5, 0.5, 0.03, 38, 40, BLUE)]),
    kind('rug', '러그', FACILITY, 2, 2, [box(0.05, 0.05, 1.95, 1.95, 0, 0.6, '#c9b8a3'), box(0.25, 0.25, 1.75, 1.75, 0.6, 0.9, '#b59f86')], { level: 'under' }),
    kind('door-mat', '현관 매트', FACILITY, 2, 1, [box(0.1, 0.15, 1.9, 0.85, 0, 0.6, '#6b7280')], { level: 'under' }),
    kind('clock-stand', '탁상 시계', FACILITY, 1, 1, [box(0.36, 0.44, 0.64, 0.56, 0, 9, WHITE, { front: '#fef3c7' })], onDesk),
    kind('box', '기타', FACILITY, 1, 1, [box(0.05, 0.05, 0.95, 0.95, 0, 24, ORANGE)]),
];
