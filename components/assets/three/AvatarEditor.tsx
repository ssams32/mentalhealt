import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Shuffle, X } from 'lucide-react';
import { AVATAR_PARTS, AVATAR_PRESETS, Avatar, AvatarOption, AvatarPart, avatarFromSeed } from '../../../utils/avatar';
import { avatarGeometry } from './avatarMesh';
import { sharedMaterial } from './meshParts';

const AvatarPreview: React.FC<{ avatar: Avatar }> = ({ avatar }) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const figure = useRef<THREE.Mesh | null>(null);

    useEffect(() => {
        const host = hostRef.current as HTMLDivElement;
        let renderer: THREE.WebGLRenderer;
        try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); } catch { return undefined; }
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.setSize(host.clientWidth, host.clientHeight);
        renderer.domElement.setAttribute('aria-label', '캐릭터 미리보기');
        renderer.domElement.setAttribute('role', 'img');
        host.appendChild(renderer.domElement);
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(30, host.clientWidth / host.clientHeight, 0.1, 50);
        camera.position.set(1.1, 1.0, 2.9);
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.target.set(0, 0.52, 0);
        controls.enablePan = false;
        controls.enableZoom = false;
        controls.autoRotate = true;
        controls.autoRotateSpeed = 2.2;
        controls.maxPolarAngle = Math.PI / 2;
        scene.add(new THREE.HemisphereLight('#ffffff', '#d9cdb8', 1.3));
        const sun = new THREE.DirectionalLight('#fff4e0', 1.9);
        sun.position.set(2, 4, 3);
        scene.add(sun);
        const ground = new THREE.Mesh(new THREE.CircleGeometry(0.6, 40), new THREE.MeshStandardMaterial({ color: '#e9dcc5', roughness: 1 }));
        ground.rotation.x = -Math.PI / 2;
        scene.add(ground);
        const mesh = new THREE.Mesh(new THREE.BufferGeometry(), sharedMaterial);
        scene.add(mesh);
        figure.current = mesh;
        let frame = 0;
        const loop = () => { frame = requestAnimationFrame(loop); controls.update(); renderer.render(scene, camera); };
        loop();
        return () => {
            cancelAnimationFrame(frame);
            controls.dispose();
            ground.geometry.dispose();
            (ground.material as THREE.Material).dispose();
            renderer.dispose();
            host.replaceChildren();
            figure.current = null;
        };
    }, []);

    useEffect(() => { if (figure.current) figure.current.geometry = avatarGeometry(avatar); }, [avatar]);

    return <div ref={hostRef} className="w-full h-80 rounded-2xl" style={{ background: 'linear-gradient(180deg,#dfe9fb 0%,#f8fafc 75%)' }} />;
};

interface AvatarEditorProps {
    initial: Avatar;
    seed: string;
    onSave: (avatar: Avatar) => Promise<void>;
    onClose: () => void;
}

const AvatarEditor: React.FC<AvatarEditorProps> = ({ initial, seed, onSave, onClose }) => {
    const [avatar, setAvatar] = useState(initial);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [shuffles, setShuffles] = useState(0);
    const parts = Object.keys(AVATAR_PARTS) as AvatarPart[];

    const save = async () => {
        setSaving(true);
        setError('');
        try { await onSave(avatar); } catch (e: any) { setError(e.message || '저장하지 못했습니다.'); setSaving(false); }
    };
    const shuffle = () => { setAvatar(avatarFromSeed(`${seed}-${shuffles + 1}-${Date.now()}`)); setShuffles(shuffles + 1); };

    return (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 overflow-y-auto p-4 md:p-8" role="dialog" aria-label="내 캐릭터 꾸미기">
            <div className="bg-white rounded-3xl shadow-2xl max-w-4xl mx-auto p-5">
                <div className="flex items-center gap-2 mb-3">
                    <h2 className="text-lg font-black text-slate-900">내 캐릭터 꾸미기</h2>
                    <div className="ml-auto flex gap-2">
                        <button onClick={shuffle} className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm font-bold flex items-center gap-1"><Shuffle size={14} />무작위</button>
                        <button onClick={save} disabled={saving} className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-black disabled:opacity-40">{saving ? '저장 중...' : '저장'}</button>
                        <button onClick={onClose} aria-label="닫기" className="px-3 py-2 rounded-xl bg-slate-100 text-slate-500"><X size={16} /></button>
                    </div>
                </div>
                {error && <p className="text-sm text-red-600 mb-2" role="alert">{error}</p>}
                <div className="grid grid-cols-1 md:grid-cols-[18rem_minmax(0,1fr)] gap-4">
                    <div className="space-y-2">
                        <AvatarPreview avatar={avatar} />
                        <div className="flex flex-wrap gap-1.5" aria-label="기본 모양">
                            {AVATAR_PRESETS.map(preset => (
                                <button key={preset.name} onClick={() => setAvatar(preset.avatar)} className="px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold">{preset.name}</button>
                            ))}
                        </div>
                    </div>
                    <div className="space-y-3 max-h-[70vh] overflow-y-auto pr-1">
                        {parts.map(part => (
                            <div key={part} role="group" aria-label={AVATAR_PARTS[part].name}>
                                <p className="text-xs font-black text-slate-500 mb-1">{AVATAR_PARTS[part].name}</p>
                                <div className="flex flex-wrap gap-1.5">
                                    {(AVATAR_PARTS[part].options as AvatarOption[]).map(option => {
                                        const chosen = avatar[part] === option.id;
                                        return option.color ? (
                                            <button key={option.id} onClick={() => setAvatar({ ...avatar, [part]: option.id })} aria-pressed={chosen} title={option.name} aria-label={option.name}
                                                className={`w-8 h-8 rounded-full border-2 ${chosen ? 'border-indigo-600 ring-2 ring-indigo-200' : 'border-slate-200'}`} style={{ background: option.color }} />
                                        ) : (
                                            <button key={option.id} onClick={() => setAvatar({ ...avatar, [part]: option.id })} aria-pressed={chosen}
                                                className={`px-2.5 py-1.5 rounded-xl text-xs font-bold ${chosen ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700'}`}>{option.name}</button>
                                        );
                                    })}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default AvatarEditor;
