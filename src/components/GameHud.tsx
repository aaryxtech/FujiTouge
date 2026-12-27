import React, { useMemo, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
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

// 240° precision tachometer geometry helpers (center 100, 96, radius 76)
const TACHO_CX = 100;
const TACHO_CY = 96;
const TACHO_R = 76;
const TACHO_START_DEG = 150;
const TACHO_SWEEP_DEG = 240;

function polarToXY(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + Math.cos(rad) * r,
    y: cy + Math.sin(rad) * r,
  };
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number) {
  const s = polarToXY(cx, cy, r, startDeg);
  const e = polarToXY(cx, cy, r, endDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${s.x.toFixed(2)} ${s.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${e.x.toFixed(2)} ${e.y.toFixed(2)}`;
}

const TACHO_BG_PATH = describeArc(TACHO_CX, TACHO_CY, TACHO_R, TACHO_START_DEG, TACHO_START_DEG + TACHO_SWEEP_DEG);
const TACHO_REDLINE_PATH = describeArc(
  TACHO_CX,
  TACHO_CY,
  TACHO_R,
  TACHO_START_DEG + TACHO_SWEEP_DEG * 0.84,
  TACHO_START_DEG + TACHO_SWEEP_DEG,
);
const TACHO_ARC_LEN = (TACHO_SWEEP_DEG / 360) * 2 * Math.PI * TACHO_R;
const TACHO_TICKS = [0, 1, 2, 3, 4, 5, 6, 7];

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
  return (
    <button
      type="button"
      title={title}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore synthetic events without pointer capture support
        }
        setPressed(true);
        onPress();
      }}
      onPointerUp={(e) => {
        e.preventDefault();
        setPressed(false);
        onRelease();
      }}
      onPointerCancel={() => {
        setPressed(false);
        onRelease();
      }}
      onLostPointerCapture={() => {
        setPressed(false);
        onRelease();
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
  const rpmRatio = Math.min(1, Math.max(0, (hud.rpm - 800) / Math.max(1, hud.redlineRpm - 800)));
  const gearLabel = hud.gear === -1 ? 'R' : hud.gear === 0 ? 'N' : String(hud.gear);
  const progressRatio = Math.min(1, Math.max(0, hud.distanceM / Math.max(1, trackLengthM)));
  const progressKm = (hud.distanceM / 1000).toFixed(2);
  const totalKm = (trackLengthM / 1000).toFixed(1);
  const boostBar = (hud.boost * 1.4).toFixed(1);

  // Align directional player arrow on minimap to exact physics heading (forward = [sin(h), cos(h)])
  const carArrowDeg = (Math.atan2(Math.sin(hud.carHeadingRad), -Math.cos(hud.carHeadingRad)) * 180) / Math.PI;

  // Tachometer arc stroke offset & dynamic motorsport color ramp
  const tachoDashOffset = TACHO_ARC_LEN * (1 - rpmRatio);
  const rpmAccent = rpmRatio > 0.86 ? '#ef2334' : rpmRatio > 0.72 ? '#f59e0b' : '#38bdf8';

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
            <div className="text-[11px] sm:text-xs tracking-[0.12em] text-white/75 hud-panel px-3.5 py-2 rounded-md">
              WASD / Arrows Drive · Space Drift · C Camera · L Lights · Esc Pause
            </div>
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
          <div className="hidden md:flex items-center gap-2.5 hud-panel h-9 px-3 rounded-md text-[11px] text-white/85">
            <span className="flex items-center gap-1.5 text-sky-300">
              <WeatherGlyph weather={hud.activeWeather} className="w-3.5 h-3.5" />
              <span className="capitalize font-medium text-white/80">{hud.activeWeather}</span>
            </span>
            <span className="w-px h-3.5 bg-white/15" aria-hidden="true" />
            <span className="font-mono-num font-semibold text-white">{formatClock(hud.timeOfDay)}</span>
          </div>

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

          {/* === HERO DIGITAL INSTRUMENT CLUSTER (GT7 / BMW M4 Inspired) — below Settings, 30% smaller === */}
          {!settingsOpen && (
            <div className="pointer-events-none absolute right-0 top-11 origin-top-right scale-[0.70]">
              <div className="hud-panel rounded-xl overflow-hidden w-[186px] sm:w-[228px] relative">
                {/* Sequential M-Sport Shift Indicator Strip */}
                <div className="grid grid-cols-7 gap-1 px-3 pt-2 pb-0.5">
                  {[0.72, 0.76, 0.80, 0.84, 0.88, 0.92, 0.96].map((thresh, i) => {
                    const lit = rpmRatio >= thresh;
                    const color = i < 3 ? '#38bdf8' : i < 5 ? '#f59e0b' : '#ef2334';
                    return (
                      <span
                        key={thresh}
                        className="h-[3px] rounded-full transition-colors duration-75"
                        style={{
                          backgroundColor: lit ? color : 'rgba(255,255,255,0.09)',
                        }}
                      />
                    );
                  })}
                </div>

                {/* Precision 240° Tachometer Dial + Speed + Gear */}
                <div className="relative px-2.5 pt-0.5 pb-1.5 h-[126px] sm:h-[144px] flex flex-col items-center justify-center">
                  <svg
                    viewBox="0 0 200 156"
                    className="w-full h-full absolute inset-0 pointer-events-none"
                    aria-hidden="true"
                  >
                    {/* Background track */}
                    <path
                      d={TACHO_BG_PATH}
                      fill="none"
                      stroke="rgba(255,255,255,0.10)"
                      strokeWidth="8"
                      strokeLinecap="round"
                    />
                    {/* Redline danger zone */}
                    <path
                      d={TACHO_REDLINE_PATH}
                      fill="none"
                      stroke="rgba(239,35,52,0.45)"
                      strokeWidth="8"
                      strokeLinecap="round"
                    />
                    {/* Live physics RPM arc */}
                    <path
                      d={TACHO_BG_PATH}
                      fill="none"
                      stroke={rpmAccent}
                      strokeWidth="8"
                      strokeLinecap="round"
                      strokeDasharray={TACHO_ARC_LEN}
                      strokeDashoffset={tachoDashOffset}
                      style={{ transition: 'stroke-dashoffset 60ms linear, stroke 100ms ease' }}
                    />

                    {/* Calibrated RPM ticks (0..7 x1000) */}
                    {TACHO_TICKS.map((n) => {
                      const frac = n / 7;
                      const ang = TACHO_START_DEG + frac * TACHO_SWEEP_DEG;
                      const pOut = polarToXY(TACHO_CX, TACHO_CY, TACHO_R - 7, ang);
                      const pIn = polarToXY(TACHO_CX, TACHO_CY, TACHO_R - 14, ang);
                      const pLbl = polarToXY(TACHO_CX, TACHO_CY, TACHO_R - 23, ang);
                      const isRed = n >= 6;
                      return (
                        <g key={n}>
                          <line
                            x1={pIn.x}
                            y1={pIn.y}
                            x2={pOut.x}
                            y2={pOut.y}
                            stroke={isRed ? 'rgba(239,35,52,0.85)' : 'rgba(255,255,255,0.45)'}
                            strokeWidth={n === 0 || n === 7 ? '2' : '1.4'}
                          />
                          <text
                            x={pLbl.x}
                            y={pLbl.y + 3}
                            textAnchor="middle"
                            fill={isRed ? '#f87171' : 'rgba(255,255,255,0.52)'}
                            fontSize="8.5"
                            fontWeight="600"
                            className="font-mono-num"
                          >
                            {n}
                          </text>
                        </g>
                      );
                    })}
                  </svg>

                  {/* Center Dominant Speed Display */}
                  <div className="relative z-10 flex flex-col items-center mt-2.5 sm:mt-3">
                    <span className="font-mono-num text-[40px] sm:text-[48px] font-bold leading-none tracking-[-0.02em] text-white">
                      {hud.speedKmh}
                    </span>
                    <span className="text-[9px] sm:text-[10px] font-semibold tracking-[0.26em] uppercase text-white/50 mt-0.5">
                      KM/H
                    </span>
                  </div>

                  {/* Lower-center Gear + Drive Mode + RPM */}
                  <div className="relative z-10 flex items-center gap-2 mt-1.5 sm:mt-2">
                    <span
                      key={gearLabel}
                      className={`animate-gear-pop min-w-[26px] h-[26px] sm:min-w-[30px] sm:h-[28px] px-1.5 flex items-center justify-center rounded-md font-display font-bold text-base sm:text-lg leading-none border ${
                        hud.gear === -1
                          ? 'bg-amber-500/20 border-amber-400/50 text-amber-300'
                          : hud.gear === 0
                          ? 'bg-white/10 border-white/25 text-white/80'
                          : 'bg-[#d91c2b]/22 border-[#ef2334]/55 text-[#ff5663]'
                      }`}
                    >
                      {gearLabel}
                    </span>
                    <div className="flex flex-col leading-tight">
                      <span className="text-[9px] font-semibold uppercase tracking-[0.14em] text-white/55">
                        {hud.isManual ? 'Manual' : 'Auto'}
                      </span>
                      <span className="font-mono-num text-[10px] font-semibold text-white/85">
                        {(hud.rpm / 1000).toFixed(1)}k RPM
                      </span>
                    </div>
                  </div>
                </div>

                {/* Bottom Real-Time Telemetry Strip: Boost + Pedal Bars + ABS/TCS */}
                <div className="px-3 pb-2.5 pt-2 border-t border-white/[0.08] space-y-1.5">
                  {/* Boost bar */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex-1">
                      <div className="flex items-baseline justify-between text-[9px] tracking-[0.16em] uppercase text-white/50 mb-0.5">
                        <span>Boost</span>
                        <span className="font-mono-num text-white/85">{boostBar} bar</span>
                      </div>
                      <div className="h-[3px] w-full bg-white/[0.09] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-[#0072c6] via-[#38bdf8] to-[#ef2334] transition-[width] duration-75 ease-linear"
                          style={{ width: `${Math.round(hud.boost * 100)}%` }}
                        />
                      </div>
                    </div>
                    {/* True ABS / TCS assist status */}
                    <div className="flex items-center gap-1 font-mono-num text-[9px] font-bold tracking-wider">
                      <span
                        className={`px-1.5 py-0.5 rounded-xs border transition-colors ${
                          hud.absActive
                            ? 'bg-amber-500/25 border-amber-400/60 text-amber-300'
                            : 'bg-white/[0.03] border-white/[0.07] text-white/25'
                        }`}
                      >
                        ABS
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded-xs border transition-colors ${
                          hud.tcsActive
                            ? 'bg-sky-500/25 border-sky-400/60 text-sky-300'
                            : 'bg-white/[0.03] border-white/[0.07] text-white/25'
                        }`}
                      >
                        TCS
                      </span>
                    </div>
                  </div>

                  {/* Micro live brake / throttle input bars */}
                  <div className="grid grid-cols-2 gap-1.5">
                    <div className="h-[2px] bg-white/[0.07] rounded-full overflow-hidden flex justify-end">
                      <div
                        className="h-full bg-[#ef2334] transition-[width] duration-75"
                        style={{ width: `${Math.round(hud.brake * 100)}%` }}
                      />
                    </div>
                    <div className="h-[2px] bg-white/[0.07] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-emerald-400 transition-[width] duration-75"
                        style={{ width: `${Math.round(hud.throttle * 100)}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* === TRANSIENT DRIFT ANGLE CALLOUT (Upper-center, zero road occlusion) === */}
      {hud.isDrifting && hud.driftAngleDeg >= 10 && (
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
        {/* Left: Steering Controls */}
        {config.showHandControls ? (
          <div className="pointer-events-auto flex items-center gap-2 sm:gap-2.5">
            <ControlButton
              title="Steer Left (A / ←)"
              ariaLabel="Steer Left"
              onPress={() => onTouchInput({ steer: -1 })}
              onRelease={() => onTouchInput({ steer: 0 })}
              className="w-14 h-14 sm:w-16 sm:h-16 rounded-lg hud-panel text-white/90 hover:text-white flex items-center justify-center"
              activeClassName="!bg-[#0072c6] !border-sky-300/60 !text-white"
            >
              <ChevronLeft className="w-7 h-7 sm:w-8 sm:h-8 stroke-[2.2]" />
            </ControlButton>
            <ControlButton
              title="Steer Right (D / →)"
              ariaLabel="Steer Right"
              onPress={() => onTouchInput({ steer: 1 })}
              onRelease={() => onTouchInput({ steer: 0 })}
              className="w-14 h-14 sm:w-16 sm:h-16 rounded-lg hud-panel text-white/90 hover:text-white flex items-center justify-center"
              activeClassName="!bg-[#0072c6] !border-sky-300/60 !text-white"
            >
              <ChevronRight className="w-7 h-7 sm:w-8 sm:h-8 stroke-[2.2]" />
            </ControlButton>
          </div>
        ) : (
          <div />
        )}

        {/* Right: Pedal Cluster */}
        {config.showHandControls && (
          <div className="pointer-events-auto flex items-end gap-1.5 sm:gap-2">
              <ControlButton
                title="Handbrake Drift (Space)"
                ariaLabel="Drift Handbrake"
                onPress={() => onTouchInput({ handbrake: true })}
                onRelease={() => onTouchInput({ handbrake: false })}
                className="w-12 h-11 sm:w-[58px] sm:h-12 rounded-lg hud-panel border-amber-400/40 text-amber-300 flex flex-col items-center justify-center gap-0.5"
                activeClassName="!bg-amber-500 !border-amber-200 !text-[#090b10]"
              >
                <span className="font-display text-[10px] sm:text-[11px] font-bold tracking-[0.14em] uppercase leading-none">
                  Drift
                </span>
                <span className="w-5 h-[2px] rounded-full bg-amber-400/75" aria-hidden="true" />
              </ControlButton>

              <ControlButton
                title="Brake / Reverse (S / ↓)"
                ariaLabel="Brake"
                onPress={() => onTouchInput({ brake: 1 })}
                onRelease={() => onTouchInput({ brake: 0 })}
                className="w-13 h-12 sm:w-[62px] sm:h-16 rounded-lg hud-panel border-red-400/45 text-red-200 flex flex-col items-center justify-center gap-1"
                activeClassName="!bg-[#b91c1c] !border-red-200 !text-white"
              >
                <span className="w-6 h-[3px] rounded-full bg-[#ef2334]" aria-hidden="true" />
                <span className="font-display text-[11px] sm:text-xs font-bold tracking-[0.14em] uppercase leading-none">
                  BRK
                </span>
              </ControlButton>

              <ControlButton
                title="Accelerate / Gas (W / ↑)"
                ariaLabel="Gas Accelerator"
                onPress={() => onTouchInput({ throttle: 1 })}
                onRelease={() => onTouchInput({ throttle: 0 })}
                className="relative overflow-hidden w-14 h-14 sm:w-[68px] sm:h-20 rounded-lg border border-red-300/45 text-white flex flex-col items-center justify-center gap-0.5 shadow-[0_10px_28px_rgba(217,28,43,0.42)]"
                activeClassName="!brightness-125 !border-white/70"
              >
                <span
                  className="absolute inset-0 z-0"
                  aria-hidden="true"
                  style={{
                    background: 'linear-gradient(180deg, #e52636 0%, #b71422 100%)',
                  }}
                />
                <ChevronUp className="relative z-10 w-4 h-4 stroke-[2.5] opacity-90" />
                <span className="relative z-10 font-display text-xs sm:text-sm font-bold tracking-[0.16em] uppercase leading-none">
                  GAS
                </span>
              </ControlButton>
          </div>
        )}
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
