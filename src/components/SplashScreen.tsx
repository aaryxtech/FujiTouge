import React, { useEffect, useRef, useState } from 'react';

interface SplashScreenProps {
  targetPercent: number;
  stageLabel: string;
  onComplete: () => void;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({
  targetPercent,
  stageLabel,
  onComplete,
}) => {
  const [displayPercent, setDisplayPercent] = useState(1);
  const [fadingOut, setFadingOut] = useState(false);
  const completedRef = useRef(false);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setDisplayPercent((prev) => {
        const clampedTarget = Math.min(100, Math.max(1, Math.round(targetPercent)));
        if (prev >= clampedTarget) return prev;
        const gap = clampedTarget - prev;
        const step = gap > 18 ? 4 : gap > 8 ? 2 : 1;
        return Math.min(clampedTarget, prev + step);
      });
    }, 22);
    return () => window.clearInterval(timer);
  }, [targetPercent]);

  useEffect(() => {
    if (displayPercent >= 100 && targetPercent >= 100 && !completedRef.current) {
      completedRef.current = true;
      setFadingOut(true);
      const t = window.setTimeout(onComplete, 420);
      return () => window.clearTimeout(t);
    }
  }, [displayPercent, targetPercent, onComplete]);

  return (
    <div
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center bg-[#070a10] text-white transition-opacity duration-[420ms] ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {/* Subtle atmospheric Mount Fuji silhouette backdrop */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(circle at 50% 44%, rgba(28, 72, 130, 0.24) 0%, rgba(7, 10, 16, 0.96) 64%)',
          }}
        />
        <svg
          viewBox="0 0 1200 320"
          preserveAspectRatio="xMidYMax slice"
          className="absolute bottom-0 left-0 right-0 w-full h-[38%] opacity-35"
          aria-hidden="true"
        >
          <path
            d="M0 320 L180 265 L380 230 L520 122 L568 78 L632 78 L680 122 L820 232 L1020 268 L1200 320 Z"
            fill="#121d30"
          />
          <path
            d="M520 122 L568 78 L632 78 L680 122 L646 132 L620 118 L598 136 L575 118 L552 134 Z"
            fill="#dce6f5"
            opacity="0.72"
          />
        </svg>
      </div>

      {/* Centered Title Lockup + 1-100% Loader */}
      <div className="relative z-10 flex flex-col items-center w-full max-w-md px-7">
        <div className="m-stripe-bar h-1 w-28 mb-5 rounded-xs" />

        <h1 className="font-display text-5xl sm:text-6xl font-extrabold tracking-[0.14em] uppercase text-white leading-none text-center">
          FUJI TOUGE
        </h1>
        <p className="mt-2 text-xs font-mono-num tracking-[0.3em] uppercase text-[#ef2334] font-bold">
          M4 COMPETITION · 2.0 KM
        </p>

        {/* Smooth 1% to 100% Progress Bar */}
        <div className="w-full mt-10">
          <div className="flex items-baseline justify-between mb-2">
            <span className="text-[11px] uppercase tracking-[0.16em] text-white/60 truncate pr-3">
              {stageLabel}
            </span>
            <span className="font-mono-num text-xl font-bold text-white tabular-nums">
              {displayPercent}%
            </span>
          </div>

          <div className="w-full h-1.5 bg-white/10 rounded-xs overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-[#0066b1] via-[#38bdf8] to-[#ef2334] transition-[width] duration-100 ease-out"
              style={{ width: `${displayPercent}%` }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
