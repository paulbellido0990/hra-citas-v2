import { useEffect, useId, useRef, useState } from 'react';

export type MascotMode = 'idle' | 'email' | 'password' | 'peek';

interface HraAuthMascotProps {
  mode: MascotMode;
  /** 0..1 horizontal progress while typing in the email field */
  lookProgress?: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function HraAuthMascot({ mode, lookProgress = 0.5 }: HraAuthMascotProps) {
  const uid = useId().replace(/:/g, '');
  const rootRef = useRef<HTMLDivElement>(null);
  const [pointerOffset, setPointerOffset] = useState({ x: 0, y: 0 });
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (reducedMotion || mode === 'password') return;
    let rafId = 0;

    function handlePointerMove(event: PointerEvent) {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const rect = rootRef.current?.getBoundingClientRect();
        if (!rect) return;
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const dx = (event.clientX - cx) / 260;
        const dy = (event.clientY - cy) / 220;
        setPointerOffset({
          x: clamp(dx, -1, 1),
          y: clamp(dy, -1, 1),
        });
      });
    }

    function handleLeave() {
      setPointerOffset({ x: 0, y: 0 });
    }

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    document.addEventListener('pointerleave', handleLeave);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('pointerleave', handleLeave);
    };
  }, [mode, reducedMotion]);

  // Compute smooth eye & face tracking coordinates
  let eyeX = 0;
  let eyeY = 0;
  let faceX = 0;
  let faceY = 0;

  if (!reducedMotion) {
    if (mode === 'email') {
      const normalized = clamp(lookProgress, 0, 1) * 2 - 1; // -1..1
      eyeX = normalized * 5.2;
      eyeY = 3.2;
      faceX = normalized * 3.2;
      faceY = 1.6;
    } else if (mode === 'peek') {
      eyeX = 2.6 + pointerOffset.x * 2.2;
      eyeY = 2.6 + pointerOffset.y * 1.4;
      faceX = 1.8;
      faceY = 0.8;
    } else if (mode === 'idle') {
      eyeX = pointerOffset.x * 5.0;
      eyeY = pointerOffset.y * 3.6;
      faceX = pointerOffset.x * 2.8;
      faceY = pointerOffset.y * 2.0;
    }
  }

  const coveringBoth = mode === 'password';
  const peeking = mode === 'peek';

  const helmetGrad = `hra-helmet-${uid}`;
  const collarGrad = `hra-collar-${uid}`;
  const auraGrad = `hra-aura-${uid}`;
  const faceGrad = `hra-face-${uid}`;
  const visorGrad = `hra-visor-${uid}`;

  return (
    <div
      ref={rootRef}
      className={`hra-mascot hra-mascot--${mode}`}
      aria-hidden="true"
      role="presentation"
    >
      <div className="hra-mascot-stage">
        <div className="hra-mascot-halo" />
        <svg
          viewBox="0 0 180 156"
          className="hra-mascot-svg"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <radialGradient id={auraGrad} cx="50%" cy="46%" r="52%">
              <stop offset="0%" stopColor="#A4FFD1" stopOpacity="0.65" />
              <stop offset="55%" stopColor="#00A884" stopOpacity="0.18" />
              <stop offset="100%" stopColor="#075B56" stopOpacity="0" />
            </radialGradient>
            <linearGradient
              id={helmetGrad}
              x1="42"
              y1="22"
              x2="142"
              y2="124"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#149D8F" />
              <stop offset="48%" stopColor="#087F78" />
              <stop offset="100%" stopColor="#075B56" />
            </linearGradient>
            <linearGradient
              id={collarGrad}
              x1="56"
              y1="112"
              x2="128"
              y2="152"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#087F78" />
              <stop offset="100%" stopColor="#073B35" />
            </linearGradient>
            <linearGradient
              id={faceGrad}
              x1="90"
              y1="48"
              x2="90"
              y2="114"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#FFF1E6" />
              <stop offset="100%" stopColor="#FCDAC5" />
            </linearGradient>
            <linearGradient
              id={visorGrad}
              x1="60"
              y1="30"
              x2="120"
              y2="66"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#A4FFD1" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* Soft ambient halo */}
          <circle cx="90" cy="80" r="68" fill={`url(#${auraGrad})`} />

          {/* Ground contact shadow */}
          <ellipse cx="90" cy="146" rx="46" ry="6" fill="#073B35" fillOpacity="0.12" />

          {/* Floating body + head group */}
          <g className="hra-mascot-bob">
            {/* Shoulders & clinical coat */}
            <path
              d="M46 146C48 126 63 116 90 116C117 116 132 126 134 146H46Z"
              fill="#F7F6F2"
              stroke="#075B56"
              strokeOpacity="0.16"
              strokeWidth="2"
            />
            {/* Emerald coat lapels */}
            <path
              d="M66 119L90 143L114 119C106 116 98 115 90 115C82 115 74 116 66 119Z"
              fill={`url(#${collarGrad})`}
            />
            {/* Mint lanyard / stethoscope accent */}
            <path
              d="M72 121C75 133 82 138 90 138C98 138 105 133 108 121"
              stroke="#A4FFD1"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
            <circle cx="90" cy="139" r="4.5" fill="#A4FFD1" stroke="#073B35" strokeWidth="1.6" />

            {/* Cute top medical antenna / health emblem */}
            <g className="hra-mascot-crest">
              <path d="M90 25V14" stroke="#075B56" strokeWidth="3.2" strokeLinecap="round" />
              <circle cx="90" cy="12" r="8" fill="#00A884" />
              <path
                d="M90 8.5V15.5M86.5 12H93.5"
                stroke="#FFFFFF"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
            </g>

            {/* Side earpieces (medical headset feel) */}
            <rect x="33" y="69" width="14" height="26" rx="7" fill="#073B35" />
            <rect x="36" y="74" width="5" height="16" rx="2.5" fill="#00A884" />
            <rect x="133" y="69" width="14" height="26" rx="7" fill="#073B35" />
            <rect x="139" y="74" width="5" height="16" rx="2.5" fill="#00A884" />

            {/* Main rounded Aura 3D helmet/head */}
            <rect
              x="42"
              y="26"
              width="96"
              height="94"
              rx="46"
              fill={`url(#${helmetGrad})`}
              stroke="#073B35"
              strokeOpacity="0.18"
              strokeWidth="2"
            />
            {/* Top glossy ceramic sheen */}
            <path
              d="M58 40C68 31 82 28 96 30C106 31 114 35 120 42"
              stroke={`url(#${visorGrad})`}
              strokeWidth="6"
              strokeLinecap="round"
            />

            {/* Small glowing HRA badge on top-right of helmet */}
            <circle cx="124" cy="45" r="10.5" fill="#FFFFFF" stroke="#D8E9DE" strokeWidth="2" />
            <path
              d="M124 40.5V49.5M119.5 45H128.5"
              stroke="#00A884"
              strokeWidth="2.6"
              strokeLinecap="round"
            />

            {/* Inner dark rim framing the face */}
            <rect x="53" y="44" width="74" height="65" rx="32" fill="#073B35" />

            {/* Face group (tracks smoothly with subtle parallax) */}
            <g
              className="hra-mascot-face"
              style={{ transform: `translate(${faceX}px, ${faceY}px)` }}
            >
              {/* Warm skin face */}
              <rect x="57" y="49" width="66" height="57" rx="28" fill={`url(#${faceGrad})`} />

              {/* Cute dark-espresso bangs */}
              <path
                d="M58 67C59 54 71 48 90 48C109 48 121 54 122 67C116 61 110 58 104 62C99 55 92 55 86 63C80 56 72 56 66 63C63 60 60 63 58 67Z"
                fill="#3E2823"
              />

              {/* Rosy cheeks */}
              <ellipse
                cx="68.5"
                cy="87"
                rx="6.2"
                ry="3.6"
                fill="#FF8D8D"
                fillOpacity={coveringBoth ? 0.55 : 0.36}
              />
              <ellipse
                cx="111.5"
                cy="87"
                rx="6.2"
                ry="3.6"
                fill="#FF8D8D"
                fillOpacity={coveringBoth ? 0.55 : 0.36}
              />

              {/* Eyebrows */}
              <path
                d={
                  mode === 'email'
                    ? 'M68 68.5Q74.5 65 81 68'
                    : peeking
                      ? 'M68 70Q74.5 68 81 70'
                      : 'M68 70.5Q74.5 67.5 81 70'
                }
                stroke="#3E2823"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <path
                d={
                  mode === 'email'
                    ? 'M99 68Q105.5 65 112 68.5'
                    : peeking
                      ? 'M99 66.5Q105.5 63.5 112 66.5'
                      : 'M99 70Q105.5 67.5 112 70.5'
                }
                stroke="#3E2823"
                strokeWidth="2.4"
                strokeLinecap="round"
              />

              {/* Eyes container (blink animated in idle) */}
              <g className={coveringBoth ? 'hra-mascot-eyes is-closed' : 'hra-mascot-eyes'}>
                {/* Left eye sclera */}
                <ellipse cx="75" cy="79" rx="7.2" ry="7.8" fill="#FFFFFF" />
                {/* Right eye sclera */}
                <ellipse cx="105" cy="79" rx="7.2" ry="7.8" fill="#FFFFFF" />

                {/* Pupils tracking cursor or email caret */}
                <g
                  className="hra-mascot-pupils"
                  style={{ transform: `translate(${eyeX}px, ${eyeY}px)` }}
                >
                  {/* Left pupil */}
                  <circle cx="75" cy="79" r="4.3" fill="#172A28" />
                  <circle cx="73.4" cy="77.2" r="1.5" fill="#FFFFFF" />
                  <circle cx="76.6" cy="80.6" r="0.8" fill="#A4FFD1" />

                  {/* Right pupil */}
                  <circle cx="105" cy="79" r="4.3" fill="#172A28" />
                  <circle cx="103.4" cy="77.2" r="1.5" fill="#FFFFFF" />
                  <circle cx="106.6" cy="80.6" r="0.8" fill="#A4FFD1" />
                </g>
              </g>

              {/* Cute expressive mouth */}
              {coveringBoth ? (
                <path
                  d="M84.5 92.5C86.5 90.5 93.5 90.5 95.5 92.5"
                  stroke="#3E2823"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                />
              ) : peeking ? (
                <path
                  d="M83 91.5C87 95.5 94 95 98 90.5"
                  stroke="#3E2823"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              ) : mode === 'email' ? (
                <path
                  d="M83.5 91.5C87 95.8 93 95.8 96.5 91.5"
                  stroke="#3E2823"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              ) : (
                <path
                  d="M82.5 91C86.2 95.8 93.8 95.8 97.5 91"
                  stroke="#3E2823"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              )}
            </g>

            {/* Left hand — glides up to cover left eye on password OR peek */}
            <g
              className={`hra-mascot-hand hra-mascot-hand--left ${
                coveringBoth || peeking ? 'is-covering' : ''
              }`}
            >
              <rect
                x="49"
                y="124"
                width="27"
                height="24"
                rx="12"
                fill="#FFFFFF"
                stroke="#075B56"
                strokeWidth="2.2"
              />
              <path
                d="M57 126V134M63 125V134M69 126V134"
                stroke="#D8E9DE"
                strokeWidth="2"
                strokeLinecap="round"
              />
              <rect x="52" y="142" width="21" height="6" rx="3" fill="#00A884" />
            </g>

            {/* Right hand — glides up to cover right eye on password, lowers slightly on peek */}
            <g
              className={`hra-mascot-hand hra-mascot-hand--right ${
                coveringBoth ? 'is-covering' : peeking ? 'is-peeking' : ''
              }`}
            >
              <rect
                x="104"
                y="124"
                width="27"
                height="24"
                rx="12"
                fill="#FFFFFF"
                stroke="#075B56"
                strokeWidth="2.2"
              />
              <path
                d="M111 126V134M117 125V134M123 126V134"
                stroke="#D8E9DE"
                strokeWidth="2"
                strokeLinecap="round"
              />
              <rect x="107" y="142" width="21" height="6" rx="3" fill="#00A884" />
            </g>
          </g>
        </svg>
      </div>
    </div>
  );
}
