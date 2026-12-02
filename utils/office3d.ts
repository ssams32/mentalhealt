import { LayoutObject, footprintOf, furnitureKind, levelOf } from './officeScene';

/** Catalogue heights are in picture pixels; one room cell is one unit, so this turns a height into room units. */
export const HEIGHT_SCALE = 1 / 28;

const SEAT_GROUP = '의자·소파';
const SEAT_HEIGHT = 14;
const STAND_DISTANCE = 0.6;
const WALL_GAP = 0.3;
const FRONT_BY_QUARTER: Array<[number, number]> = [[0, 1], [-1, 0], [0, -1], [1, 0]];

export interface SeatSpot { x: number; y: number; height: number; facing: number; sitting: boolean }

/**
 * Where the owner of a seat is shown: on a chair placed in front of the piece if there is one,
 * otherwise standing just in front of it, in both cases facing the piece. Positions are in cells.
 */
export function seatSpot(object: LayoutObject, objects: LayoutObject[], gridWidth: number, gridDepth: number): SeatSpot {
    const size = footprintOf(object);
    const [dx, dy] = FRONT_BY_QUARTER[(((object.rotation / 90) % 4) + 4) % 4];
    const centre = { x: object.x + size.width / 2, y: object.y + size.depth / 2 };
    const facing = (object.rotation + 180) % 360;
    const front = { x0: object.x + dx * size.width, y0: object.y + dy * size.depth, x1: object.x + size.width + dx * size.width, y1: object.y + size.depth + dy * size.depth };
    const chair = objects.find(other => {
        if (other.id === object.id || levelOf(other) !== 'floor' || furnitureKind(other.kind).group !== SEAT_GROUP) return false;
        const seat = footprintOf(other);
        return other.x < front.x1 && other.x + seat.width > front.x0 && other.y < front.y1 && other.y + seat.depth > front.y0;
    });
    if (chair) {
        const seat = footprintOf(chair);
        return { x: chair.x + seat.width / 2, y: chair.y + seat.depth / 2, height: SEAT_HEIGHT * HEIGHT_SCALE, facing, sitting: true };
    }
    const clamp = (value: number, limit: number) => Math.min(limit - WALL_GAP, Math.max(WALL_GAP, value));
    return {
        x: clamp(centre.x + dx * (size.width / 2 + STAND_DISTANCE), gridWidth),
        y: clamp(centre.y + dy * (size.depth / 2 + STAND_DISTANCE), gridDepth),
        height: 0, facing, sitting: false,
    };
}
