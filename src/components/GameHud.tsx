import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  Gamepad2,
  Lightbulb,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  Sunrise,
  Sunset,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  ActiveWeather,
  CameraMode,
  GameConfig,
  GamePhase,
  HudSnapshot,
  MinimapPoint,
  TimeMode,
  WeatherMode,
} from '../game/types';

function formatLapTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '--:--.---';
  const totalSec = ms / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const millis = Math.floor(ms % 1000);
  return `${mins}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

function formatClock(timeOfDay: number): string {
  const hours = (((timeOfDay * 24) % 24) + 24) % 24;
  const hh = Math.floor(hours);
  const mm = Math.floor((hours - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function WeatherGlyph({ weather, className = 'w-3.5 h-3.5' }: { weather: ActiveWeather; className?: string }) {
  switch (weather) {
    case 'mist':
      return <CloudFog className={className} />;
    case 'rain':
      return <CloudRain className={className} />;
    case 'storm':
      return <CloudLightning className={className} />;
    case 'snow':
      return <CloudSnow className={className} />;
    default:
      return <Sun className={className} />;
  }
}

// Speedometer & Boost curve SVG paths (matches contoured frameless HUD cluster)
const SPEED_OUTER_FRAME_PATH =
  'M 48 26 Q 74 10 104 10 L 146 10 Q 176 10 174 44 L 168 88 Q 163 130 124 132 L 42 132 Q 24 132 18 116';
const SPEED_ARC_PATH = 'M 38 122 L 118 122 Q 152 122 158 88 L 162 46';
const BOOST_BAR_PATH = 'M 150 142 Q 175 130 181 94 L 186 34';
const SPEED_BOTTOM_TICKS = [
  { label: '0', x: 40, y: 112 },
  { label: '40', x: 64, y: 112 },
  { label: '80', x: 89, y: 112 },
  { label: '120', x: 115, y: 112 },
];
const SPEED_SIDE_TICKS = [
  { label: '160', x: 149, y: 103 },
  { label: '200', x: 152, y: 82 },
  { label: '240', x: 154, y: 61 },
  { label: '280', x: 156, y: 40 },
];

interface GameHudProps {
  phase: GamePhase;
  hud: HudSnapshot;
  config: GameConfig;
  minimapPoints: MinimapPoint[];
  trackLengthM: number;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onStart: () => void;
  onResume: () => void;
  onPause: () => void;
  onRestart: () => void;
  onResetTrack: () => void;
  onUpdateConfig: (partial: Partial<GameConfig>) => void;
  onTouchInput: (partial: { throttle?: number; brake?: number; steer?: number; handbrake?: boolean }) => void;
}

const WEATHER_OPTIONS: { id: WeatherMode; label: string; icon: React.ReactNode }[] = [
  { id: 'auto', label: 'Auto', icon: <RotateCcw className="w-3.5 h-3.5" /> },
  { id: 'clear', label: 'Clear', icon: <Sun className="w-3.5 h-3.5" /> },
  { id: 'mist', label: 'Mist', icon: <CloudFog className="w-3.5 h-3.5" /> },
  { id: 'rain', label: 'Rain', icon: <CloudRain className="w-3.5 h-3.5" /> },
  { id: 'storm', label: 'Storm', icon: <CloudLightning className="w-3.5 h-3.5" /> },
  { id: 'snow', label: 'Snow', icon: <CloudSnow className="w-3.5 h-3.5" /> },
];

const TIME_OPTIONS: { id: TimeMode; label: string; icon: React.ReactNode }[] = [
  { id: 'cycle', label: 'Cycle', icon: <RotateCcw className="w-3.5 h-3.5" /> },
  { id: 'dawn', label: 'Dawn', icon: <Sunrise className="w-3.5 h-3.5" /> },
  { id: 'day', label: 'Day', icon: <Sun className="w-3.5 h-3.5" /> },
  { id: 'sunset', label: 'Sunset', icon: <Sunset className="w-3.5 h-3.5" /> },
  { id: 'night', label: 'Night', icon: <Moon className="w-3.5 h-3.5" /> },
];

const CAMERA_OPTIONS: { id: CameraMode; label: string }[] = [
  { id: 'chase', label: 'Chase' },
  { id: 'low', label: 'Low' },
  { id: 'hood', label: 'Hood' },
  { id: 'cockpit', label: 'Cockpit' },
  { id: 'orbit', label: 'Photo' },
];

interface ControlButtonProps {
  onPress: () => void;
  onRelease: () => void;
  className: string;
  activeClassName: string;
  title?: string;
  ariaLabel: string;
  children: React.ReactNode;
}

const ControlButton: React.FC<ControlButtonProps> = ({
  onPress,
  onRelease,
  className,
  activeClassName,
  title,
  ariaLabel,
  children,
}) => {
  const [pressed, setPressed] = useState(false);
  const pressedRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const onReleaseRef = useRef(onRelease);
  onReleaseRef.current = onRelease;

  const triggerRelease = useCallback(() => {
    if (!pressedRef.current) return;
    pressedRef.current = false;
    activePointerIdRef.current = null;
    setPressed(false);
    onReleaseRef.current();
  }, []);

  useEffect(() => {
    const handleBlur = () => triggerRelease();
    const handleVis = () => {
      if (document.hidden) triggerRelease();
    };
    const handleWinPointerEnd = (e: PointerEvent) => {
      if (pressedRef.current && (activePointerIdRef.current === null || e.pointerId === activePointerIdRef.current)) {
        triggerRelease();
      }
    };
    window.addEventListener('blur', handleBlur);
    window.addEventListener('pointerup', handleWinPointerEnd);
    window.addEventListener('pointercancel', handleWinPointerEnd);
    document.addEventListener('visibilitychange', handleVis);
    return () => {
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('pointerup', handleWinPointerEnd);
      window.removeEventListener('pointercancel', handleWinPointerEnd);
      document.removeEventListener('visibilitychange', handleVis);
      triggerRelease();
    };
  }, [triggerRelease]);

  return (
    <button
      type="button"
      title={title}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        e.preventDefault();
        if (pressedRef.current) return;
        activePointerIdRef.current = e.pointerId;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore synthetic events without pointer capture support
        }
        pressedRef.current = true;
        setPressed(true);
        onPress();
      }}
      onPointerUp={(e) => {
        e.preventDefault();
        if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
        triggerRelease();
      }}
      onPointerCancel={(e) => {
        if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) return;
        triggerRelease();
      }}
      onLostPointerCapture={() => {
        triggerRelease();
      }}
      className={`${className} touch-none select-none cursor-pointer transition-[transform,background-color,border-color,color] duration-100 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
        pressed ? `scale-[0.93] ${activeClassName}` : ''
      }`}
    >
      {children}
    </button>
  );
};

interface SettingToggleProps {
  icon: React.ReactNode;
  label: string;
  valueLabel: string;
  active: boolean;
  accent?: 'blue' | 'red' | 'emerald';
  onClick: () => void;
}

const SettingToggle: React.FC<SettingToggleProps> = ({
  icon,
  label,
  valueLabel,
  active,
  accent = 'blue',
  onClick,
}) => {
  const trackColor =
    accent === 'red' ? 'bg-[#d91c2b]' : accent === 'emerald' ? 'bg-emerald-500' : 'bg-[#0072c6]';
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-md bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.07] transition-colors cursor-pointer"
    >
      <span className="flex items-center gap-2 text-[11px] font-medium text-white/85 whitespace-nowrap">
        <span className="text-white/55">{icon}</span>
        {label}
      </span>
      <span className="flex items-center gap-2 shrink-0">
        <span className={`text-[10px] font-semibold uppercase tracking-wider ${active ? 'text-white' : 'text-white/45'}`}>
          {valueLabel}
        </span>
        <span
          className={`relative w-7 h-4 rounded-full transition-colors ${active ? trackColor : 'bg-white/15'}`}
          aria-hidden="true"
        >
          <span
            className={`absolute top-0.5 w-3 h-3 rounded-full bg-white shadow transition-transform duration-150 ${
              active ? 'translate-x-3.5' : 'translate-x-0.5'
            }`}
          />
        </span>
      </span>
    </button>
  );
};

interface TouchControlsProps {
  onTouchInput: (partial: { throttle?: number; brake?: number; steer?: number; handbrake?: boolean }) => void;
  phase: GamePhase;
}

const TouchSteeringControls = React.memo<TouchControlsProps>(({ onTouchInput, phase }) => {
  const leftSteerHeldRef = useRef(false);
  const rightSteerHeldRef = useRef(false);

  const syncTouchSteer = useCallback(() => {
    const steer = (rightSteerHeldRef.current ? 1 : 0) - (leftSteerHeldRef.current ? 1 : 0);
    onTouchInput({ steer });
  }, [onTouchInput]);

  useEffect(() => {
    if (phase !== 'playing') {
      leftSteerHeldRef.current = false;
      rightSteerHeldRef.current = false;
    }
  }, [phase]);

  const onLeftPress = useCallback(() => {
    leftSteerHeldRef.current = true;
    syncTouchSteer();
  }, [syncTouchSteer]);

  const onLeftRelease = useCallback(() => {
    leftSteerHeldRef.current = false;
    syncTouchSteer();
  }, [syncTouchSteer]);

  const onRightPress = useCallback(() => {
    rightSteerHeldRef.current = true;
    syncTouchSteer();
  }, [syncTouchSteer]);

  const onRightRelease = useCallback(() => {
    rightSteerHeldRef.current = false;
    syncTouchSteer();
  }, [syncTouchSteer]);

  return (
    <div className="pointer-events-auto flex items-center gap-6 sm:gap-9 pb-1 pl-1 sm:pl-3">
      <ControlButton
        title="Steer Left (A / ←)"
        ariaLabel="Steer Left"
        onPress={onLeftPress}
        onRelease={onLeftRelease}
        className="w-16 h-16 sm:w-20 sm:h-20 flex items-center justify-center text-white/80 hover:text-white drop-shadow-[0_3px_10px_rgba(0,0,0,0.45)]"
        activeClassName="!text-white !scale-[0.90] !drop-shadow-[0_0_14px_rgba(56,189,248,0.8)]"
      >
        <svg viewBox="0 0 48 64" className="w-10 h-14 sm:w-12 sm:h-16" fill="none" aria-hidden="true">
          <path
            d="M36 8 L12 32 L36 56"
            stroke="currentColor"
            strokeWidth="8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </ControlButton>
      <ControlButton
        title="Steer Right (D / →)"
        ariaLabel="Steer Right"
        onPress={onRightPress}
        onRelease={onRightRelease}
        className="w-16 h-16 sm:w-20 sm:h-20 flex items-center justify-center text-white/80 hover:text-white drop-shadow-[0_3px_10px_rgba(0,0,0,0.45)]"
        activeClassName="!text-white !scale-[0.90] !drop-shadow-[0_0_14px_rgba(56,189,248,0.8)]"
      >
        <svg viewBox="0 0 48 64" className="w-10 h-14 sm:w-12 sm:h-16" fill="none" aria-hidden="true">
          <path
            d="M12 8 L36 32 L12 56"
            stroke="currentColor"
            strokeWidth="8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </ControlButton>
    </div>
  );
});

const TouchPedalControls = React.memo<{
  onTouchInput: (partial: { throttle?: number; brake?: number; steer?: number; handbrake?: boolean }) => void;
}>(({ onTouchInput }) => {
  const onHandbrakePress = useCallback(() => onTouchInput({ handbrake: true }), [onTouchInput]);
  const onHandbrakeRelease = useCallback(() => onTouchInput({ handbrake: false }), [onTouchInput]);
  const onBrakePress = useCallback(() => onTouchInput({ brake: 1 }), [onTouchInput]);
  const onBrakeRelease = useCallback(() => onTouchInput({ brake: 0 }), [onTouchInput]);
  const onGasPress = useCallback(() => onTouchInput({ throttle: 1 }), [onTouchInput]);
  const onGasRelease = useCallback(() => onTouchInput({ throttle: 0 }), [onTouchInput]);

  return (
    <div className="pointer-events-auto flex items-end gap-3 sm:gap-5 pr-0.5 sm:pr-2">
      {/* Left column: Handbrake (( ! )) above Brake pedal */}
      <div className="flex flex-col items-center gap-2 sm:gap-2.5">
        <ControlButton
          title="Handbrake Drift (Space)"
          ariaLabel="Drift Handbrake"
          onPress={onHandbrakePress}
          onRelease={onHandbrakeRelease}
          className="w-12 h-11 sm:w-14 sm:h-12 flex items-center justify-center text-white/85 hover:text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.5)]"
          activeClassName="!text-amber-300 !scale-[0.92] !drop-shadow-[0_0_12px_rgba(245,158,11,0.9)]"
        >
          <svg viewBox="0 0 64 48" className="w-11 h-9 sm:w-13 sm:h-10" fill="none" aria-hidden="true">
            <path d="M14 10 A20 20 0 0 0 14 38" stroke="currentColor" strokeWidth="4.2" strokeLinecap="round" />
            <path d="M50 10 A20 20 0 0 1 50 38" stroke="currentColor" strokeWidth="4.2" strokeLinecap="round" />
            <circle cx="32" cy="24" r="14" stroke="currentColor" strokeWidth="4.2" />
            <path d="M32 16 L32 25" stroke="currentColor" strokeWidth="4.2" strokeLinecap="round" />
            <circle cx="32" cy="31.5" r="2.3" fill="currentColor" />
          </svg>
        </ControlButton>

        <ControlButton
          title="Brake / Reverse (S / ↓)"
          ariaLabel="Brake"
          onPress={onBrakePress}
          onRelease={onBrakeRelease}
          className="w-[74px] h-[66px] sm:w-[92px] sm:h-[82px] flex items-center justify-center text-white/80 hover:text-white/95 drop-shadow-[0_4px_12px_rgba(0,0,0,0.45)]"
          activeClassName="!text-red-200 !translate-y-1 !scale-[0.95] !drop-shadow-[0_0_14px_rgba(239,35,52,0.75)]"
        >
          <svg viewBox="0 0 100 84" className="w-full h-full" aria-hidden="true">
            <defs>
              <mask id="brakePedalMask">
                <path
                  d="M 12 8 Q 12 4 18 4 L 82 4 Q 88 4 88 8 L 96 66 Q 97 78 84 80 L 16 80 Q 3 78 4 66 Z"
                  fill="white"
                />
                <rect x="16" y="16" width="68" height="9" rx="3" fill="black" />
                <rect x="15" y="31" width="70" height="9" rx="3" fill="black" />
                <rect x="14" y="46" width="72" height="9" rx="3" fill="black" />
                <rect x="14" y="61" width="72" height="9" rx="3" fill="black" />
              </mask>
            </defs>
            <path
              d="M 12 8 Q 12 4 18 4 L 82 4 Q 88 4 88 8 L 96 66 Q 97 78 84 80 L 16 80 Q 3 78 4 66 Z"
              fill="currentColor"
              stroke="rgba(255,255,255,0.45)"
              strokeWidth="2"
              mask="url(#brakePedalMask)"
            />
          </svg>
        </ControlButton>
      </div>

      {/* Right column: Tall perforated metal Accelerator / Gas pedal */}
      <ControlButton
        title="Accelerate / Gas (W / ↑)"
        ariaLabel="Gas Accelerator"
        onPress={onGasPress}
        onRelease={onGasRelease}
        className="w-[62px] h-[126px] sm:w-[78px] sm:h-[156px] flex items-center justify-center text-white/82 hover:text-white/95 drop-shadow-[0_6px_14px_rgba(0,0,0,0.48)]"
        activeClassName="!text-white !translate-y-1 !scale-[0.96] !drop-shadow-[0_0_16px_rgba(255,255,255,0.65)]"
      >
        <svg viewBox="0 0 80 164" className="w-full h-full" aria-hidden="true">
          <defs>
            <mask id="gasPedalMask">
              <path
                d="M 8 10 Q 8 4 16 4 L 64 4 Q 72 4 72 10 L 66 150 Q 65 160 54 160 L 26 160 Q 15 160 14 150 Z"
                fill="white"
              />
              <circle cx="27" cy="24" r="6.5" fill="black" />
              <circle cx="53" cy="24" r="6.5" fill="black" />
              <circle cx="27" cy="48" r="6.8" fill="black" />
              <circle cx="53" cy="48" r="6.8" fill="black" />
              <circle cx="28" cy="73" r="6.8" fill="black" />
              <circle cx="52" cy="73" r="6.8" fill="black" />
              <circle cx="29" cy="99" r="6.8" fill="black" />
              <circle cx="51" cy="99" r="6.8" fill="black" />
              <circle cx="30" cy="124" r="6.2" fill="black" />
              <circle cx="50" cy="124" r="6.2" fill="black" />
              <circle cx="40" cy="144" r="5.4" fill="black" />
            </mask>
          </defs>
          <path
            d="M 8 10 Q 8 4 16 4 L 64 4 Q 72 4 72 10 L 66 150 Q 65 160 54 160 L 26 160 Q 15 160 14 150 Z"
            fill="currentColor"
            stroke="rgba(255,255,255,0.45)"
            strokeWidth="2"
            mask="url(#gasPedalMask)"
          />
        </svg>
      </ControlButton>
    </div>
  );
});

export const GameHud: React.FC<GameHudProps> = ({
  phase,
  hud,
  config,
  minimapPoints,
  trackLengthM,
  isFullscreen,
  onToggleFullscreen,
  onStart,
  onResume,
  onPause,
  onRestart,
  onResetTrack,
  onUpdateConfig,
  onTouchInput,
}) => {
  const [settingsOpen, setSettingsOpen] = useState(false);

  const minimapPath = useMemo(() => {
    if (minimapPoints.length === 0) return '';
    return (
      minimapPoints
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${(p.x * 100).toFixed(1)} ${(p.y * 100).toFixed(1)}`)
        .join(' ') + ' Z'
    );
  }, [minimapPoints]);

  const startAngleDeg = useMemo(() => {
    if (minimapPoints.length < 2) return 0;
    const dx = minimapPoints[1].x - minimapPoints[0].x;
    const dy = minimapPoints[1].y - minimapPoints[0].y;
    return (Math.atan2(dy, dx) * 180) / Math.PI + 90;
  }, [minimapPoints]);

  // Exact physics-driven telemetry values
  const gearLabel = hud.gear === -1 ? 'R' : hud.gear === 0 ? 'N' : String(hud.gear);
  const progressRatio = Math.min(1, Math.max(0, hud.distanceM / Math.max(1, trackLengthM)));
  const progressKm = (hud.distanceM / 1000).toFixed(2);
  const totalKm = (trackLengthM / 1000).toFixed(1);

  // Align directional player arrow on minimap to exact physics heading (forward = [sin(h), cos(h)])
  const carArrowDeg = (Math.atan2(Math.sin(hud.carHeadingRad), -Math.cos(hud.carHeadingRad)) * 180) / Math.PI;

  // Live sweeping red speed/power bar & blue boost gauge bar (normalized 0..100 for SVG pathLength)
  const speedBarPct = Math.min(100, Math.max(0, (hud.speedKmh / 280) * 100));
  const boostBarPct = Math.min(100, Math.max(0, Math.max(hud.boost, hud.throttle * 0.25) * 100));

  if (phase === 'title') {
    return (
      <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between safe-top safe-bottom safe-x sm:p-10">
        <button
          type="button"
          onClick={onToggleFullscreen}
          className="pointer-events-auto fixed top-5 right-5 sm:top-8 sm:right-8 w-10 h-10 flex items-center justify-center rounded-md hud-btn text-white/85 cursor-pointer"
          title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Enter Fullscreen'}
          aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
        >
          {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
        </button>

        {/* Top-left atmospheric title lockup over calm negative space */}
        <div className="max-w-lg pt-2">
          <div className="m-stripe-bar h-1 w-28 mb-3.5 rounded-full" />
          <h1 className="font-display text-5xl sm:text-7xl font-bold tracking-[0.06em] uppercase text-white leading-[0.94] drop-shadow-[0_8px_28px_rgba(0,0,0,0.85)]">
            Fuji Touge
          </h1>
          <div className="mt-2 flex items-center gap-2.5 text-xs sm:text-sm font-mono-num tracking-[0.22em] uppercase text-white/85 drop-shadow-[0_2px_10px_rgba(0,0,0,0.9)]">
            <span className="text-[#ef2334] font-bold">M4 Competition</span>
            <span className="text-white/35">·</span>
            <span>2.0 KM Circuit</span>
          </div>
        </div>

        {/* Bottom primary action & concise control line */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-1">
          <div className="pointer-events-auto flex flex-col items-start gap-3">
            <button
              type="button"
              onClick={onStart}
              className="group flex items-center gap-3 px-10 py-3.5 bg-[#d91c2b] hover:bg-[#ef2334] active:scale-[0.97] text-white font-display font-bold text-2xl tracking-[0.16em] uppercase rounded-md shadow-[0_12px_32px_rgba(217,28,43,0.45)] transition-[transform,background-color] duration-150 cursor-pointer border border-red-300/35"
            >
              <Play className="w-5 h-5 fill-current" />
              Drive
            </button>
          </div>

          <div className="text-[11px] font-mono-num text-white/65 tracking-[0.12em] uppercase text-left sm:text-right">
            Drag to orbit vehicle · Enter to start
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between">
      {/* === TOP PERIMETER BAR === */}
      <div className="flex items-start justify-between safe-top safe-x gap-2.5 sm:gap-4">
        {/* Top-Left: Directional Radar Minimap + Motorsport Timing Panel */}
        <div className="flex items-start gap-2.5 sm:gap-3">
          {/* Minimap */}
          <div className="hud-panel rounded-lg p-1.5 sm:p-2 hidden sm:block">
            <div className="relative w-[84px] h-[84px] lg:w-[96px] lg:h-[96px]">
              <svg viewBox="0 0 100 100" className="w-full h-full overflow-visible">
                {/* Subtle radar ring */}
                <circle cx="50" cy="50" r="46" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="0.8" />
                <circle cx="50" cy="50" r="24" fill="none" stroke="rgba(255,255,255,0.04)" strokeWidth="0.8" />
                {/* Track casing & centerline */}
                <path
                  d={minimapPath}
                  fill="none"
                  stroke="rgba(255,255,255,0.20)"
                  strokeWidth="6.5"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                <path
                  d={minimapPath}
                  fill="none"
                  stroke="rgba(226,232,240,0.88)"
                  strokeWidth="2.2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
                {/* Start / Finish gate bar aligned to track tangent */}
                {minimapPoints[0] && (
                  <g
                    transform={`translate(${(minimapPoints[0].x * 100).toFixed(1)}, ${(minimapPoints[0].y * 100).toFixed(1)}) rotate(${startAngleDeg.toFixed(1)})`}
                  >
                    <rect x="-5.5" y="-1.6" width="11" height="3.2" fill="#f8fafc" rx="0.6" />
                    <rect x="-5.5" y="-1.6" width="5.5" height="1.6" fill="#090b10" />
                    <rect x="0" y="0" width="5.5" height="1.6" fill="#090b10" />
                  </g>
                )}
                {/* Live directional player marker */}
                <g
                  transform={`translate(${(hud.carNormX * 100).toFixed(2)}, ${(hud.carNormY * 100).toFixed(2)}) rotate(${carArrowDeg.toFixed(1)})`}
                >
                  <polygon
                    points="0,-6.2 4.6,4.6 0,2.2 -4.6,4.6"
                    fill="#ef2334"
                    stroke="#f8fafc"
                    strokeWidth="1.2"
                    strokeLinejoin="round"
                  />
                </g>
              </svg>
            </div>
          </div>

          {/* Motorsport Timing Panel */}
          <div className="hud-panel rounded-lg overflow-hidden min-w-[164px] sm:min-w-[196px]">
            <div className="m-stripe-bar h-[2px] w-full" />
            <div className="px-3 sm:px-3.5 pt-2 pb-2.5">
              <div className="flex items-center justify-between gap-3 text-[10px] tracking-[0.14em] uppercase text-white/60">
                <span className="font-semibold text-white/85">
                  Lap <span className="font-mono-num text-white">{hud.lap}</span>
                </span>
                <span className="font-mono-num text-sky-300/90">
                  {progressKm} / {totalKm} km
                </span>
              </div>

              {/* Dominant primary lap timer */}
              <div className="font-mono-num text-[21px] sm:text-[25px] font-bold text-white leading-tight tracking-tight mt-0.5">
                {formatLapTime(hud.lapTimeMs)}
              </div>

              <div className="mt-1 flex items-center justify-between gap-3 text-[10px] font-mono-num">
                <span className="flex items-center gap-1.5 text-white/50">
                  <span className="uppercase tracking-widest">Best</span>
                  <span className="text-emerald-400 font-semibold">{formatLapTime(hud.bestLapMs)}</span>
                </span>
                {hud.lastLapMs !== null && (
                  <span className="text-white/55 hidden sm:inline">
                    {formatLapTime(hud.lastLapMs)}
                  </span>
                )}
              </div>
            </div>
            {/* Live race distance progress hairline */}
            <div className="h-[2px] w-full bg-white/[0.08]">
              <div
                className="h-full bg-gradient-to-r from-[#0072c6] via-[#38bdf8] to-[#ef2334] transition-[width] duration-100 ease-linear"
                style={{ width: `${(progressRatio * 100).toFixed(1)}%` }}
              />
            </div>
          </div>
        </div>

        {/* Top-Right: Compact Motorsport Utility Bar */}
        <div className="relative flex items-center gap-1.5 sm:gap-2 pointer-events-auto">
          <button
            type="button"
            onClick={onToggleFullscreen}
            className="w-9 h-9 flex items-center justify-center rounded-md hud-btn text-white/85 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Enter Fullscreen'}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => onUpdateConfig({ muted: !config.muted })}
            className="w-9 h-9 flex items-center justify-center rounded-md hud-btn text-white/85 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            title={config.muted ? 'Unmute Audio (M)' : 'Mute Audio (M)'}
            aria-label={config.muted ? 'Unmute Audio' : 'Mute Audio'}
          >
            {config.muted ? <VolumeX className="w-4 h-4 text-[#ef2334]" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen((prev) => !prev)}
            className={`h-9 px-2.5 sm:px-3 flex items-center gap-1.5 rounded-md text-[11px] font-semibold uppercase tracking-[0.1em] cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
              settingsOpen
                ? 'bg-[#d91c2b] border border-red-300/40 text-white shadow-lg'
                : 'hud-btn text-white/90'
            }`}
            title="Settings"
            aria-label="Settings"
            aria-expanded={settingsOpen}
          >
            {settingsOpen ? <X className="w-4 h-4" /> : <SlidersHorizontal className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">Settings</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              onPause();
            }}
            className="w-9 h-9 flex items-center justify-center rounded-md hud-btn text-white/85 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            title="Pause (Esc)"
            aria-label="Pause"
          >
            <Pause className="w-4 h-4" />
          </button>

          {/* Premium Structured Settings Panel */}
          {settingsOpen && phase === 'playing' && (
            <div className="absolute right-0 top-11 w-[292px] sm:w-[324px] max-h-[78vh] overflow-y-auto hud-panel rounded-lg z-40">
              <div className="m-stripe-bar h-[2px] w-full" />
              <div className="p-4 space-y-4">
                <div className="flex items-center justify-between">
                  <span className="font-display text-sm font-bold uppercase tracking-[0.14em] text-white">
                    Race Settings
                  </span>
                  <span className="text-[10px] font-mono-num text-white/50">
                    {formatClock(hud.timeOfDay)} · <span className="capitalize">{hud.activeWeather}</span>
                  </span>
                </div>

                {/* Environment: Weather */}
                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/50">
                    Weather
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {WEATHER_OPTIONS.map((w) => {
                      const active = config.weatherMode === w.id;
                      return (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() => onUpdateConfig({ weatherMode: w.id })}
                          className={`flex items-center justify-center gap-1.5 py-2 rounded-md text-[10px] font-semibold uppercase tracking-wider cursor-pointer transition-colors border ${
                            active
                              ? 'bg-[#d91c2b] border-red-300/35 text-white'
                              : 'bg-white/[0.04] border-white/[0.07] text-white/70 hover:text-white hover:bg-white/[0.10]'
                          }`}
                        >
                          {w.icon}
                          <span>{w.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Environment: Time of Day */}
                <div className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/50">
                    Time of Day
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {TIME_OPTIONS.map((t) => {
                      const active = config.timeMode === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => onUpdateConfig({ timeMode: t.id })}
                          className={`flex flex-col items-center justify-center gap-1 py-2 rounded-md text-[9px] font-semibold uppercase tracking-wider cursor-pointer transition-colors border ${
                            active
                              ? 'bg-[#0072c6] border-sky-300/35 text-white'
                              : 'bg-white/[0.04] border-white/[0.07] text-white/70 hover:text-white hover:bg-white/[0.10]'
                          }`}
                        >
                          {t.icon}
                          <span>{t.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Display: Camera */}
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-white/50">
                    <Camera className="w-3 h-3" />
                    <span>Camera View</span>
                  </div>
                  <div className="grid grid-cols-5 gap-1">
                    {CAMERA_OPTIONS.map((c) => {
                      const active = config.cameraMode === c.id;
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => onUpdateConfig({ cameraMode: c.id })}
                          className={`py-2 rounded-md text-[10px] font-semibold uppercase tracking-wide cursor-pointer transition-colors border ${
                            active
                              ? 'bg-white border-white text-[#090b10]'
                              : 'bg-white/[0.04] border-white/[0.07] text-white/70 hover:text-white hover:bg-white/[0.10]'
                          }`}
                        >
                          {c.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Vehicle, Audio & Controls Switches */}
                <div className="pt-3 border-t border-white/[0.09] space-y-1.5">
                  <SettingToggle
                    icon={<Lightbulb className="w-3.5 h-3.5" />}
                    label="Headlights"
                    valueLabel={hud.headlightsOn ? 'On' : 'Off'}
                    active={hud.headlightsOn}
                    accent="blue"
                    onClick={() =>
                      onUpdateConfig({
                        headlightsAuto: false,
                        headlightsManualOn: !hud.headlightsOn,
                      })
                    }
                  />
                  <SettingToggle
                    icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
                    label="Transmission"
                    valueLabel={config.manualShift ? 'Manual' : 'Auto'}
                    active={config.manualShift}
                    accent="red"
                    onClick={() => onUpdateConfig({ manualShift: !config.manualShift })}
                  />
                  <SettingToggle
                    icon={config.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                    label="Engine Audio"
                    valueLabel={config.muted ? 'Muted' : 'Active'}
                    active={!config.muted}
                    accent="emerald"
                    onClick={() => onUpdateConfig({ muted: !config.muted })}
                  />
                  <SettingToggle
                    icon={<Gamepad2 className="w-3.5 h-3.5" />}
                    label="Touch Controls"
                    valueLabel={config.showHandControls ? 'Shown' : 'Hidden'}
                    active={config.showHandControls}
                    accent="emerald"
                    onClick={() => onUpdateConfig({ showHandControls: !config.showHandControls })}
                  />
                  <SettingToggle
                    icon={isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                    label="Fullscreen"
                    valueLabel={isFullscreen ? 'On' : 'Off'}
                    active={isFullscreen}
                    accent="blue"
                    onClick={onToggleFullscreen}
                  />
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onResetTrack();
                    setSettingsOpen(false);
                  }}
                  className="w-full py-2 flex items-center justify-center gap-2 rounded-md bg-white/[0.08] hover:bg-white/[0.15] border border-white/[0.12] text-[11px] font-semibold uppercase tracking-[0.12em] text-white cursor-pointer transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset Car to Track (R)
                </button>
              </div>
            </div>
          )}

          {/* === CONTOURED FLOATING SPEEDOMETER (matches reference layout below Settings) === */}
          {!settingsOpen && (
            <div className="pointer-events-none absolute right-0 top-12 sm:top-14 w-[148px] sm:w-[178px] select-none">
              <div className="relative w-full aspect-[200/152]">
                <svg
                  viewBox="0 0 200 152"
                  className="w-full h-full overflow-visible drop-shadow-[0_2px_8px_rgba(0,0,0,0.45)]"
                  aria-hidden="true"
                >
                  <defs>
                    <linearGradient id="speedBarGrad" x1="0%" y1="100%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor="#d91c2b" />
                      <stop offset="65%" stopColor="#ef2334" />
                      <stop offset="100%" stopColor="#ff3b47" />
                    </linearGradient>
                    <linearGradient id="boostBarGrad" x1="0%" y1="100%" x2="0%" y2="0%">
                      <stop offset="0%" stopColor="#0284c7" />
                      <stop offset="60%" stopColor="#0ea5e9" />
                      <stop offset="100%" stopColor="#38bdf8" />
                    </linearGradient>
                  </defs>

                  {/* Subtle dark translucent backing inside the frame for bright sky readability */}
                  <path
                    d={`${SPEED_OUTER_FRAME_PATH} Z`}
                    fill="rgba(10, 14, 22, 0.22)"
                    stroke="none"
                  />

                  {/* Background track for curved red speed bar */}
                  <path
                    d={SPEED_ARC_PATH}
                    fill="none"
                    stroke="rgba(255,255,255,0.20)"
                    strokeWidth="12"
                    strokeLinecap="round"
                  />

                  {/* Live curved red speed/power bar */}
                  <path
                    d={SPEED_ARC_PATH}
                    pathLength="100"
                    fill="none"
                    stroke="url(#speedBarGrad)"
                    strokeWidth="12"
                    strokeLinecap="round"
                    strokeDasharray="100"
                    strokeDashoffset={100 - speedBarPct}
                    style={{ transition: 'stroke-dashoffset 60ms linear' }}
                  />

                  {/* Outer sleek curved blue boost/turbo gauge track */}
                  <path
                    d={BOOST_BAR_PATH}
                    fill="none"
                    stroke="rgba(255,255,255,0.22)"
                    strokeWidth="6.5"
                    strokeLinecap="butt"
                  />

                  {/* Live curved blue boost bar */}
                  <path
                    d={BOOST_BAR_PATH}
                    pathLength="100"
                    fill="none"
                    stroke="url(#boostBarGrad)"
                    strokeWidth="6.5"
                    strokeLinecap="butt"
                    strokeDasharray="100"
                    strokeDashoffset={100 - boostBarPct}
                    style={{ transition: 'stroke-dashoffset 75ms linear' }}
                  />

                  {/* Signature crisp thin white contour outline */}
                  <path
                    d={SPEED_OUTER_FRAME_PATH}
                    fill="none"
                    stroke="rgba(255,255,255,0.92)"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />

                  {/* Small crisp bottom speed labels */}
                  {SPEED_BOTTOM_TICKS.map((t) => (
                    <text
                      key={t.label}
                      x={t.x}
                      y={t.y}
                      textAnchor="middle"
                      fill="rgba(255,255,255,0.92)"
                      fontSize="7"
                      fontWeight="600"
                      className="font-mono-num"
                    >
                      {t.label}
                    </text>
                  ))}

                  {/* Small crisp right-side high-speed labels */}
                  {SPEED_SIDE_TICKS.map((t) => (
                    <text
                      key={t.label}
                      x={t.x}
                      y={t.y}
                      textAnchor="end"
                      fill="rgba(255,255,255,0.90)"
                      fontSize="6"
                      fontWeight="600"
                      className="font-mono-num"
                    >
                      {t.label}
                    </text>
                  ))}
                </svg>

                {/* Dominant bold white digital speed readout + KM/H + tiny gear */}
                <div className="absolute inset-0 flex flex-col items-end justify-center pr-[34%] pb-[17%] pointer-events-none">
                  <span className="font-display font-bold text-[34px] sm:text-[42px] leading-[0.88] tracking-[-0.02em] text-white drop-shadow-[0_2px_10px_rgba(0,0,0,0.65)]">
                    {hud.speedKmh}
                  </span>
                  <div className="flex items-center gap-1.5 mt-1">
                    <span
                      key={gearLabel}
                      className={`text-[9px] sm:text-[10px] font-display font-bold leading-none drop-shadow-[0_1px_4px_rgba(0,0,0,0.75)] ${
                        hud.gear === -1 ? 'text-amber-300' : hud.gear === 0 ? 'text-white/75' : 'text-[#ff4d5a]'
                      }`}
                    >
                      {gearLabel}
                    </span>
                    <span className="font-display font-semibold text-[9px] sm:text-[10px] tracking-[0.14em] uppercase text-white/95 drop-shadow-[0_1px_6px_rgba(0,0,0,0.7)]">
                      KM/H
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* === TRANSIENT DRIFT ANGLE CALLOUT (Upper-center, zero road occlusion) === */}
      {hud.isDrifting && hud.driftAngleDeg >= 8 && (
        <div className="self-center mb-auto mt-3 px-4 py-1 rounded-md bg-[#0b0e15]/84 border border-[#ef2334]/65 shadow-lg flex items-baseline gap-2">
          <span className="font-display text-xs font-semibold tracking-[0.2em] uppercase text-[#ef2334]">
            Drift
          </span>
          <span className="font-mono-num text-lg font-bold text-white leading-none">
            {hud.driftAngleDeg}°
          </span>
        </div>
      )}

      {/* === BOTTOM AREA: Steering Controls (Left) + Pedals (Right) === */}
      <div className="relative flex items-end justify-between safe-bottom safe-x gap-2.5 sm:gap-4">
        {/* Left: Clean Translucent Chevron Steering Controls (memoized to skip 20Hz telemetry re-renders) */}
        {config.showHandControls ? (
          <TouchSteeringControls onTouchInput={onTouchInput} phase={phase} />
        ) : (
          <div />
        )}

        {/* Right: Realistic Translucent Racing Pedals + Handbrake Icon (memoized to skip 20Hz telemetry re-renders) */}
        {config.showHandControls && <TouchPedalControls onTouchInput={onTouchInput} />}
      </div>

      {/* === PAUSE MODAL === */}
      {phase === 'paused' && (
        <div className="pointer-events-auto fixed inset-0 z-40 flex items-center justify-center bg-black/65 p-4">
          <div className="w-full max-w-md hud-panel rounded-xl overflow-hidden">
            <div className="m-stripe-bar h-[3px] w-full" />
            <div className="p-6">
              <h2 className="font-display text-3xl font-bold tracking-[0.12em] uppercase text-white">
                Paused
              </h2>
              <p className="text-[11px] uppercase tracking-[0.18em] text-white/50 mt-0.5">
                Fuji Touge · BMW M4 Competition
              </p>

              <div className="grid grid-cols-2 gap-3 my-5 text-xs font-mono-num bg-white/[0.04] p-3.5 rounded-lg border border-white/[0.08]">
                <div>
                  <div className="text-[10px] text-white/50 uppercase tracking-wider">Top Speed</div>
                  <div className="text-xl font-bold text-white mt-0.5">{hud.topSpeedKmh} km/h</div>
                </div>
                <div>
                  <div className="text-[10px] text-white/50 uppercase tracking-wider">Best Lap</div>
                  <div className="text-xl font-bold text-emerald-400 mt-0.5">{formatLapTime(hud.bestLapMs)}</div>
                </div>
              </div>

              <div className="space-y-1.5 text-[11px] text-white/70 mb-6 font-mono-num">
                <div className="flex justify-between">
                  <span>Drive / Brake</span>
                  <span className="text-white">W/S or ↑/↓</span>
                </div>
                <div className="flex justify-between">
                  <span>Steer</span>
                  <span className="text-white">A/D or ←/→</span>
                </div>
                <div className="flex justify-between">
                  <span>Handbrake Drift</span>
                  <span className="text-white">Space</span>
                </div>
                <div className="flex justify-between">
                  <span>Shift Up / Down</span>
                  <span className="text-white">E/Q or Shift/Ctrl</span>
                </div>
                <div className="flex justify-between">
                  <span>Camera / Lights / Reset</span>
                  <span className="text-white">C / L / R</span>
                </div>
                <div className="flex justify-between">
                  <span>Audio Mute</span>
                  <span className="text-white">M</span>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={onResume}
                  className="w-full py-2.5 bg-[#d91c2b] hover:bg-[#ef2334] active:scale-[0.98] text-white font-display font-bold text-lg tracking-[0.14em] uppercase rounded-md cursor-pointer transition-[transform,background-color]"
                >
                  Resume Drive
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={onRestart}
                    className="py-2 bg-white/[0.08] hover:bg-white/[0.15] border border-white/[0.10] text-white text-xs font-semibold uppercase tracking-widest rounded-md cursor-pointer transition-colors"
                  >
                    Restart Lap
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateConfig({ muted: !config.muted })}
                    className="py-2 bg-white/[0.08] hover:bg-white/[0.15] border border-white/[0.10] text-white text-xs font-semibold uppercase tracking-widest rounded-md cursor-pointer transition-colors"
                  >
                    {config.muted ? 'Unmute Audio' : 'Mute Audio'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
