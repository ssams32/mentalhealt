import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { LayoutObject, WALL_HEIGHT, elevationOf, footprintOf, furnitureKind } from '../../../utils/officeScene';
import { Avatar } from '../../../utils/avatar';
import { HEIGHT_SCALE, seatSpot } from '../../../utils/office3d';
import { kindGeometry } from './furnitureMesh';
import { avatarGeometry } from './avatarMesh';
import { sharedMaterial } from './meshParts';

export interface SeatedPerson { objectId: string; userId: string; name: string; avatar: Avatar }

interface OfficeView3DProps {
    grid: { width: number; depth: number };
    objects: LayoutObject[];
    people: SeatedPerson[];
    labels: Array<{ objectId: string; text: string }>;
    selectedId: string | null;
    foundId: string | null;
    editing: boolean;
    onSelect: (id: string) => void;
    onMove: (id: string, x: number, y: number) => void;
    onUnsupported: () => void;
}

const AVATAR_SCALE = 1.45;
const SITTING_DROP = 0.2;
const WALL = WALL_HEIGHT * HEIGHT_SCALE;
const WALL_THICKNESS = 0.12;
const FLOOR_COLORS = ['#f3ead9', '#e9dcc5'];
const quarterTurn = (degrees: number) => -THREE.MathUtils.degToRad(degrees);

function floorTexture(width: number, depth: number): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = depth;
    const context = canvas.getContext('2d') as CanvasRenderingContext2D;
    for (let x = 0; x < width; x += 1) {
        for (let y = 0; y < depth; y += 1) {
            context.fillStyle = FLOOR_COLORS[(x + y) % 2];
            context.fillRect(x, y, 1, 1);
        }
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.magFilter = THREE.NearestFilter;
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}

function buildRoom(width: number, depth: number): THREE.Group {
    const room = new THREE.Group();
    const plain = (color: string, options: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.9, ...options });
    const add = (geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, wall?: 'back' | 'side') => {
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.set(x, y, z);
        mesh.receiveShadow = !wall;
        mesh.userData.wall = wall;
        room.add(mesh);
        return mesh;
    };
    const floor = add(new THREE.PlaneGeometry(width, depth), new THREE.MeshStandardMaterial({ map: floorTexture(width, depth), roughness: 0.95 }), width / 2, 0, depth / 2);
    floor.rotation.x = -Math.PI / 2;
    add(new THREE.BoxGeometry(width + WALL_THICKNESS, 0.2, depth + WALL_THICKNESS), plain('#c9b99c'), width / 2 - WALL_THICKNESS / 2, -0.101, depth / 2 - WALL_THICKNESS / 2);
    add(new THREE.BoxGeometry(width + WALL_THICKNESS, WALL, WALL_THICKNESS), plain('#eef3fb'), width / 2 - WALL_THICKNESS / 2, WALL / 2, -WALL_THICKNESS / 2, 'back');
    add(new THREE.BoxGeometry(WALL_THICKNESS, WALL, depth), plain('#e3eaf6'), -WALL_THICKNESS / 2, WALL / 2, depth / 2, 'side');
    add(new THREE.BoxGeometry(width, 0.18, 0.03), plain('#b9c6dc'), width / 2, 0.09, 0.015, 'back');
    add(new THREE.BoxGeometry(0.03, 0.18, depth), plain('#b9c6dc'), 0.015, 0.09, depth / 2, 'side');
    const windowFrom = Math.max(0.5, width / 2 - 1.2);
    add(new THREE.BoxGeometry(2.5, 1.45, 0.04), plain('#ffffff'), windowFrom + 1.2, 1.75, 0.02, 'back');
    add(new THREE.BoxGeometry(1.1, 1.25, 0.05), plain('#bfe3fb', { emissive: '#8fd0f5', emissiveIntensity: 0.35 }), windowFrom + 0.62, 1.75, 0.025, 'back');
    add(new THREE.BoxGeometry(1.1, 1.25, 0.05), plain('#bfe3fb', { emissive: '#8fd0f5', emissiveIntensity: 0.35 }), windowFrom + 1.78, 1.75, 0.025, 'back');
    const doorFrom = Math.max(0.3, depth - 2.4);
    add(new THREE.BoxGeometry(0.05, 2.3, 1.4), plain('#b98a5a'), 0.025, 1.15, doorFrom + 0.7, 'side');
    add(new THREE.SphereGeometry(0.06, 12, 8), plain('#f5d48a', { metalness: 0.4 }), 0.08, 1.1, doorFrom + 0.25, 'side');
    return room;
}

function disposeGroup(group: THREE.Object3D) {
    group.traverse(child => {
        const mesh = child as THREE.Mesh;
        if (!mesh.isMesh || mesh.userData.sharedGeometry) return;
        mesh.geometry.dispose();
        const material = mesh.material as THREE.MeshStandardMaterial;
        if (material !== sharedMaterial) { material.map?.dispose(); material.dispose(); }
    });
}

function tag(text: string, kind: 'place' | 'person'): CSS2DObject {
    const element = document.createElement('div');
    element.textContent = text;
    element.style.cssText = kind === 'person'
        ? 'padding:1px 7px;border-radius:999px;background:#1e293b;color:#fff;font:700 11px sans-serif;white-space:nowrap;pointer-events:none'
        : 'padding:1px 6px;border-radius:8px;background:rgba(255,255,255,.88);color:#1e293b;font:700 11px sans-serif;white-space:nowrap;pointer-events:none;box-shadow:0 1px 3px rgba(15,23,42,.2)';
    return new CSS2DObject(element);
}

const OfficeView3D: React.FC<OfficeView3DProps> = (props) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const latest = useRef(props);
    latest.current = props;
    const stage = useRef<{
        scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls; sun: THREE.DirectionalLight;
        room: THREE.Group; furniture: THREE.Group; crowd: THREE.Group; marks: THREE.Group;
    } | null>(null);

    useEffect(() => {
        const host = hostRef.current as HTMLDivElement;
        let renderer: THREE.WebGLRenderer;
        try {
            renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        } catch {
            latest.current.onUnsupported();
            return undefined;
        }
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
        renderer.domElement.setAttribute('aria-label', '사무실 3D 배치도');
        renderer.domElement.setAttribute('role', 'img');
        host.appendChild(renderer.domElement);
        const labelRenderer = new CSS2DRenderer();
        labelRenderer.domElement.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden';
        host.appendChild(labelRenderer.domElement);

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 400);
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.maxPolarAngle = Math.PI / 2.15;
        controls.minDistance = 4;
        controls.maxDistance = 90;
        scene.add(new THREE.HemisphereLight('#ffffff', '#d8ccb6', 1.35));
        const sun = new THREE.DirectionalLight('#fff4e0', 2.0);
        sun.castShadow = true;
        sun.shadow.mapSize.set(2048, 2048);
        sun.shadow.bias = -0.0005;
        sun.shadow.normalBias = 0.02;
        scene.add(sun, sun.target);
        const [room, furniture, crowd, marks] = [new THREE.Group(), new THREE.Group(), new THREE.Group(), new THREE.Group()];
        scene.add(room, furniture, crowd, marks);
        stage.current = { scene, camera, controls, sun, room, furniture, crowd, marks };

        let sizing = 0;
        const resize = () => {
            const [width, height] = [host.clientWidth, host.clientHeight];
            if (!width || !height) return;
            renderer.setSize(width, height, false);
            labelRenderer.setSize(width, height);
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
        };
        const observer = new ResizeObserver(() => { cancelAnimationFrame(sizing); sizing = requestAnimationFrame(resize); });
        observer.observe(host);
        resize();

        const pointer = new THREE.Vector2();
        const raycaster = new THREE.Raycaster();
        const ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
        let drag: { id: string; startX: number; startY: number; grabX: number; grabZ: number } | null = null;
        const aim = (event: PointerEvent) => {
            const rect = renderer.domElement.getBoundingClientRect();
            pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
            raycaster.setFromCamera(pointer, camera);
        };
        const groundPoint = () => raycaster.ray.intersectPlane(ground, new THREE.Vector3());
        const onDown = (event: PointerEvent) => {
            aim(event);
            const hit = raycaster.intersectObjects(furniture.children, false)[0];
            if (!hit) return;
            const id = hit.object.userData.objectId as string;
            latest.current.onSelect(id);
            const object = latest.current.objects.find(o => o.id === id);
            const point = groundPoint();
            if (!latest.current.editing || !object || !point) return;
            drag = { id, startX: object.x, startY: object.y, grabX: point.x, grabZ: point.z };
            controls.enabled = false;
            renderer.domElement.setPointerCapture(event.pointerId);
        };
        const onMove = (event: PointerEvent) => {
            if (!drag) return;
            aim(event);
            const point = groundPoint();
            if (point) latest.current.onMove(drag.id, drag.startX + Math.round(point.x - drag.grabX), drag.startY + Math.round(point.z - drag.grabZ));
        };
        const onUp = () => { drag = null; controls.enabled = true; };
        renderer.domElement.addEventListener('pointerdown', onDown);
        renderer.domElement.addEventListener('pointermove', onMove);
        renderer.domElement.addEventListener('pointerup', onUp);
        renderer.domElement.addEventListener('pointercancel', onUp);

        const clock = new THREE.Clock();
        let frame = 0;
        const loop = () => {
            frame = requestAnimationFrame(loop);
            const time = clock.getElapsedTime();
            crowd.children.forEach((person, index) => { person.position.y = person.userData.baseY + Math.sin(time * 2 + index) * 0.015; });
            marks.children.forEach(mark => {
                if (mark.userData.bounce) mark.position.y = mark.userData.baseY + Math.abs(Math.sin(time * 3.5)) * 0.35;
                if (mark.userData.pulse) ((mark as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.35 + Math.abs(Math.sin(time * 3)) * 0.45;
            });
            controls.update();
            room.children[0]?.children.forEach(part => {
                if (part.userData.wall) part.visible = part.userData.wall === 'back' ? camera.position.z > 0 : camera.position.x > 0;
            });
            renderer.render(scene, camera);
            labelRenderer.render(scene, camera);
        };
        loop();

        return () => {
            cancelAnimationFrame(frame);
            cancelAnimationFrame(sizing);
            observer.disconnect();
            controls.dispose();
            [room, furniture, crowd, marks].forEach(disposeGroup);
            renderer.dispose();
            host.replaceChildren();
            stage.current = null;
        };
    }, []);

    useEffect(() => {
        const current = stage.current;
        if (!current) return;
        const { width, depth } = props.grid;
        disposeGroup(current.room);
        current.room.clear();
        current.room.add(buildRoom(width, depth));
        const reach = Math.max(width, depth);
        current.controls.target.set(width / 2, 0.6, depth / 2);
        const away = reach * 0.95 * Math.max(1, 1.5 / current.camera.aspect);
        current.camera.position.set(width / 2 + away, away, depth / 2 + away);
        current.sun.position.set(width / 2 + reach * 0.7, reach * 1.5, depth / 2 + reach * 1.1);
        current.sun.target.position.set(width / 2, 0, depth / 2);
        Object.assign(current.sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.5, far: reach * 4 });
        current.sun.shadow.camera.updateProjectionMatrix();
    }, [props.grid.width, props.grid.depth]);

    useEffect(() => {
        const current = stage.current;
        if (!current) return;
        const { objects, people, labels, selectedId, foundId, grid } = props;
        current.furniture.children.forEach(child => child.clear());
        current.furniture.clear();
        for (const object of objects) {
            const kind = furnitureKind(object.kind);
            const size = footprintOf(object);
            const mesh = new THREE.Mesh(kindGeometry(kind), sharedMaterial);
            mesh.userData = { objectId: object.id, sharedGeometry: true };
            mesh.position.set(object.x + size.width / 2, elevationOf(object, objects) * HEIGHT_SCALE, object.y + size.depth / 2);
            mesh.rotation.y = quarterTurn(object.rotation);
            mesh.scale.set(object.width / kind.width, 1, object.depth / kind.depth);
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            const label = labels.find(item => item.objectId === object.id);
            if (label) {
                const text = tag(label.text, 'place');
                text.position.set(0, kind.height * HEIGHT_SCALE + 0.3, 0);
                mesh.add(text);
            }
            current.furniture.add(mesh);
        }

        disposeGroup(current.crowd);
        current.crowd.children.forEach(child => child.clear());
        current.crowd.clear();
        for (const person of people) {
            const seat = objects.find(object => object.id === person.objectId);
            if (!seat) continue;
            const spot = seatSpot(seat, objects, grid.width, grid.depth);
            const mesh = new THREE.Mesh(avatarGeometry(person.avatar, spot.sitting), sharedMaterial);
            mesh.scale.setScalar(AVATAR_SCALE);
            mesh.userData.sharedGeometry = true;
            mesh.userData.baseY = spot.sitting ? spot.height - SITTING_DROP * AVATAR_SCALE : 0;
            mesh.position.set(spot.x, mesh.userData.baseY, spot.y);
            mesh.rotation.y = quarterTurn(spot.facing);
            mesh.castShadow = true;
            const name = tag(person.name, 'person');
            name.position.set(0, 1.12, 0);
            mesh.add(name);
            current.crowd.add(mesh);
        }

        disposeGroup(current.marks);
        current.marks.clear();
        const outline = (id: string | null, color: string, pulse: boolean) => {
            const object = objects.find(item => item.id === id);
            if (!object) return null;
            const size = footprintOf(object);
            const plate = new THREE.Mesh(new THREE.PlaneGeometry(size.width + 0.16, size.depth + 0.16), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.6, depthWrite: false }));
            plate.rotation.x = -Math.PI / 2;
            plate.position.set(object.x + size.width / 2, 0.012, object.y + size.depth / 2);
            plate.userData.pulse = pulse;
            current.marks.add(plate);
            return object;
        };
        if (selectedId !== foundId) outline(selectedId, '#f59e0b', false);
        const found = outline(foundId, '#ea580c', true);
        if (found) {
            const size = footprintOf(found);
            const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.5, 16), new THREE.MeshBasicMaterial({ color: '#ea580c' }));
            arrow.rotation.x = Math.PI;
            arrow.userData = { bounce: true, baseY: (elevationOf(found, objects) + furnitureKind(found.kind).height) * HEIGHT_SCALE + 0.75 };
            arrow.position.set(found.x + size.width / 2, arrow.userData.baseY, found.y + size.depth / 2);
            current.marks.add(arrow);
        }
    }, [props.objects, props.people, props.labels, props.selectedId, props.foundId, props.grid.width, props.grid.depth]);

    return <div ref={hostRef} className="relative w-full rounded-2xl border border-slate-200 overflow-hidden" style={{ aspectRatio: '16 / 10', maxHeight: props.editing ? '40vh' : '74vh', minHeight: props.editing ? '15rem' : '20rem', background: 'linear-gradient(180deg,#dfe9fb 0%,#f8fafc 70%)', touchAction: 'none', cursor: props.editing ? 'grab' : 'pointer' }} />;
};

export default OfficeView3D;
