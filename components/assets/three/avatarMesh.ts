import * as THREE from 'three';
import { Avatar, avatarOption } from '../../../utils/avatar';
import { Piece, at, mergePieces, softBox } from './meshParts';

const HEAD_Y = 0.72;
const HEAD_R = 0.25;
const WHITE = '#f6f7fa';
const DARK = '#2a2c33';
const sphere = (radius: number) => new THREE.SphereGeometry(radius, 20, 14);
const capsule = (radius: number, length: number) => new THREE.CapsuleGeometry(radius, length, 6, 14);
const tube = (top: number, bottom: number, height: number) => new THREE.CylinderGeometry(top, bottom, height, 20);
const ring = (radius: number, thickness: number, arc: number = Math.PI * 2) => new THREE.TorusGeometry(radius, thickness, 8, 24, arc);
const turn = (x: number, y: number = 0, z: number = 0) => new THREE.Euler(x, y, z);
const stretch = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const mirrored = (make: (side: 1 | -1) => Piece[]): Piece[] => [...make(1), ...make(-1)];

const COVERING_HATS = ['cap', 'beanie', 'bucket'];
const TALL_HAIR = ['bun', 'curly', 'perm', 'spiky'];

function hairPieces(style: string, color: string, hat: string): Piece[] {
    if (style === 'bald') return [];
    const cap = (scale: number = 1.06, cover: number = 0.5): Piece => ({ geometry: new THREE.SphereGeometry(HEAD_R * scale, 22, 14, 0, Math.PI * 2, 0, Math.PI * cover), color, matrix: at(0, HEAD_Y + 0.012, -0.015, turn(-0.42)) });
    const fringe: Piece = { geometry: sphere(0.1), color, matrix: at(0, HEAD_Y + 0.165, 0.15, undefined, stretch(1.7, 0.45, 0.7)) };
    const aroundBack = (top: number, bottom: number, height: number) => new THREE.CylinderGeometry(top, bottom, height, 20, 1, false, Math.PI * 0.42, Math.PI * 1.16);
    const styles: Record<string, Piece[]> = {
        short: [cap(), fringe],
        crop: [cap(1.03, 0.44)],
        side: [cap(), { geometry: sphere(0.13), color, matrix: at(0.1, HEAD_Y + 0.15, 0.15, turn(0, 0, -0.5), stretch(1.5, 0.55, 0.8)) }],
        bob: [cap(1.07), fringe, { geometry: aroundBack(0.275, 0.26, 0.24), color, matrix: at(0, HEAD_Y - 0.07, -0.01) }],
        long: [cap(1.07), fringe, { geometry: aroundBack(0.275, 0.27, 0.2), color, matrix: at(0, HEAD_Y - 0.05, -0.01) }, { geometry: softBox(0.44, 0.46, 0.12), color, matrix: at(0, HEAD_Y - 0.24, -0.19) }],
        ponytail: [cap(), fringe, { geometry: capsule(0.07, 0.2), color, matrix: at(0, HEAD_Y - 0.02, -0.3, turn(0.5)) }],
        twin: [cap(), fringe, ...mirrored(side => [{ geometry: capsule(0.065, 0.18), color, matrix: at(side * 0.27, HEAD_Y - 0.12, -0.03, turn(0, 0, side * 0.25)) }])],
        bun: [cap(), fringe, { geometry: sphere(0.11), color, matrix: at(0, HEAD_Y + 0.3, -0.06) }],
        curly: [cap(1.04, 0.46), ...[[0, 0.22, 0.12], [0.17, 0.2, 0.02], [-0.17, 0.2, 0.02], [0.1, 0.24, -0.12], [-0.1, 0.24, -0.12], [0.22, 0.08, -0.08], [-0.22, 0.08, -0.08], [0, 0.12, -0.24]].map(([x, y, z]) => ({ geometry: sphere(0.1), color, matrix: at(x, HEAD_Y + y, z) }))],
        perm: [{ geometry: sphere(HEAD_R * 1.22), color, matrix: at(0, HEAD_Y + 0.07, -0.05, undefined, stretch(1.08, 0.9, 1)) }],
        spiky: [cap(1.04, 0.46), ...[[0, 0.28, 0.05, 0], [0.13, 0.25, 0, -0.5], [-0.13, 0.25, 0, 0.5], [0.06, 0.27, -0.12, -0.2], [-0.06, 0.27, -0.12, 0.2]].map(([x, y, z, lean]) => ({ geometry: new THREE.ConeGeometry(0.07, 0.16, 10), color, matrix: at(x, HEAD_Y + y, z, turn(0, 0, lean)) }))],
    };
    if (COVERING_HATS.includes(hat) && TALL_HAIR.includes(style)) return styles.crop;
    return styles[style] || styles.short;
}

function facePieces(avatar: Avatar): Piece[] {
    const front = HEAD_R * 0.93;
    const eye = (side: 1 | -1): Piece[] => {
        const [x, y] = [side * 0.09, HEAD_Y + 0.02];
        const looks: Record<string, Piece[]> = {
            dot: [{ geometry: sphere(0.028), color: DARK, matrix: at(x, y, front, undefined, stretch(1, 1.1, 0.5)) }],
            big: [{ geometry: sphere(0.042), color: DARK, matrix: at(x, y, front - 0.005, undefined, stretch(1, 1.15, 0.5)) }, { geometry: sphere(0.014), color: WHITE, matrix: at(x + 0.012, y + 0.016, front + 0.014) }],
            smile: [{ geometry: ring(0.03, 0.009, Math.PI), color: DARK, matrix: at(x, y - 0.01, front + 0.002) }],
            sleepy: [{ geometry: softBox(0.06, 0.012, 0.012), color: DARK, matrix: at(x, y, front + 0.004) }],
            wide: [{ geometry: sphere(0.036), color: WHITE, matrix: at(x, y, front - 0.008, undefined, stretch(1, 1.2, 0.5)) }, { geometry: sphere(0.022), color: DARK, matrix: at(x, y, front + 0.006, undefined, stretch(1, 1.1, 0.5)) }],
        };
        return looks[avatar.eyes] || looks.dot;
    };
    const mouths: Record<string, Piece[]> = {
        smile: [{ geometry: ring(0.04, 0.008, Math.PI), color: '#b5523f', matrix: at(0, HEAD_Y - 0.065, front - 0.004, turn(0, 0, Math.PI)) }],
        open: [{ geometry: sphere(0.035), color: '#8f3a30', matrix: at(0, HEAD_Y - 0.085, front - 0.012, undefined, stretch(1.1, 0.8, 0.4)) }],
        neutral: [{ geometry: softBox(0.06, 0.01, 0.01), color: '#b5523f', matrix: at(0, HEAD_Y - 0.085, front) }],
        small: [{ geometry: sphere(0.016), color: '#b5523f', matrix: at(0, HEAD_Y - 0.085, front - 0.002, undefined, stretch(1, 1, 0.5)) }],
    };
    const cheeks: Record<string, Piece[]> = {
        none: [],
        blush: mirrored(side => [{ geometry: sphere(0.035), color: '#f7a8a8', matrix: at(side * 0.15, HEAD_Y - 0.045, front - 0.03, undefined, stretch(1.1, 0.7, 0.3)) }]),
        freckles: mirrored(side => [0, 1, 2].map(i => ({ geometry: sphere(0.008), color: '#b98a66', matrix: at(side * (0.12 + i * 0.025), HEAD_Y - 0.04 - (i % 2) * 0.02, front - 0.02 - i * 0.008) }))),
    };
    const lens = (side: 1 | -1, radius: number, color: string, filled: boolean): Piece => ({
        geometry: filled ? tube(radius, radius, 0.012) : ring(radius, 0.008),
        color, matrix: at(side * 0.092, HEAD_Y + 0.02, front + 0.02, filled ? turn(Math.PI / 2) : undefined),
    });
    const bridge: Piece = { geometry: softBox(0.07, 0.008, 0.008), color: DARK, matrix: at(0, HEAD_Y + 0.025, front + 0.02) };
    const glasses: Record<string, Piece[]> = {
        none: [],
        round: [...mirrored(side => [lens(side, 0.052, DARK, false)]), bridge],
        square: [...mirrored(side => [{ geometry: softBox(0.1, 0.075, 0.01), color: DARK, matrix: at(side * 0.092, HEAD_Y + 0.02, front + 0.012) }, { geometry: softBox(0.08, 0.055, 0.012), color: '#dff1fb', matrix: at(side * 0.092, HEAD_Y + 0.02, front + 0.014) }]), bridge],
        half: [...mirrored(side => [{ geometry: softBox(0.1, 0.012, 0.012), color: DARK, matrix: at(side * 0.092, HEAD_Y + 0.055, front + 0.016) }]), bridge],
        sun: [...mirrored(side => [lens(side, 0.056, '#1d1f25', true)]), bridge],
    };
    return [...mirrored(eye), ...(mouths[avatar.mouth] || mouths.smile), ...(cheeks[avatar.cheeks] || []), ...(glasses[avatar.glasses] || [])];
}

function hatPieces(style: string, color: string): Piece[] {
    const crown = HEAD_Y + HEAD_R;
    const hats: Record<string, Piece[]> = {
        none: [],
        cap: [{ geometry: new THREE.SphereGeometry(HEAD_R * 1.1, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.42), color, matrix: at(0, HEAD_Y + 0.03, -0.01) }, { geometry: tube(0.15, 0.15, 0.02), color, matrix: at(0, HEAD_Y + 0.13, 0.25, undefined, stretch(1, 1, 1.1)) }],
        beanie: [{ geometry: new THREE.SphereGeometry(HEAD_R * 1.12, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.48), color, matrix: at(0, HEAD_Y + 0.02, -0.01, undefined, stretch(1, 1.15, 1)) }, { geometry: ring(HEAD_R * 1.08, 0.03), color: WHITE, matrix: at(0, HEAD_Y + 0.05, -0.01, turn(Math.PI / 2)) }, { geometry: sphere(0.055), color: WHITE, matrix: at(0, crown + 0.08, -0.01) }],
        beret: [{ geometry: sphere(0.24), color, matrix: at(0.03, crown - 0.02, -0.02, turn(0, 0, -0.2), stretch(1.15, 0.38, 1.1)) }, { geometry: sphere(0.02), color, matrix: at(0.03, crown + 0.07, -0.02) }],
        headband: [{ geometry: ring(HEAD_R * 1.04, 0.022, Math.PI), color, matrix: at(0, HEAD_Y + 0.04, 0, turn(0, 0, 0)) }],
        ribbon: [...mirrored(side => [{ geometry: new THREE.ConeGeometry(0.06, 0.12, 8), color, matrix: at(0.12 + side * 0.06, crown - 0.03, 0.08, turn(0, 0, side * Math.PI / 2)) }]), { geometry: sphere(0.03), color, matrix: at(0.12, crown - 0.03, 0.08) }],
        bucket: [{ geometry: tube(0.2, 0.25, 0.16), color, matrix: at(0, crown - 0.02, -0.01) }, { geometry: tube(0.34, 0.36, 0.02), color, matrix: at(0, crown - 0.1, -0.01) }],
    };
    return hats[style] || [];
}

/**
 * A character as one mesh: big head, small body, standing at the origin facing +Z, about 1.05 units tall.
 * `sitting` bends the legs forward so the character can be placed on a chair seat.
 */
export const AVATAR_GEOMETRY_CACHE_MAX = 64;
const built = new Map<string, THREE.BufferGeometry>();

export function avatarGeometryCacheSize(): number {
    return built.size;
}

export function clearAvatarGeometryCache(): void {
    for (const geometry of built.values()) {
        geometry.dispose();
    }
    built.clear();
}

export function avatarGeometry(
    avatar: Avatar,
    sitting: boolean = false,
    maxCacheEntries: number = AVATAR_GEOMETRY_CACHE_MAX,
): THREE.BufferGeometry {
    const key = `${JSON.stringify(avatar)}|${sitting}`;
    const cached = built.get(key);
    if (cached) {
        built.delete(key);
        built.set(key, cached);
        return cached;
    }
    const geometry = buildAvatar(avatar, sitting);
    const cap = Math.max(1, Math.trunc(maxCacheEntries));
    while (built.size >= cap) {
        const oldestKey = built.keys().next().value;
        if (oldestKey === undefined) break;
        const evicted = built.get(oldestKey);
        built.delete(oldestKey);
        evicted?.dispose();
    }
    built.set(key, geometry);
    return geometry;
}

function buildAvatar(avatar: Avatar, sitting: boolean): THREE.BufferGeometry {
    const skin = avatarOption('skin', avatar.skin).color as string;
    const hair = avatarOption('hairColor', avatar.hairColor).color as string;
    const top = avatarOption('topColor', avatar.topColor).color as string;
    const bottom = avatarOption('bottomColor', avatar.bottomColor).color as string;
    const shoes = avatarOption('shoes', avatar.shoes).color as string;
    const hatColor = avatar.hat === 'headband' || avatar.hat === 'ribbon' ? '#e0565b' : top === WHITE ? '#5b8def' : top;
    const sleeveless = avatar.top === 'vest';
    const shortSleeve = avatar.top === 'tshirt';
    const sleeve = sleeveless ? WHITE : top;
    const skirt = avatar.bottom === 'skirt' || avatar.bottom === 'long-skirt';
    const bareLegs = skirt || avatar.bottom === 'shorts';
    const legWidth = avatar.bottom === 'wide' ? 0.075 : 0.058;
    const hip = 0.26;

    const leg = (side: 1 | -1): Piece[] => {
        const x = side * 0.075;
        if (sitting) {
            return [
                { geometry: capsule(legWidth, 0.14), color: bareLegs && avatar.bottom !== 'shorts' ? skin : bottom, matrix: at(x, hip - 0.02, 0.13, turn(Math.PI / 2)) },
                { geometry: capsule(0.05, 0.1), color: bareLegs ? skin : bottom, matrix: at(x, hip - 0.13, 0.25) },
                { geometry: softBox(0.1, 0.06, 0.16), color: shoes, matrix: at(x, hip - 0.23, 0.28) },
            ];
        }
        return [
            { geometry: capsule(legWidth, 0.1), color: bareLegs ? skin : bottom, matrix: at(x, 0.13, 0) },
            ...(avatar.bottom === 'shorts' ? [{ geometry: capsule(legWidth + 0.012, 0.03), color: bottom, matrix: at(x, 0.2, 0) }] : []),
            { geometry: softBox(0.1, 0.06, 0.16), color: shoes, matrix: at(x, 0.03, 0.025) },
        ];
    };
    const skirtPieces: Piece[] = !skirt ? [] : avatar.bottom === 'long-skirt'
        ? [{ geometry: tube(0.14, 0.2, 0.22), color: bottom, matrix: at(0, sitting ? hip - 0.02 : 0.17, sitting ? 0.08 : 0, sitting ? turn(Math.PI / 2.6) : undefined) }]
        : [{ geometry: tube(0.14, 0.2, 0.12), color: bottom, matrix: at(0, sitting ? hip : 0.22, sitting ? 0.05 : 0, sitting ? turn(Math.PI / 3) : undefined) }];

    const body: Piece[] = [
        { geometry: capsule(0.145, 0.12), color: sleeveless ? WHITE : top, matrix: at(0, 0.38, 0, undefined, stretch(1, 1, 0.82)) },
        { geometry: tube(0.05, 0.06, 0.05), color: skin, matrix: at(0, 0.5, 0) },
    ];
    const tops: Record<string, Piece[]> = {
        tshirt: [],
        shirt: [...mirrored(side => [{ geometry: softBox(0.07, 0.04, 0.03), color: WHITE, matrix: at(side * 0.045, 0.49, 0.1, turn(0.2, 0, side * 0.5)) }]), ...[0.44, 0.38, 0.32].map(y => ({ geometry: sphere(0.012), color: WHITE, matrix: at(0, y, 0.122) }))],
        hoodie: [{ geometry: sphere(0.15), color: top, matrix: at(0, 0.5, -0.11, undefined, stretch(1.1, 0.8, 0.7)) }, { geometry: softBox(0.16, 0.07, 0.02), color: top, matrix: at(0, 0.3, 0.122) }, ...mirrored(side => [{ geometry: capsule(0.008, 0.07), color: WHITE, matrix: at(side * 0.035, 0.44, 0.125) }])],
        cardigan: [{ geometry: softBox(0.07, 0.24, 0.02), color: WHITE, matrix: at(0, 0.38, 0.115) }, ...[0.42, 0.34].map(y => ({ geometry: sphere(0.011), color: DARK, matrix: at(0.045, y, 0.125) }))],
        vest: [{ geometry: capsule(0.15, 0.1), color: top, matrix: at(0, 0.37, 0, undefined, stretch(1.02, 1, 0.86)) }, { geometry: softBox(0.05, 0.14, 0.02), color: WHITE, matrix: at(0, 0.42, 0.122) }],
        suit: [{ geometry: softBox(0.06, 0.16, 0.02), color: WHITE, matrix: at(0, 0.42, 0.116) }, ...mirrored(side => [{ geometry: softBox(0.045, 0.16, 0.02), color: top, matrix: at(side * 0.05, 0.42, 0.122, turn(0, 0, side * -0.28)) }])],
        sweater: [{ geometry: ring(0.065, 0.022), color: top, matrix: at(0, 0.5, 0, turn(Math.PI / 2)) }, { geometry: ring(0.14, 0.014), color: top, matrix: at(0, 0.27, 0, turn(Math.PI / 2), stretch(1, 0.84, 1)) }],
    };
    const arm = (side: 1 | -1): Piece[] => [
        { geometry: capsule(0.045, 0.13), color: sleeve, matrix: at(side * 0.19, 0.37, sitting ? 0.04 : 0, turn(sitting ? -0.5 : 0, 0, side * 0.22)) },
        ...(shortSleeve ? [{ geometry: capsule(0.04, 0.06), color: skin, matrix: at(side * 0.205, 0.32, sitting ? 0.07 : 0, turn(sitting ? -0.5 : 0, 0, side * 0.22)) }] : []),
        { geometry: sphere(0.045), color: skin, matrix: at(side * 0.215, 0.26, sitting ? 0.1 : 0) },
    ];
    const accessories: Record<string, Piece[]> = {
        none: [],
        badge: [{ geometry: ring(0.075, 0.006), color: '#3b5fb8', matrix: at(0, 0.47, 0.03, turn(Math.PI / 2.6)) }, { geometry: softBox(0.06, 0.08, 0.012), color: WHITE, matrix: at(0, 0.36, 0.128) }, { geometry: softBox(0.04, 0.02, 0.014), color: '#3b5fb8', matrix: at(0, 0.385, 0.129) }],
        tie: [{ geometry: softBox(0.035, 0.03, 0.02), color: '#c0392b', matrix: at(0, 0.475, 0.115) }, { geometry: softBox(0.04, 0.13, 0.015), color: '#c0392b', matrix: at(0, 0.4, 0.128) }],
        scarf: [{ geometry: ring(0.085, 0.04), color: '#d95c4f', matrix: at(0, 0.5, 0, turn(Math.PI / 2)) }, { geometry: softBox(0.07, 0.16, 0.03), color: '#d95c4f', matrix: at(0.06, 0.4, 0.12) }],
        backpack: [{ geometry: softBox(0.22, 0.24, 0.1), color: '#f0934a', matrix: at(0, 0.38, -0.15) }, { geometry: softBox(0.14, 0.08, 0.03), color: '#d97a34', matrix: at(0, 0.33, -0.2) }, ...mirrored(side => [{ geometry: softBox(0.03, 0.2, 0.26), color: '#d97a34', matrix: at(side * 0.1, 0.42, -0.02) }])],
        bag: [{ geometry: softBox(0.07, 0.14, 0.18), color: '#7a5a40', matrix: at(0.2, 0.24, 0.02) }, { geometry: softBox(0.02, 0.36, 0.02), color: '#7a5a40', matrix: at(0.05, 0.4, 0.11, turn(0, 0, 0.62)) }],
        apron: [{ geometry: softBox(0.22, 0.26, 0.015), color: '#f6e7c8', matrix: at(0, 0.33, 0.128) }, { geometry: softBox(0.1, 0.07, 0.018), color: '#ecd6a8', matrix: at(0, 0.3, 0.13) }],
    };

    return mergePieces([
        ...mirrored(leg), ...skirtPieces, ...body, ...(tops[avatar.top] || []), ...mirrored(arm), ...(accessories[avatar.accessory] || []),
        { geometry: sphere(HEAD_R), color: skin, matrix: at(0, HEAD_Y, 0, undefined, stretch(1, 0.94, 0.96)) },
        ...mirrored(side => [{ geometry: sphere(0.04), color: skin, matrix: at(side * HEAD_R * 0.98, HEAD_Y - 0.01, 0) }]),
        ...facePieces(avatar), ...hairPieces(avatar.hairStyle, hair, avatar.hat), ...hatPieces(avatar.hat, hatColor),
    ]);
}
