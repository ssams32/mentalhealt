import React from 'react';
import { LayoutObject, ScenePart, WALL_HEIGHT, elevationOf, facesOf, footprintOf, furnitureKind, sceneOf } from '../../utils/officeScene';

export type Project = (x: number, y: number, z?: number) => { sx: number; sy: number };
export type Scene = ReturnType<typeof sceneOf>;
export interface Grid { width: number; depth: number; }

export const points = (corners: Array<{ sx: number; sy: number }>) => corners.map(c => `${c.sx},${c.sy}`).join(' ');

export const footprintPoints = (object: LayoutObject, project: Project) => {
    const size = footprintOf(object);
    return points([project(object.x, object.y), project(object.x + size.width, object.y), project(object.x + size.width, object.y + size.depth), project(object.x, object.y + size.depth)]);
};

export const topOf = (object: LayoutObject, objects: LayoutObject[], project: Project) => {
    const size = footprintOf(object);
    return project(object.x + size.width / 2, object.y + size.depth / 2, elevationOf(object, objects) + furnitureKind(object.kind).height);
};

export const PartFaces: React.FC<{ part: ScenePart; project: Project }> = ({ part, project }) => (
    <g stroke="#0f172a" strokeOpacity={0.28} strokeWidth={0.5} strokeLinejoin="round">
        {facesOf(part, project).map((face, index) => <polygon key={index} points={face.points} fill={face.fill} />)}
    </g>
);

export const RoomShell: React.FC<{ scene: Scene; grid: Grid }> = ({ scene, grid }) => {
    const windowFrom = Math.max(0.5, grid.width / 2 - 1.2);
    const doorFrom = Math.max(0.3, grid.depth - 2.4);
    return (
        <>
            <polygon points={points([scene.project(0, 0), scene.project(0, grid.depth), scene.project(0, grid.depth, WALL_HEIGHT), scene.project(0, 0, WALL_HEIGHT)])} fill="#d9e2f1" stroke="#b9c6dc" />
            <polygon points={points([scene.project(0, 0), scene.project(grid.width, 0), scene.project(grid.width, 0, WALL_HEIGHT), scene.project(0, 0, WALL_HEIGHT)])} fill="#e8eef8" stroke="#b9c6dc" />
            <polygon points={points([scene.project(0, 0), scene.project(0, grid.depth), scene.project(0, grid.depth, 6), scene.project(0, 0, 6)])} fill="#b9c6dc" />
            <polygon points={points([scene.project(0, 0), scene.project(grid.width, 0), scene.project(grid.width, 0, 6), scene.project(0, 0, 6)])} fill="#c9d4e6" />
            <polygon points={points([scene.project(windowFrom, 0, 30), scene.project(windowFrom + 2.4, 0, 30), scene.project(windowFrom + 2.4, 0, 68), scene.project(windowFrom, 0, 68)])} fill="#bfe3fb" stroke="#ffffff" strokeWidth={3} />
            <line x1={scene.project(windowFrom + 1.2, 0, 30).sx} y1={scene.project(windowFrom + 1.2, 0, 30).sy} x2={scene.project(windowFrom + 1.2, 0, 68).sx} y2={scene.project(windowFrom + 1.2, 0, 68).sy} stroke="#ffffff" strokeWidth={2} />
            <polygon points={points([scene.project(0, doorFrom, 0), scene.project(0, doorFrom + 1.4, 0), scene.project(0, doorFrom + 1.4, 64), scene.project(0, doorFrom, 64)])} fill="#b98a5a" stroke="#8b6a44" strokeWidth={2} />
            <circle cx={scene.project(0, doorFrom + 0.25, 30).sx} cy={scene.project(0, doorFrom + 0.25, 30).sy} r={2.5} fill="#f5d48a" />
            <polygon points={points([scene.project(0, 0), scene.project(grid.width, 0), scene.project(grid.width, grid.depth), scene.project(0, grid.depth)])} fill="#f3ead9" stroke="#cdbfa6" />
            {Array.from({ length: grid.width * grid.depth }, (_, i) => {
                const [x, y] = [i % grid.width, Math.floor(i / grid.width)];
                return (x + y) % 2 === 0 ? null : <polygon key={i} points={points([scene.project(x, y), scene.project(x + 1, y), scene.project(x + 1, y + 1), scene.project(x, y + 1)])} fill="#eadfc9" />;
            })}
        </>
    );
};

export const SpotArrow: React.FC<{ at: { sx: number; sy: number }; size?: number }> = ({ at, size = 1 }) => (
    <g style={{ pointerEvents: 'none' }} aria-label="찾은 자리 표시">
        <animateTransform attributeName="transform" type="translate" values="0 0; 0 -8; 0 0" dur="0.8s" repeatCount="indefinite" />
        <polygon points={`${at.sx - 9 * size},${at.sy - 24 - 16 * size} ${at.sx + 9 * size},${at.sy - 24 - 16 * size} ${at.sx},${at.sy - 24}`} fill="#ea580c" stroke="#ffffff" strokeWidth={2} />
    </g>
);
