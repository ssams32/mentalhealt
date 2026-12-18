import React, { useState, useEffect, useRef, useCallback } from 'react';
import { User } from '../../types';
import { apiClient } from '../../services/apiClient';
import { getOrgShortName, getOrgName } from '../../services/orgConfig';
import { APP_VERSION } from '../../utils/releaseNotes';

export interface LoginScreenProps {
  onLogin: (user: User, options?: { passwordChangeRecommended?: boolean }) => void;
  users?: User[];
}

interface Vec2 {
  x: number;
  y: number;
}

type BezierSegment = readonly [Vec2, Vec2, Vec2, Vec2];

interface NeuralNode {
  ax: number;
  ay: number;
  ox: number;
  oy: number;
  vx: number;
  vy: number;
  z: number;
  phaseX: number;
  phaseY: number;
  freqX: number;
  freqY: number;
  driftAmp: number;
  isAccent: boolean;
  glow: number;
}

interface CursorRipple {
  x: number;
  y: number;
  age: number;
  duration: number;
  maxRadius: number;
  strength: number;
}

interface SignalPulse {
  fromIdx: number;
  toIdx: number;
  progress: number;
  speed: number;
}

const SYSTEM_DESCRIPTION =
  '지역사회 정신건강 의뢰 접수부터 사례 배정·연계까지 하나의 흐름으로 기록합니다.';

const HEAD_PROFILE_SEGMENTS: readonly BezierSegment[] = [
  [
    { x: -0.405, y: 0.94 },
    { x: -0.408, y: 0.72 },
    { x: -0.432, y: 0.5 },
    { x: -0.5, y: 0.36 },
  ],
  [
    { x: -0.5, y: 0.36 },
    { x: -0.578, y: 0.205 },
    { x: -0.728, y: 0.05 },
    { x: -0.728, y: -0.15 },
  ],
  [
    { x: -0.728, y: -0.15 },
    { x: -0.728, y: -0.5 },
    { x: -0.478, y: -0.78 },
    { x: -0.11, y: -0.79 },
  ],
  [
    { x: -0.11, y: -0.79 },
    { x: 0.23, y: -0.8 },
    { x: 0.468, y: -0.6 },
    { x: 0.508, y: -0.31 },
  ],
  [
    { x: 0.508, y: -0.31 },
    { x: 0.523, y: -0.22 },
    { x: 0.495, y: -0.18 },
    { x: 0.505, y: -0.13 },
  ],
  [
    { x: 0.505, y: -0.13 },
    { x: 0.515, y: -0.08 },
    { x: 0.614, y: 0.03 },
    { x: 0.64, y: 0.105 },
  ],
  [
    { x: 0.64, y: 0.105 },
    { x: 0.66, y: 0.152 },
    { x: 0.598, y: 0.195 },
    { x: 0.538, y: 0.202 },
  ],
  [
    { x: 0.538, y: 0.202 },
    { x: 0.536, y: 0.242 },
    { x: 0.58, y: 0.27 },
    { x: 0.573, y: 0.304 },
  ],
  [
    { x: 0.573, y: 0.304 },
    { x: 0.564, y: 0.324 },
    { x: 0.533, y: 0.334 },
    { x: 0.523, y: 0.336 },
  ],
  [
    { x: 0.523, y: 0.336 },
    { x: 0.55, y: 0.344 },
    { x: 0.568, y: 0.376 },
    { x: 0.55, y: 0.412 },
  ],
  [
    { x: 0.55, y: 0.412 },
    { x: 0.528, y: 0.442 },
    { x: 0.503, y: 0.464 },
    { x: 0.522, y: 0.524 },
  ],
  [
    { x: 0.522, y: 0.524 },
    { x: 0.54, y: 0.588 },
    { x: 0.484, y: 0.648 },
    { x: 0.358, y: 0.652 },
  ],
  [
    { x: 0.358, y: 0.652 },
    { x: 0.238, y: 0.656 },
    { x: 0.14, y: 0.648 },
    { x: 0.112, y: 0.72 },
  ],
  [
    { x: 0.112, y: 0.72 },
    { x: 0.09, y: 0.785 },
    { x: 0.114, y: 0.87 },
    { x: 0.138, y: 0.95 },
  ],
];

const ENCEPHALON_OPEN_ARCS: readonly BezierSegment[] = [
  [
    { x: -0.275, y: 0.82 },
    { x: -0.295, y: 0.56 },
    { x: -0.328, y: 0.34 },
    { x: -0.4, y: 0.28 },
  ],
  [
    { x: -0.4, y: 0.28 },
    { x: -0.54, y: 0.22 },
    { x: -0.64, y: 0.06 },
    { x: -0.65, y: -0.14 },
  ],
  [
    { x: -0.65, y: -0.14 },
    { x: -0.66, y: -0.44 },
    { x: -0.44, y: -0.71 },
    { x: -0.11, y: -0.72 },
  ],
  [
    { x: -0.11, y: -0.72 },
    { x: 0.2, y: -0.72 },
    { x: 0.438, y: -0.54 },
    { x: 0.428, y: -0.22 },
  ],
  [
    { x: 0.428, y: -0.22 },
    { x: 0.425, y: -0.12 },
    { x: 0.348, y: -0.08 },
    { x: 0.24, y: -0.06 },
  ],
  [
    { x: 0.24, y: -0.06 },
    { x: 0.22, y: 0.05 },
    { x: 0.1, y: 0.16 },
    { x: -0.06, y: 0.18 },
  ],
  [
    { x: -0.06, y: 0.18 },
    { x: -0.158, y: 0.3 },
    { x: -0.178, y: 0.54 },
    { x: -0.172, y: 0.82 },
  ],
];

const GEOMETRIC_LANDMARKS: Record<string, Vec2> = {
  vertex: { x: -0.11, y: -0.79 },
  bregma: { x: 0.255, y: -0.695 },
  frontal: { x: 0.508, y: -0.31 },
  nasion: { x: 0.505, y: -0.13 },
  temple: { x: 0.185, y: -0.255 },
  zygoma: { x: 0.305, y: 0.065 },
  subnasale: { x: 0.538, y: 0.202 },
  menton: { x: 0.445, y: 0.62 },
  gonion: { x: 0.045, y: 0.495 },
  mastoid: { x: -0.195, y: 0.255 },
  parietal: { x: -0.535, y: -0.575 },
  occiput: { x: -0.728, y: -0.15 },
  inion: { x: -0.5, y: 0.36 },
  cervicalBack: { x: -0.402, y: 0.89 },
  cervicalMid: { x: -0.155, y: 0.85 },
  cervicalFront: { x: 0.132, y: 0.91 },
};

const GEOMETRIC_EDGES: ReadonlyArray<readonly [string, string]> = [
  ['vertex', 'temple'],
  ['bregma', 'temple'],
  ['frontal', 'temple'],
  ['temple', 'zygoma'],
  ['nasion', 'zygoma'],
  ['subnasale', 'zygoma'],
  ['zygoma', 'gonion'],
  ['menton', 'gonion'],
  ['gonion', 'mastoid'],
  ['temple', 'mastoid'],
  ['vertex', 'parietal'],
  ['parietal', 'occiput'],
  ['occiput', 'inion'],
  ['inion', 'mastoid'],
  ['parietal', 'mastoid'],
  ['mastoid', 'cervicalMid'],
  ['inion', 'cervicalBack'],
  ['gonion', 'cervicalFront'],
];

const JOINT_KEYS: readonly string[] = [
  'temple',
  'zygoma',
  'gonion',
  'mastoid',
  'parietal',
  'inion',
];

function evalCubic(seg: BezierSegment, t: number): Vec2 {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x:
      mt2 * mt * seg[0].x +
      3 * mt2 * t * seg[1].x +
      3 * mt * t2 * seg[2].x +
      t2 * t * seg[3].x,
    y:
      mt2 * mt * seg[0].y +
      3 * mt2 * t * seg[1].y +
      3 * mt * t2 * seg[2].y +
      t2 * t * seg[3].y,
  };
}

function buildEncephalonPolygon(): Vec2[] {
  const poly: Vec2[] = [];
  for (const seg of ENCEPHALON_OPEN_ARCS) {
    for (let i = 0; i < 14; i += 1) {
      poly.push(evalCubic(seg, i / 14));
    }
  }
  poly.push({ x: -0.172, y: 0.82 });
  poly.push({ x: -0.275, y: 0.82 });
  return poly;
}

function isPointInPolygon(x: number, y: number, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function createSeededRandom(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function generateNeuralNodes(targetCount: number): NeuralNode[] {
  const rand = createSeededRandom(202604);
  const poly = buildEncephalonPolygon();
  const nodes: NeuralNode[] = [];
  let attempts = 0;

  while (nodes.length < targetCount && attempts < 7000) {
    attempts += 1;
    const nx = -0.66 + rand() * 1.11;
    const ny = -0.73 + rand() * 1.52;
    if (!isPointInPolygon(nx, ny, poly)) continue;

    const minSpacing = targetCount > 65 ? (ny < 0.28 ? 0.083 : 0.098) : 0.112;
    let tooClose = false;
    for (let i = 0; i < nodes.length; i += 1) {
      const dx = nx - nodes[i].ax;
      const dy = ny - nodes[i].ay;
      if (dx * dx + dy * dy < minSpacing * minSpacing) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const tierRoll = rand();
    const z =
      tierRoll < 0.36
        ? 0.24 + rand() * 0.2
        : tierRoll < 0.76
          ? 0.46 + rand() * 0.26
          : 0.74 + rand() * 0.26;

    const isAccent = z > 0.56 ? rand() < 0.26 : rand() < 0.09;

    nodes.push({
      ax: nx,
      ay: ny,
      ox: 0,
      oy: 0,
      vx: 0,
      vy: 0,
      z,
      phaseX: rand() * Math.PI * 2,
      phaseY: rand() * Math.PI * 2,
      freqX: 0.24 + rand() * 0.26,
      freqY: 0.22 + rand() * 0.25,
      driftAmp: 0.012 + rand() * 0.015,
      isAccent,
      glow: 0,
    });
  }

  nodes.sort((a, b) => a.z - b.z);
  return nodes;
}

export function normalizeLoginUsername(rawInput: string): string {
  const normalized = rawInput.trim();
  return normalized.includes('@') ? normalized.split('@')[0].trim() : normalized;
}

const LoginScreen: React.FC<LoginScreenProps> = ({ onLogin }) => {
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [capsLockOn, setCapsLockOn] = useState<boolean>(false);
  const [loginError, setLoginError] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const usernameInputRef = useRef<HTMLInputElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  const handleKeyState = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (typeof e.getModifierState === 'function') {
      setCapsLockOn(e.getModifierState('CapsLock'));
    }
  }, []);

  const handleLogin = async (e: React.FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (loading) return;

    const usernameInput = normalizeLoginUsername(email);

    if (!usernameInput || !password) {
      setLoginError('아이디와 비밀번호를 모두 입력해 주세요.');
      if (!usernameInput) {
        usernameInputRef.current?.focus();
      } else {
        passwordInputRef.current?.focus();
      }
      return;
    }

    setLoading(true);
    setLoginError('');

    try {
      const res = await apiClient.login(usernameInput, password);
      if (res && res.success && res.user) {
        onLogin(res.user, { passwordChangeRecommended: !!res.passwordChangeRecommended });
      } else {
        setLoginError('아이디 또는 비밀번호를 확인해 주세요.');
      }
    } catch (err: any) {
      console.error('[Login Error]:', err);
      const msg =
        err?.message || '로그인 중 오류가 발생했습니다. 아이디 또는 비밀번호를 확인해 주세요.';
      setLoginError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    const reducedMotionQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let prefersReducedMotion = Boolean(reducedMotionQuery?.matches);

    let width = window.innerWidth || 1280;
    let height = window.innerHeight || 800;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);
    let isMobileLayout = width < 768;

    let nodes: NeuralNode[] = generateNeuralNodes(isMobileLayout ? 52 : 84);
    const ripples: CursorRipple[] = [];
    const pulses: SignalPulse[] = [];

    const pointer = {
      x: width * 0.36,
      y: height * 0.5,
      active: false,
      lastRippleX: -999,
      lastRippleY: -999,
      normTargetX: 0,
      normTargetY: 0,
      smoothNormX: 0,
      smoothNormY: 0,
    };

    const resizeCanvas = () => {
      width = window.innerWidth || 1280;
      height = window.innerHeight || 800;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const nextMobile = width < 768;
      if (nextMobile !== isMobileLayout) {
        isMobileLayout = nextMobile;
        nodes = generateNeuralNodes(isMobileLayout ? 52 : 84);
        pulses.length = 0;
      }
    };

    resizeCanvas();

    const spawnRipple = (x: number, y: number, strength = 1) => {
      if (prefersReducedMotion) return;
      if (ripples.length >= 6) {
        ripples.shift();
      }
      ripples.push({
        x,
        y,
        age: 0,
        duration: 1.75,
        maxRadius: 128 + strength * 26,
        strength,
      });
    };

    const onPointerMove = (ev: PointerEvent) => {
      pointer.x = ev.clientX;
      pointer.y = ev.clientY;
      pointer.active = true;

      const stageCenterX = isMobileLayout ? width * 0.5 : width * 0.33;
      const stageCenterY = height * 0.52;
      pointer.normTargetX = Math.max(
        -1,
        Math.min(1, (ev.clientX - stageCenterX) / (width * 0.45))
      );
      pointer.normTargetY = Math.max(
        -1,
        Math.min(1, (ev.clientY - stageCenterY) / (height * 0.45))
      );

      const dx = ev.clientX - pointer.lastRippleX;
      const dy = ev.clientY - pointer.lastRippleY;
      if (dx * dx + dy * dy > 58 * 58) {
        pointer.lastRippleX = ev.clientX;
        pointer.lastRippleY = ev.clientY;
        spawnRipple(ev.clientX, ev.clientY, 0.85);
      }
    };

    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target && typeof target.closest === 'function' && target.closest('.mh-login-card')) {
        return;
      }
      spawnRipple(ev.clientX, ev.clientY, 1.35);
    };

    const onPointerLeave = () => {
      pointer.active = false;
      pointer.normTargetX = 0;
      pointer.normTargetY = 0;
    };

    let animFrameId = 0;
    const nowMs = () =>
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    let lastTimestamp = nowMs();

    const drawScene = (now: number) => {
      const dt = Math.min(0.04, Math.max(0.001, (now - lastTimestamp) / 1000));
      lastTimestamp = now;
      const t = prefersReducedMotion ? 0 : now * 0.001;

      ctx.clearRect(0, 0, width, height);

      const isCompactDesktop = !isMobileLayout && width < 1100;
      const cardOccupiedRight = isMobileLayout
        ? 0
        : isCompactDesktop
          ? 392
          : 472;
      const availableStageWidth = width - cardOccupiedRight;

      const stageCx = isMobileLayout
        ? width * 0.5
        : availableStageWidth * 0.52;
      const stageCy = isMobileLayout
        ? height * 0.49
        : isCompactDesktop
          ? Math.max(height * 0.555, 360)
          : height * 0.53;
      const scale = isMobileLayout
        ? Math.min(width * 0.42, height * 0.31, 235)
        : Math.max(
            158,
            Math.min(
              availableStageWidth * 0.37,
              height * (isCompactDesktop ? 0.305 : 0.34),
              320
            )
          );

      if (prefersReducedMotion) {
        pointer.smoothNormX = 0;
        pointer.smoothNormY = 0;
      } else {
        const easeFactor = 1 - Math.exp(-dt * 3.4);
        pointer.smoothNormX += (pointer.normTargetX - pointer.smoothNormX) * easeFactor;
        pointer.smoothNormY += (pointer.normTargetY - pointer.smoothNormY) * easeFactor;
      }

      const gridStep = isMobileLayout ? 76 : isCompactDesktop ? 84 : 96;
      const visualRightLimit = isMobileLayout ? width : availableStageWidth + 24;
      ctx.strokeStyle = 'rgba(24, 24, 27, 0.055)';
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      for (let gx = 40; gx < visualRightLimit; gx += gridStep) {
        for (let gy = 44; gy < height - 28; gy += gridStep) {
          ctx.moveTo(gx - 3.5, gy);
          ctx.lineTo(gx + 3.5, gy);
          ctx.moveTo(gx, gy - 3.5);
          ctx.lineTo(gx, gy + 3.5);
        }
      }
      ctx.stroke();

      const breath = 1 + 0.022 * Math.sin(t * 0.48);
      const outerRot = t * 0.032;
      const counterRot = -t * 0.02;

      ctx.save();
      ctx.translate(stageCx, stageCy);

      ctx.beginPath();
      ctx.arc(0, -scale * 0.06, scale * 0.88 * breath, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(24, 24, 27, 0.055)';
      ctx.lineWidth = 0.9;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(
        -scale * 0.11 + pointer.smoothNormX * 4,
        -scale * 0.17 + pointer.smoothNormY * 3,
        scale * 0.62 * (1 + 0.012 * Math.cos(t * 0.48)),
        0,
        Math.PI * 2
      );
      ctx.strokeStyle = 'rgba(180, 83, 9, 0.11)';
      ctx.lineWidth = 0.85;
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(-scale * 1.2, -scale * 0.13);
      ctx.lineTo(scale * 1.2, -scale * 0.13);
      ctx.moveTo(-scale * 0.11, -scale * 1.15);
      ctx.lineTo(-scale * 0.11, scale * 1.12);
      ctx.strokeStyle = 'rgba(24, 24, 27, 0.048)';
      ctx.lineWidth = 0.75;
      ctx.stroke();

      const compassR = scale * 1.07;
      ctx.save();
      ctx.rotate(outerRot);

      ctx.beginPath();
      ctx.arc(0, 0, compassR, -0.85, 2.38);
      ctx.strokeStyle = 'rgba(180, 83, 9, 0.19)';
      ctx.lineWidth = 1.15;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, compassR, 2.68, 4.92);
      ctx.strokeStyle = 'rgba(24, 24, 27, 0.09)';
      ctx.lineWidth = 0.85;
      ctx.stroke();

      ctx.beginPath();
      for (let deg = 0; deg < 360; deg += 6) {
        const rad = (deg * Math.PI) / 180;
        const isMajor = deg % 30 === 0;
        const innerTick = compassR - (isMajor ? 7.5 : 3.5);
        const outerTick = compassR + (isMajor ? 3.5 : 0);
        ctx.moveTo(Math.cos(rad) * innerTick, Math.sin(rad) * innerTick);
        ctx.lineTo(Math.cos(rad) * outerTick, Math.sin(rad) * outerTick);
      }
      ctx.strokeStyle = 'rgba(24, 24, 27, 0.085)';
      ctx.lineWidth = 0.7;
      ctx.stroke();

      const cardinalAngles = [-0.85, 2.38];
      for (const ang of cardinalAngles) {
        ctx.beginPath();
        ctx.arc(Math.cos(ang) * compassR, Math.sin(ang) * compassR, 2.4, 0, Math.PI * 2);
        ctx.fillStyle = '#B45309';
        ctx.fill();
      }
      ctx.restore();

      ctx.save();
      ctx.rotate(counterRot);
      ctx.setLineDash([5, 9]);
      ctx.beginPath();
      ctx.arc(0, 0, scale * 0.97, 0.2, Math.PI * 1.65);
      ctx.strokeStyle = 'rgba(24, 24, 27, 0.075)';
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();

      ctx.restore();

      for (let i = ripples.length - 1; i >= 0; i -= 1) {
        const rp = ripples[i];
        rp.age += dt;
        if (rp.age >= rp.duration) {
          ripples.splice(i, 1);
          continue;
        }
        const p = rp.age / rp.duration;
        const eased = 1 - Math.pow(1 - p, 3);
        const currentR = 6 + (rp.maxRadius - 6) * eased;
        const alpha = Math.pow(1 - p, 1.8) * 0.22 * rp.strength;

        ctx.beginPath();
        ctx.arc(rp.x, rp.y, currentR, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(180, 83, 9, ${alpha.toFixed(4)})`;
        ctx.lineWidth = 1.05;
        ctx.stroke();

        if (p < 0.7) {
          ctx.beginPath();
          ctx.arc(rp.x, rp.y, currentR * 0.62, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(39, 39, 42, ${(alpha * 0.45).toFixed(4)})`;
          ctx.lineWidth = 0.65;
          ctx.stroke();
        }
      }

      const headTiltAngle =
        pointer.smoothNormX * 0.022 + pointer.smoothNormY * 0.011;
      const cosTilt = Math.cos(headTiltAngle);
      const sinTilt = Math.sin(headTiltAngle);
      const pivotX = -0.18;
      const pivotY = 0.36;

      const projectHeadPoint = (nx: number, ny: number, parallaxDepth = 1): Vec2 => {
        const dx = nx - pivotX;
        const dy = ny - pivotY;
        const rx = pivotX + dx * cosTilt - dy * sinTilt;
        const ry = pivotY + dx * sinTilt + dy * cosTilt;
        return {
          x: stageCx + rx * scale + pointer.smoothNormX * 8.5 * parallaxDepth,
          y: stageCy + ry * scale + pointer.smoothNormY * 5.5 * parallaxDepth,
        };
      };

      ctx.beginPath();
      for (const [keyA, keyB] of GEOMETRIC_EDGES) {
        const pA = projectHeadPoint(
          GEOMETRIC_LANDMARKS[keyA].x,
          GEOMETRIC_LANDMARKS[keyA].y,
          0.9
        );
        const pB = projectHeadPoint(
          GEOMETRIC_LANDMARKS[keyB].x,
          GEOMETRIC_LANDMARKS[keyB].y,
          0.9
        );
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
      }
      ctx.strokeStyle = 'rgba(24, 24, 27, 0.075)';
      ctx.lineWidth = 0.75;
      ctx.stroke();

      for (const jKey of JOINT_KEYS) {
        const jp = projectHeadPoint(
          GEOMETRIC_LANDMARKS[jKey].x,
          GEOMETRIC_LANDMARKS[jKey].y,
          0.9
        );
        ctx.beginPath();
        ctx.arc(jp.x, jp.y, 2.1, 0, Math.PI * 2);
        ctx.fillStyle = '#F6F6F4';
        ctx.fill();
        ctx.strokeStyle = 'rgba(24, 24, 27, 0.24)';
        ctx.lineWidth = 0.85;
        ctx.stroke();
      }

      ENCEPHALON_OPEN_ARCS.forEach((seg, idx) => {
        const p0 = projectHeadPoint(seg[0].x, seg[0].y, 1.05);
        const p1 = projectHeadPoint(seg[1].x, seg[1].y, 1.05);
        const p2 = projectHeadPoint(seg[2].x, seg[2].y, 1.05);
        const p3 = projectHeadPoint(seg[3].x, seg[3].y, 1.05);
        const isStemEdge = idx === 0 || idx === ENCEPHALON_OPEN_ARCS.length - 1;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
        ctx.strokeStyle = isStemEdge
          ? 'rgba(180, 83, 9, 0.08)'
          : 'rgba(180, 83, 9, 0.15)';
        ctx.lineWidth = 0.85;
        ctx.stroke();
      });

      const cursorRadius = isMobileLayout ? 125 : 165;
      const maxConnectDist = scale * (isMobileLayout ? 0.29 : 0.255);
      const maxConnectDistSq = maxConnectDist * maxConnectDist;

      const screenPositions: Vec2[] = new Array(nodes.length);

      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        const driftX = prefersReducedMotion
          ? 0
          : Math.sin(t * node.freqX + node.phaseX) * node.driftAmp;
        const driftY = prefersReducedMotion
          ? 0
          : Math.cos(t * node.freqY + node.phaseY) * node.driftAmp;

        const basePos = projectHeadPoint(
          node.ax + driftX,
          node.ay + driftY,
          0.85 + node.z * 0.7
        );

        let targetGlow = 0;

        if (!prefersReducedMotion) {
          let fx = -node.ox * 0.032;
          let fy = -node.oy * 0.032;

          const curX = basePos.x + node.ox;
          const curY = basePos.y + node.oy;

          if (pointer.active) {
            const dx = pointer.x - curX;
            const dy = pointer.y - curY;
            const dist = Math.hypot(dx, dy);
            if (dist < cursorRadius && dist > 0.1) {
              const u = 1 - dist / cursorRadius;
              const smoothU = u * u * (3 - 2 * u);
              targetGlow = Math.max(targetGlow, smoothU);

              const dirX = dx / dist;
              const dirY = dy / dist;
              const radialForce =
                dist > 36
                  ? smoothU * 0.42 * (0.5 + node.z * 0.7)
                  : -((36 - dist) / 36) * 0.55;
              fx += dirX * radialForce;
              fy += dirY * radialForce;
            }
          }

          for (let rIdx = 0; rIdx < ripples.length; rIdx += 1) {
            const rp = ripples[rIdx];
            const p = rp.age / rp.duration;
            const eased = 1 - Math.pow(1 - p, 3);
            const waveR = 6 + (rp.maxRadius - 6) * eased;
            const dx = curX - rp.x;
            const dy = curY - rp.y;
            const dist = Math.hypot(dx, dy);
            const band = Math.abs(dist - waveR);
            if (band < 26 && dist > 0.1) {
              const waveFactor = (1 - band / 26) * (1 - p) * rp.strength;
              targetGlow = Math.max(targetGlow, waveFactor * 0.85);
              fx += (dx / dist) * waveFactor * 0.24;
              fy += (dy / dist) * waveFactor * 0.24;
            }
          }

          const stepScale = Math.min(1.6, dt * 60);
          node.vx = (node.vx + fx * stepScale) * Math.pow(0.9, stepScale);
          node.vy = (node.vy + fy * stepScale) * Math.pow(0.9, stepScale);
          node.ox += node.vx * stepScale;
          node.oy += node.vy * stepScale;

          const maxDisp = scale * 0.085;
          const disp = Math.hypot(node.ox, node.oy);
          if (disp > maxDisp) {
            node.ox = (node.ox / disp) * maxDisp;
            node.oy = (node.oy / disp) * maxDisp;
          }
        }

        node.glow += (targetGlow - node.glow) * Math.min(1, dt * 8);

        screenPositions[i] = {
          x: basePos.x + node.ox,
          y: basePos.y + node.oy,
        };
      }

      const activeCandidateEdges: Array<[number, number]> = [];

      for (let i = 0; i < nodes.length; i += 1) {
        const p1 = screenPositions[i];
        const n1 = nodes[i];
        for (let j = i + 1; j < nodes.length; j += 1) {
          const p2 = screenPositions[j];
          const dx = p1.x - p2.x;
          const dy = p1.y - p2.y;
          const distSq = dx * dx + dy * dy;
          if (distSq >= maxConnectDistSq) continue;

          const n2 = nodes[j];
          const dist = Math.sqrt(distSq);
          const proximity = 1 - dist / maxConnectDist;
          const smoothProx = Math.pow(proximity, 1.45);
          const avgDepth = (n1.z + n2.z) * 0.5;
          const glowBoost = Math.max(n1.glow, n2.glow);

          if (proximity > 0.35 && avgDepth > 0.48) {
            activeCandidateEdges.push([i, j]);
          }

          const baseAlpha = smoothProx * (0.07 + 0.28 * avgDepth);
          const finalAlpha = Math.min(0.82, baseAlpha + glowBoost * smoothProx * 0.44);
          const strokeW = 0.42 + avgDepth * 0.85 + glowBoost * 0.55;

          const accentMix =
            n1.isAccent || n2.isAccent
              ? Math.min(1, 0.55 + glowBoost * 0.45)
              : glowBoost * 0.88;

          const r = Math.round(39 + (180 - 39) * accentMix);
          const g = Math.round(39 + (83 - 39) * accentMix);
          const b = Math.round(42 + (9 - 42) * accentMix);

          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${finalAlpha.toFixed(4)})`;
          ctx.lineWidth = strokeW;
          ctx.stroke();
        }
      }

      if (!prefersReducedMotion && activeCandidateEdges.length > 0) {
        if (pulses.length < 4 && Math.random() < dt * 2.2) {
          const pick =
            activeCandidateEdges[
              Math.floor(Math.random() * activeCandidateEdges.length)
            ];
          pulses.push({
            fromIdx: pick[0],
            toIdx: pick[1],
            progress: 0,
            speed: 0.45 + Math.random() * 0.35,
          });
        }

        for (let pIdx = pulses.length - 1; pIdx >= 0; pIdx -= 1) {
          const pulse = pulses[pIdx];
          pulse.progress += dt * pulse.speed;
          if (pulse.progress >= 1) {
            pulses.splice(pIdx, 1);
            continue;
          }
          const a = screenPositions[pulse.fromIdx];
          const b = screenPositions[pulse.toIdx];
          if (!a || !b) continue;
          const distSq = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
          if (distSq > maxConnectDistSq * 1.15) {
            pulses.splice(pIdx, 1);
            continue;
          }
          const u = pulse.progress;
          const easedU = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
          const px = a.x + (b.x - a.x) * easedU;
          const py = a.y + (b.y - a.y) * easedU;
          const fade = Math.sin(u * Math.PI);

          ctx.beginPath();
          ctx.arc(px, py, 2.1, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(180, 83, 9, ${(0.68 * fade).toFixed(4)})`;
          ctx.fill();
        }
      }

      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i];
        const pos = screenPositions[i];
        const radius = 1.25 + node.z * 2.25 + node.glow * 0.9;
        const useAmber = node.isAccent || node.glow > 0.25;

        if ((node.isAccent && node.z > 0.66) || node.glow > 0.3) {
          const ringAlpha = Math.min(0.45, 0.16 + node.glow * 0.32);
          ctx.beginPath();
          ctx.arc(pos.x, pos.y, radius * 2.35, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(180, 83, 9, ${ringAlpha.toFixed(4)})`;
          ctx.lineWidth = 0.85;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
        if (useAmber) {
          const mix = node.isAccent ? 1 : Math.min(1, node.glow * 1.25);
          const r = Math.round(39 + (180 - 39) * mix);
          const g = Math.round(39 + (83 - 39) * mix);
          const b = Math.round(42 + (9 - 42) * mix);
          const alpha = Math.min(0.95, 0.45 + node.z * 0.42 + node.glow * 0.2);
          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(4)})`;
        } else {
          const alpha = 0.22 + node.z * 0.56;
          ctx.fillStyle = `rgba(39, 39, 42, ${alpha.toFixed(4)})`;
        }
        ctx.fill();
      }

      HEAD_PROFILE_SEGMENTS.forEach((seg, idx) => {
        const isLowerNeck = idx === 0 || idx === HEAD_PROFILE_SEGMENTS.length - 1;
        const ip0 = projectHeadPoint(seg[0].x - 0.011, seg[0].y + 0.004, 0.95);
        const ip1 = projectHeadPoint(seg[1].x - 0.011, seg[1].y + 0.004, 0.95);
        const ip2 = projectHeadPoint(seg[2].x - 0.011, seg[2].y + 0.004, 0.95);
        const ip3 = projectHeadPoint(seg[3].x - 0.011, seg[3].y + 0.004, 0.95);

        ctx.beginPath();
        ctx.moveTo(ip0.x, ip0.y);
        ctx.bezierCurveTo(ip1.x, ip1.y, ip2.x, ip2.y, ip3.x, ip3.y);
        ctx.strokeStyle = isLowerNeck
          ? 'rgba(180, 83, 9, 0.09)'
          : 'rgba(180, 83, 9, 0.19)';
        ctx.lineWidth = 0.85;
        ctx.stroke();

        const mp0 = projectHeadPoint(seg[0].x, seg[0].y, 1);
        const mp1 = projectHeadPoint(seg[1].x, seg[1].y, 1);
        const mp2 = projectHeadPoint(seg[2].x, seg[2].y, 1);
        const mp3 = projectHeadPoint(seg[3].x, seg[3].y, 1);

        ctx.beginPath();
        ctx.moveTo(mp0.x, mp0.y);
        ctx.bezierCurveTo(mp1.x, mp1.y, mp2.x, mp2.y, mp3.x, mp3.y);
        ctx.strokeStyle = isLowerNeck
          ? 'rgba(24, 24, 27, 0.42)'
          : 'rgba(24, 24, 27, 0.86)';
        ctx.lineWidth = isLowerNeck ? 1.45 : 1.85;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke();
      });

      if (!prefersReducedMotion && !document.hidden) {
        animFrameId = window.requestAnimationFrame(drawScene);
      }
    };

    const startLoop = () => {
      window.cancelAnimationFrame(animFrameId);
      lastTimestamp = nowMs();
      if (prefersReducedMotion) {
        drawScene(lastTimestamp);
      } else {
        animFrameId = window.requestAnimationFrame(drawScene);
      }
    };

    const onReducedMotionChange = (ev: MediaQueryListEvent) => {
      prefersReducedMotion = ev.matches;
      ripples.length = 0;
      startLoop();
    };

    const onVisibilityChange = () => {
      if (!document.hidden) {
        startLoop();
      } else {
        window.cancelAnimationFrame(animFrameId);
      }
    };

    const onResize = () => {
      resizeCanvas();
      if (prefersReducedMotion) {
        drawScene(nowMs());
      }
    };

    window.addEventListener('resize', onResize);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerleave', onPointerLeave);
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (reducedMotionQuery) {
      if (typeof reducedMotionQuery.addEventListener === 'function') {
        reducedMotionQuery.addEventListener('change', onReducedMotionChange);
      } else if (typeof reducedMotionQuery.addListener === 'function') {
        reducedMotionQuery.addListener(onReducedMotionChange);
      }
    }

    startLoop();

    return () => {
      window.cancelAnimationFrame(animFrameId);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (reducedMotionQuery) {
        if (typeof reducedMotionQuery.removeEventListener === 'function') {
          reducedMotionQuery.removeEventListener('change', onReducedMotionChange);
        } else if (typeof reducedMotionQuery.removeListener === 'function') {
          reducedMotionQuery.removeListener(onReducedMotionChange);
        }
      }
    };
  }, []);

  const shortName = getOrgShortName().trim();
  const fullName = getOrgName().trim();
  const systemTitle = shortName ? `${shortName} 의뢰관리 대장` : '의뢰관리 대장';
  const orgDisplayName = fullName || shortName;
  const versionLabel = `v${APP_VERSION}`;

  return (
    <div className="mh-login-root">
      <style>{`
        .mh-login-root,
        .mh-login-root *,
        .mh-login-root *::before,
        .mh-login-root *::after {
          box-sizing: border-box;
        }

        .mh-login-root {
          position: relative;
          width: 100%;
          min-height: 100vh;
          background-color: #F6F6F4;
          color: #18181B;
          font-family: 'Pretendard Variable', 'Pretendard', -apple-system, BlinkMacSystemFont,
            'Apple SD Gothic Neo', 'Noto Sans KR', 'Malgun Gothic', sans-serif;
          overflow: hidden;
          display: flex;
          align-items: center;
          justify-content: flex-end;
          padding: 40px 64px;
          -webkit-font-smoothing: antialiased;
          -moz-osx-font-smoothing: grayscale;
        }

        .mh-visual-canvas {
          position: fixed;
          inset: 0;
          width: 100%;
          height: 100%;
          display: block;
          z-index: 1;
          pointer-events: none;
        }

        .mh-editorial-brand {
          position: fixed;
          top: 52px;
          left: 60px;
          z-index: 2;
          max-width: 460px;
          pointer-events: none;
          user-select: none;
        }

        .mh-org-eyebrow {
          display: inline-flex;
          align-items: center;
          gap: 9px;
          font-size: 13px;
          font-weight: 600;
          letter-spacing: 0.01em;
          color: #3F3F46;
          margin-bottom: 14px;
        }

        .mh-org-dot {
          width: 7px;
          height: 7px;
          background-color: #B45309;
          flex-shrink: 0;
        }

        .mh-org-divider {
          color: #D4D4CE;
          font-weight: 400;
        }

        .mh-org-code {
          font-size: 11.5px;
          font-weight: 600;
          letter-spacing: 0.08em;
          color: #71717A;
          text-transform: uppercase;
        }

        .mh-system-title {
          margin: 0;
          font-size: 38px;
          font-weight: 700;
          line-height: 1.18;
          letter-spacing: -0.032em;
          color: #18181B;
        }

        .mh-system-desc {
          margin: 12px 0 0 0;
          font-size: 15px;
          font-weight: 400;
          line-height: 1.6;
          letter-spacing: -0.012em;
          color: #52525B;
          word-break: keep-all;
        }

        .mh-editorial-meta {
          position: fixed;
          bottom: 44px;
          left: 60px;
          z-index: 2;
          display: flex;
          align-items: center;
          gap: 16px;
          font-size: 12px;
          color: #71717A;
          letter-spacing: 0.01em;
          pointer-events: none;
          user-select: none;
        }

        .mh-meta-line {
          width: 28px;
          height: 1px;
          background-color: #B45309;
        }

        .mh-login-card {
          position: relative;
          z-index: 3;
          width: 100%;
          max-width: 404px;
          background-color: #FFFFFF;
          border: 1px solid #E2E2DC;
          border-radius: 12px;
          box-shadow: 0 2px 6px rgba(24, 24, 27, 0.03);
          padding: 38px 36px 30px;
        }

        .mh-card-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding-bottom: 22px;
          margin-bottom: 24px;
          border-bottom: 1px solid #F1F1EC;
        }

        .mh-card-org {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
        }

        .mh-emblem-box {
          width: 30px;
          height: 30px;
          border-radius: 7px;
          border: 1px solid #E5E5DF;
          background-color: #FAF9F7;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }

        .mh-card-org-text {
          display: flex;
          flex-direction: column;
          min-width: 0;
        }

        .mh-card-org-name {
          font-size: 13px;
          font-weight: 600;
          color: #18181B;
          letter-spacing: -0.01em;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .mh-card-mobile-sys {
          display: none;
          font-size: 11.5px;
          color: #71717A;
          margin-top: 1px;
        }

        .mh-network-badge {
          font-size: 11px;
          font-weight: 600;
          color: #52525B;
          background-color: #F6F6F4;
          border: 1px solid #E5E5DF;
          border-radius: 5px;
          padding: 3px 8px;
          letter-spacing: 0.02em;
          flex-shrink: 0;
        }

        .mh-form-header {
          margin-bottom: 24px;
        }

        .mh-form-title {
          margin: 0;
          font-size: 22px;
          font-weight: 700;
          letter-spacing: -0.025em;
          color: #18181B;
          line-height: 1.3;
        }

        .mh-form-subtitle {
          margin: 6px 0 0 0;
          font-size: 13.5px;
          font-weight: 400;
          color: #52525B;
          line-height: 1.5;
        }

        .mh-error-alert {
          display: flex;
          align-items: flex-start;
          gap: 10px;
          background-color: #FEF2F2;
          border: 1px solid #FECACA;
          border-radius: 8px;
          padding: 12px 13px;
          margin-bottom: 20px;
          color: #991B1B;
          font-size: 13px;
          font-weight: 500;
          line-height: 1.48;
          word-break: keep-all;
        }

        .mh-error-icon {
          flex-shrink: 0;
          margin-top: 1px;
          color: #DC2626;
        }

        .mh-field-group {
          margin-bottom: 18px;
        }

        .mh-label-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 7px;
        }

        .mh-label {
          display: block;
          font-size: 13px;
          font-weight: 600;
          color: #27272A;
          letter-spacing: -0.01em;
        }

        .mh-capslock-hint {
          font-size: 11.5px;
          font-weight: 600;
          color: #B45309;
        }

        .mh-input-wrap {
          position: relative;
          display: flex;
          align-items: center;
        }

        .mh-input {
          width: 100%;
          height: 44px;
          padding: 0 14px;
          font-family: inherit;
          font-size: 14.5px;
          color: #18181B;
          background-color: #FFFFFF;
          border: 1px solid #D4D4CE;
          border-radius: 8px;
          outline: none;
          transition: border-color 150ms cubic-bezier(0.16, 1, 0.3, 1),
            box-shadow 150ms cubic-bezier(0.16, 1, 0.3, 1),
            background-color 150ms ease;
        }

        .mh-input::placeholder {
          color: #A1A1AA;
        }

        .mh-input:hover:not(:disabled):not(:focus) {
          border-color: #A1A19A;
        }

        .mh-input:focus {
          border-color: #B45309;
          box-shadow: 0 0 0 3px rgba(180, 83, 9, 0.13);
        }

        .mh-input:disabled {
          background-color: #FAF9F7;
          color: #71717A;
          cursor: not-allowed;
        }

        .mh-input-password {
          padding-right: 44px;
        }

        .mh-pw-toggle {
          position: absolute;
          right: 6px;
          width: 32px;
          height: 32px;
          border: none;
          border-radius: 6px;
          background: transparent;
          color: #71717A;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          transition: color 140ms ease, background-color 140ms ease;
        }

        .mh-pw-toggle:hover:not(:disabled) {
          color: #18181B;
          background-color: #F4F4F0;
        }

        .mh-pw-toggle:focus-visible {
          outline: 2px solid #B45309;
          outline-offset: 1px;
        }

        .mh-pw-toggle:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }

        .mh-submit-btn {
          width: 100%;
          height: 46px;
          margin-top: 6px;
          border: none;
          border-radius: 8px;
          background-color: #B45309;
          color: #FFFFFF;
          font-family: inherit;
          font-size: 14.5px;
          font-weight: 600;
          letter-spacing: -0.01em;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 9px;
          cursor: pointer;
          transition: background-color 150ms ease, transform 100ms ease, box-shadow 150ms ease;
        }

        .mh-submit-btn:hover:not(:disabled) {
          background-color: #9A4406;
        }

        .mh-submit-btn:active:not(:disabled) {
          background-color: #7C3705;
          transform: translateY(0.5px);
        }

        .mh-submit-btn:focus-visible {
          outline: none;
          box-shadow: 0 0 0 3px rgba(180, 83, 9, 0.28);
        }

        .mh-submit-btn:disabled {
          opacity: 0.82;
          cursor: wait;
        }

        @keyframes mh-spin {
          from {
            transform: rotate(0deg);
          }
          to {
            transform: rotate(360deg);
          }
        }

        .mh-spinner {
          animation: mh-spin 0.8s linear infinite;
        }

        .mh-card-footer {
          margin-top: 26px;
          padding-top: 18px;
          border-top: 1px solid #F1F1EC;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          font-size: 12px;
          color: #71717A;
        }

        .mh-footer-notice {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          line-height: 1.4;
        }

        .mh-footer-version {
          font-variant-numeric: tabular-nums;
          font-weight: 500;
          color: #71717A;
          flex-shrink: 0;
        }

        @media (min-width: 768px) and (max-width: 1099px) {
          .mh-login-root {
            padding: 28px 32px;
          }

          .mh-editorial-brand {
            top: 32px;
            left: 34px;
            max-width: 340px;
          }

          .mh-org-eyebrow {
            font-size: 12px;
            margin-bottom: 10px;
          }

          .mh-system-title {
            font-size: 29px;
          }

          .mh-system-desc {
            font-size: 13.5px;
            margin-top: 8px;
          }

          .mh-editorial-meta {
            bottom: 28px;
            left: 34px;
          }

          .mh-login-card {
            max-width: 356px;
            padding: 32px 28px 24px;
          }
        }

        @media (max-width: 767px) {
          .mh-login-root {
            justify-content: center;
            padding: 24px 16px;
            overflow-y: auto;
          }

          .mh-visual-canvas {
            opacity: 0.34;
          }

          .mh-editorial-brand,
          .mh-editorial-meta {
            display: none;
          }

          .mh-login-card {
            max-width: 400px;
            padding: 32px 26px 24px;
          }

          .mh-card-mobile-sys {
            display: block;
          }
        }

        @media (prefers-reduced-motion: reduce) {
          .mh-input,
          .mh-pw-toggle,
          .mh-submit-btn {
            transition: none;
          }
          .mh-spinner {
            animation: none;
          }
        }
      `}</style>

      <canvas ref={canvasRef} className="mh-visual-canvas" aria-hidden="true" />

      <header className="mh-editorial-brand">
        <div className="mh-org-eyebrow">
          <span className="mh-org-dot" aria-hidden="true" />
          {orgDisplayName ? (
            <>
              <span>{orgDisplayName}</span>
              <span className="mh-org-divider" aria-hidden="true">
                /
              </span>
            </>
          ) : null}
          <span className="mh-org-code">Referral Registry</span>
        </div>
        <h1 className="mh-system-title">{systemTitle}</h1>
        <p className="mh-system-desc">{SYSTEM_DESCRIPTION}</p>
      </header>

      <div className="mh-editorial-meta" aria-hidden="true">
        <span className="mh-meta-line" />
        <span>정신건강전문요원 임상 의뢰·사례 통합 기록 체계</span>
      </div>

      <main className="mh-login-card" aria-labelledby="mh-login-heading">
        <div className="mh-card-top">
          <div className="mh-card-org">
            <span className="mh-emblem-box" aria-hidden="true">
              <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <circle cx="8" cy="8" r="5.75" stroke="#18181B" strokeWidth="1.2" />
                <circle cx="8" cy="4.8" r="1.3" fill="#B45309" />
                <circle cx="5.2" cy="9.8" r="1.2" fill="#18181B" />
                <circle cx="10.8" cy="9.8" r="1.2" fill="#18181B" />
                <path
                  d="M8 4.8L5.2 9.8H10.8L8 4.8Z"
                  stroke="#B45309"
                  strokeWidth="1.05"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            <div className="mh-card-org-text">
              <span className="mh-card-org-name">{orgDisplayName || systemTitle}</span>
              {orgDisplayName ? (
                <span className="mh-card-mobile-sys">{systemTitle}</span>
              ) : null}
            </div>
          </div>
          <span className="mh-network-badge">내부망</span>
        </div>

        <div className="mh-form-header">
          <h2 id="mh-login-heading" className="mh-form-title">
            업무 시스템 로그인
          </h2>
          <p className="mh-form-subtitle">
            부여받은 담당자 계정으로 의뢰대장에 접속합니다.
          </p>
        </div>

        {loginError ? (
          <div className="mh-error-alert" role="alert" aria-live="polite">
            <svg
              className="mh-error-icon"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.4" />
              <path
                d="M8 4.75V8.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
              <circle cx="8" cy="11.1" r="0.85" fill="currentColor" />
            </svg>
            <span>{loginError}</span>
          </div>
        ) : null}

        <form onSubmit={handleLogin} noValidate>
          <div className="mh-field-group">
            <div className="mh-label-row">
              <label htmlFor="mh-username" className="mh-label">
                아이디
              </label>
            </div>
            <div className="mh-input-wrap">
              <input
                ref={usernameInputRef}
                id="mh-username"
                name="username"
                type="text"
                autoComplete="username"
                placeholder="담당자 아이디 입력"
                value={email}
                disabled={loading}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (loginError) setLoginError('');
                }}
                className="mh-input"
              />
            </div>
          </div>

          <div className="mh-field-group">
            <div className="mh-label-row">
              <label htmlFor="mh-password" className="mh-label">
                비밀번호
              </label>
              {capsLockOn ? (
                <span className="mh-capslock-hint" role="status">
                  Caps Lock 켜짐
                </span>
              ) : null}
            </div>
            <div className="mh-input-wrap">
              <input
                ref={passwordInputRef}
                id="mh-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                placeholder="비밀번호 입력"
                value={password}
                disabled={loading}
                onKeyUp={handleKeyState}
                onKeyDown={handleKeyState}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (loginError) setLoginError('');
                }}
                className="mh-input mh-input-password"
              />
              <button
                type="button"
                className="mh-pw-toggle"
                disabled={loading}
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? '비밀번호 숨기기' : '비밀번호 보기'}
                aria-pressed={showPassword}
              >
                {showPassword ? (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 20 20"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                    aria-hidden="true"
                  >
                    <path
                      d="M3 3L17 17"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                    <path
                      d="M8.58 8.59A2 2 0 0 0 11.41 11.42"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                    <path
                      d="M5.62 5.66C3.94 6.77 2.68 8.39 2 10C3.46 13.39 6.5 15.5 10 15.5C11.55 15.5 13.02 15.08 14.31 14.32"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M9.12 4.55C9.41 4.52 9.7 4.5 10 4.5C13.5 4.5 16.54 6.61 18 10C17.54 11.06 16.89 12.02 16.08 12.83"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                ) : (
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 20 20"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                    aria-hidden="true"
                  >
                    <path
                      d="M2 10C3.46 6.61 6.5 4.5 10 4.5C13.5 4.5 16.54 6.61 18 10C16.54 13.39 13.5 15.5 10 15.5C6.5 15.5 3.46 13.39 2 10Z"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinejoin="round"
                    />
                    <circle
                      cx="10"
                      cy="10"
                      r="2.4"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    />
                  </svg>
                )}
              </button>
            </div>
          </div>

          <button type="submit" className="mh-submit-btn" disabled={loading}>
            {loading ? (
              <>
                <svg
                  className="mh-spinner"
                  width="17"
                  height="17"
                  viewBox="0 0 18 18"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                  aria-hidden="true"
                >
                  <circle
                    cx="9"
                    cy="9"
                    r="6.75"
                    stroke="rgba(255, 255, 255, 0.28)"
                    strokeWidth="2"
                  />
                  <path
                    d="M15.75 9A6.75 6.75 0 0 0 9 2.25"
                    stroke="#FFFFFF"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
                <span>인증 확인 중...</span>
              </>
            ) : (
              <span>로그인</span>
            )}
          </button>
        </form>

        <footer className="mh-card-footer">
          <span className="mh-footer-notice">
            <svg
              width="13"
              height="13"
              viewBox="0 0 14 14"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <rect
                x="2.75"
                y="6.25"
                width="8.5"
                height="5.75"
                rx="1.3"
                stroke="currentColor"
                strokeWidth="1.2"
              />
              <path
                d="M4.75 6.25V4.5A2.25 2.25 0 0 1 9.25 4.5V6.25"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </svg>
            <span>인가된 사용자만 접근할 수 있습니다</span>
          </span>
          <span className="mh-footer-version">{versionLabel}</span>
        </footer>
      </main>
    </div>
  );
};

export default LoginScreen;
