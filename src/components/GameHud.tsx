import React, { useMemo, useState } from 'react';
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
  Settings,
  Sun,
  Sunrise,
  Sunset,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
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
  const hours = ((timeOfDay * 24) % 24 + 24) % 24;
  const hh = Math.floor(hours);
  const mm = Math.floor((hours - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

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
  { id: 'auto', label: 'Auto', icon: <Sun className="w-3.5 h-3.5 text-amber-300" /> },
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
  title?: string;
  children: React.ReactNode;
}

const ControlButton: React.FC<ControlButtonProps> = ({
  onPress,
  onRelease,
  className,
  title,
  children,
}) => {
  const [pressed, setPressed] = useState(false);
  return (
    <button
      type="button"
      title={title}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore pointer capture failures on synthetic events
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
      className={`${className} touch-none select-none cursor-pointer transition-transform ${
        pressed ? 'scale-95 brightness-125' : ''
      }`}
    >
      {children}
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

  const rpmRatio = Math.min(1, Math.max(0, (hud.rpm - 800) / (hud.redlineRpm - 800)));
  const gearLabel = hud.gear === -1 ? 'R' : hud.gear === 0 ? 'N' : String(hud.gear);
  const progressKm = (hud.distanceM / 1000).toFixed(2);
  const totalKm = (trackLengthM / 1000).toFixed(1);

  // Arc math for crisp motorsport tachometer (bottom-right cluster)
  const arcTotalLen = 226;
  const arcDashOffset = arcTotalLen * (1 - rpmRatio);
  const rpmColor = rpmRatio > 0.88 ? '#ef4444' : rpmRatio > 0.72 ? '#f59e0b' : '#38bdf8';

  if (phase === 'title') {
    return (
      <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-6 sm:p-10">
        <button
          type="button"
          onClick={onToggleFullscreen}
          className="pointer-events-auto fixed top-6 right-6 sm:top-10 sm:right-10 w-9 h-9 flex items-center justify-center bg-[#0a0d14]/86 hover:bg-[#1a202c] border border-white/12 rounded-sm text-white/85 cursor-pointer"
          title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Enter Fullscreen'}
          aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
        >
          {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
        </button>

        {/* Top-left atmospheric title lockup over calm negative space */}
        <div className="max-w-lg">
          <div className="m-stripe-bar h-1 w-28 mb-3 rounded-xs" />
          <svg
            viewBox="0 0 420 112"
            className="w-[290px] sm:w-[400px] h-auto drop-shadow-[0_6px_24px_rgba(0,0,0,0.85)]"
            aria-label="Fuji Touge"
          >
            <text
              x="0"
              y="62"
              fill="#f8fafc"
              fontFamily="'Rajdhani', 'Barlow Condensed', 'Impact', 'Arial Narrow', sans-serif"
              fontSize="66"
              fontWeight="800"
              letterSpacing="5"
            >
              FUJI TOUGE
            </text>
            <text
              x="2"
              y="95"
              fill="#e11d2e"
              fontFamily="ui-monospace, Menlo, monospace"
              fontSize="20"
              fontWeight="700"
              letterSpacing="6"
            >
              M4 COMPETITION · 2.0 KM
            </text>
          </svg>
          <p className="mt-1 text-xs sm:text-sm tracking-[0.22em] uppercase text-white/80 drop-shadow-[0_2px_10px_rgba(0,0,0,0.9)]">
            富士峠 · Mount Fuji Mountain Circuit
          </p>
        </div>

        {/* Bottom CTA & single flat control hint */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="pointer-events-auto flex flex-col items-start gap-3">
            <button
              type="button"
              onClick={onStart}
              className="group flex items-center gap-3 px-9 py-3.5 bg-[#d91c2b] hover:bg-[#ef2334] active:scale-[0.98] text-white font-display font-bold text-2xl tracking-[0.18em] uppercase rounded-sm shadow-[0_10px_30px_rgba(217,28,43,0.45)] transition-transform cursor-pointer border border-red-300/30"
            >
              <Play className="w-5 h-5 fill-current" />
              DRIVE
            </button>
            <div className="text-[11px] sm:text-xs tracking-[0.14em] uppercase text-white/75 bg-[#090c12]/70 px-3 py-1.5 rounded-xs border border-white/10">
              WASD / Arrows Drive · Space Drift · C Camera · L Lights · Esc Pause
            </div>
          </div>

          <div className="text-[11px] font-mono-num text-white/65 tracking-wider uppercase text-left sm:text-right">
            Drag mouse to inspect vehicle · Press Enter to start
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between">
      {/* === TOP PERIMETER BAR (Ultra-light, >85% clear viewport) === */}
      <div className="flex items-start justify-between p-4 sm:p-5 gap-3">
        {/* Top-Left: Lap, Distance, Timer & Compact Track Minimap */}
        <div className="flex items-start gap-3">
          <div className="bg-[#0a0d14]/82 border border-white/12 rounded-sm p-2 shadow-lg hidden sm:block">
            <svg viewBox="0 0 100 100" className="w-20 h-20 overflow-visible">
              <path
                d={minimapPath}
                fill="none"
                stroke="rgba(255,255,255,0.22)"
                strokeWidth="5"
                strokeLinejoin="round"
              />
              <path
                d={minimapPath}
                fill="none"
                stroke="rgba(255,255,255,0.75)"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              {/* Start/Finish marker */}
              {minimapPoints[0] && (
                <circle
                  cx={minimapPoints[0].x * 100}
                  cy={minimapPoints[0].y * 100}
                  r="3.2"
                  fill="#ffffff"
                />
              )}
              {/* Live Car Indicator */}
              <circle
                cx={hud.carNormX * 100}
                cy={hud.carNormY * 100}
                r="4.2"
                fill="#ef2334"
                stroke="#ffffff"
                strokeWidth="1.5"
              />
            </svg>
          </div>

          <div className="bg-[#0a0d14]/82 border border-white/12 rounded-sm px-3.5 py-2.5 shadow-lg min-w-[162px]">
            <div className="m-stripe-bar h-0.5 w-full mb-2" />
            <div className="flex items-baseline justify-between gap-4">
              <span className="text-[10px] tracking-[0.18em] uppercase text-white/55">Lap {hud.lap}</span>
              <span className="font-mono-num text-xs text-white/80">
                {progressKm} / {totalKm} km
              </span>
            </div>
            <div className="font-mono-num text-xl font-bold text-white leading-tight mt-0.5">
              {formatLapTime(hud.lapTimeMs)}
            </div>
            <div className="flex items-center justify-between gap-3 mt-1 text-[10px] font-mono-num text-white/55">
              <span>BEST</span>
              <span className="text-emerald-400">{formatLapTime(hud.bestLapMs)}</span>
            </div>
          </div>
        </div>

        {/* Top-Right: Compact Weather/Time Readout + Audio + Settings + Pause */}
        <div className="relative flex items-center gap-2 pointer-events-auto">
          <div className="hidden sm:flex items-center gap-2.5 bg-[#0a0d14]/86 border border-white/12 rounded-sm px-3 py-2 text-[11px] uppercase tracking-[0.14em] text-white/80">
            <span className="font-mono-num text-white">{formatClock(hud.timeOfDay)}</span>
            <span className="text-white/25">|</span>
            <span>{hud.activeWeather}</span>
          </div>

          <button
            type="button"
            onClick={onToggleFullscreen}
            className="w-9 h-9 flex items-center justify-center bg-[#0a0d14]/86 hover:bg-[#1a202c] border border-white/12 rounded-sm text-white/85 cursor-pointer"
            title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Enter Fullscreen'}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => onUpdateConfig({ muted: !config.muted })}
            className="w-9 h-9 flex items-center justify-center bg-[#0a0d14]/86 hover:bg-[#1a202c] border border-white/12 rounded-sm text-white/85 cursor-pointer"
            title="Toggle Audio (M)"
          >
            {config.muted ? <VolumeX className="w-4 h-4 text-red-400" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen((prev) => !prev)}
            className={`h-9 px-2.5 flex items-center gap-1.5 border rounded-sm text-[11px] font-semibold uppercase tracking-[0.12em] cursor-pointer transition-colors ${
              settingsOpen
                ? 'bg-[#d91c2b] border-red-300/40 text-white'
                : 'bg-[#0a0d14]/86 hover:bg-[#1a202c] border-white/12 text-white/90'
            }`}
            title="Game Settings"
          >
            {settingsOpen ? <X className="w-4 h-4" /> : <Settings className="w-4 h-4" />}
            <span className="hidden sm:inline">Settings</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              onPause();
            }}
            className="w-9 h-9 flex items-center justify-center bg-[#0a0d14]/86 hover:bg-[#1a202c] border border-white/12 rounded-sm text-white/85 cursor-pointer"
            title="Pause (Esc)"
          >
            <Pause className="w-4 h-4" />
          </button>

          {/* Consolidated Settings Popover (replaces bottom dock) */}
          {settingsOpen && phase === 'playing' && (
            <div className="absolute right-0 top-11 w-[292px] sm:w-[318px] bg-[#0a0d14]/95 border border-white/15 rounded-sm shadow-2xl overflow-hidden z-40">
              <div className="m-stripe-bar h-0.5 w-full" />
              <div className="p-3.5 space-y-3.5">
                {/* Weather */}
                <div>
                  <div className="text-[10px] tracking-[0.18em] uppercase text-white/50 mb-1.5">
                    Weather
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {WEATHER_OPTIONS.map((w) => {
                      const active = config.weatherMode === w.id;
                      return (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() => onUpdateConfig({ weatherMode: w.id })}
                          className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-xs text-[10px] uppercase tracking-wider cursor-pointer transition-colors border ${
                            active
                              ? 'bg-[#d91c2b] border-red-300/35 text-white font-semibold'
                              : 'bg-white/5 border-white/8 text-white/70 hover:text-white hover:bg-white/12'
                          }`}
                        >
                          {w.icon}
                          <span>{w.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Time of Day */}
                <div>
                  <div className="text-[10px] tracking-[0.18em] uppercase text-white/50 mb-1.5">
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
                          className={`flex flex-col items-center justify-center gap-1 py-1.5 rounded-xs text-[9px] uppercase tracking-wider cursor-pointer transition-colors border ${
                            active
                              ? 'bg-[#0066b1] border-sky-300/35 text-white font-semibold'
                              : 'bg-white/5 border-white/8 text-white/70 hover:text-white hover:bg-white/12'
                          }`}
                        >
                          {t.icon}
                          <span>{t.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Camera */}
                <div>
                  <div className="flex items-center gap-1.5 text-[10px] tracking-[0.18em] uppercase text-white/50 mb-1.5">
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
                          className={`py-1.5 rounded-xs text-[10px] uppercase tracking-wider cursor-pointer transition-colors border ${
                            active
                              ? 'bg-white border-white text-[#090b10] font-bold'
                              : 'bg-white/5 border-white/8 text-white/70 hover:text-white hover:bg-white/12'
                          }`}
                        >
                          {c.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Quick Toggles */}
                <div className="pt-2 border-t border-white/10 grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateConfig({
                        headlightsAuto: false,
                        headlightsManualOn: !hud.headlightsOn,
                      })
                    }
                    className={`flex items-center justify-center gap-1.5 px-2 py-2 rounded-xs text-[10px] uppercase tracking-wider cursor-pointer border ${
                      hud.headlightsOn
                        ? 'bg-sky-500/20 text-sky-200 border-sky-400/40'
                        : 'bg-white/5 text-white/70 border-white/10 hover:bg-white/12'
                    }`}
                  >
                    <Lightbulb className="w-3.5 h-3.5" />
                    <span>Lights: {hud.headlightsOn ? 'ON' : 'OFF'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onUpdateConfig({ manualShift: !config.manualShift })}
                    className={`flex items-center justify-center gap-1.5 px-2 py-2 rounded-xs text-[10px] font-mono-num uppercase cursor-pointer border ${
                      config.manualShift
                        ? 'bg-amber-500/20 text-amber-200 border-amber-400/40'
                        : 'bg-white/5 text-white/70 border-white/10 hover:bg-white/12'
                    }`}
                  >
                    <span>Gear: {config.manualShift ? 'MAN' : 'AUTO'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onUpdateConfig({ showHandControls: !config.showHandControls })}
                    className={`flex items-center justify-center gap-1.5 px-2 py-2 rounded-xs text-[10px] uppercase tracking-wider cursor-pointer border ${
                      config.showHandControls
                        ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40'
                        : 'bg-white/5 text-white/70 border-white/10 hover:bg-white/12'
                    }`}
                  >
                    <Gamepad2 className="w-3.5 h-3.5" />
                    <span>Hands: {config.showHandControls ? 'ON' : 'OFF'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onResetTrack();
                      setSettingsOpen(false);
                    }}
                    className="flex items-center justify-center gap-1.5 px-2 py-2 rounded-xs text-[10px] uppercase tracking-wider bg-white/8 hover:bg-white/16 text-white/85 border border-white/12 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset (R)</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* === CENTER-LOW DRIFT BADGE (Only visible when actively sliding) === */}
      {hud.isDrifting && hud.driftAngleDeg >= 10 && (
        <div className="self-center mb-auto mt-4 px-3 py-1 bg-[#d91c2b]/90 text-white font-display font-bold tracking-[0.2em] text-sm uppercase rounded-xs shadow-lg">
          DRIFT {hud.driftAngleDeg}°
        </div>
      )}

      {/* === BOTTOM AREA: Hand Controls (Left + Beside Tachometer) & BMW M Cluster (Right) === */}
      <div className="relative flex items-end justify-between p-4 sm:p-5 gap-3">
        {/* Hand Controls (Left: Steering Wheel Arrows) */}
        {config.showHandControls ? (
          <div className="pointer-events-auto flex items-center gap-2.5">
            <ControlButton
              title="Steer Left (A / ←)"
              onPress={() => onTouchInput({ steer: -1 })}
              onRelease={() => onTouchInput({ steer: 0 })}
              className="w-14 h-14 sm:w-16 sm:h-16 rounded-sm bg-[#0a0d14]/86 hover:bg-[#171d29] border border-white/22 text-white font-bold text-xl flex items-center justify-center shadow-xl active:bg-[#0066b1]"
            >
              ◀
            </ControlButton>
            <ControlButton
              title="Steer Right (D / →)"
              onPress={() => onTouchInput({ steer: 1 })}
              onRelease={() => onTouchInput({ steer: 0 })}
              className="w-14 h-14 sm:w-16 sm:h-16 rounded-sm bg-[#0a0d14]/86 hover:bg-[#171d29] border border-white/22 text-white font-bold text-xl flex items-center justify-center shadow-xl active:bg-[#0066b1]"
            >
              ▶
            </ControlButton>
          </div>
        ) : (
          <div />
        )}

        {/* === RIGHT: Pedals (when hand controls enabled) + BMW M-Style Digital Instrument Cluster === */}
        <div className="flex flex-col-reverse sm:flex-row items-end gap-2 sm:gap-3">
          {config.showHandControls && (
            <div className="pointer-events-auto flex items-end gap-1.5 sm:gap-2">
              <ControlButton
                title="Handbrake Drift (Space)"
                onPress={() => onTouchInput({ handbrake: true })}
                onRelease={() => onTouchInput({ handbrake: false })}
                className="w-12 h-11 sm:w-14 sm:h-12 rounded-sm bg-[#0a0d14]/86 hover:bg-[#1b2230] border border-amber-400/45 text-amber-300 text-[10px] sm:text-[11px] font-bold tracking-wider uppercase flex items-center justify-center shadow-xl active:bg-amber-500 active:text-black"
              >
                DRIFT
              </ControlButton>
              <ControlButton
                title="Brake / Reverse (S / ↓)"
                onPress={() => onTouchInput({ brake: 1 })}
                onRelease={() => onTouchInput({ brake: 0 })}
                className="w-12 h-12 sm:w-15 sm:h-16 rounded-sm bg-[#0a0d14]/86 hover:bg-[#1b2230] border border-red-400/50 text-red-300 text-xs font-bold tracking-wider uppercase flex items-center justify-center shadow-xl active:bg-red-600 active:text-white"
              >
                BRK
              </ControlButton>
              <ControlButton
                title="Accelerate / Gas (W / ↑)"
                onPress={() => onTouchInput({ throttle: 1 })}
                onRelease={() => onTouchInput({ throttle: 0 })}
                className="w-13 h-14 sm:w-16 sm:h-20 rounded-sm bg-[#d91c2b]/92 hover:bg-[#ef2334] border border-red-200/45 text-white text-xs sm:text-sm font-bold tracking-wider uppercase flex items-center justify-center shadow-xl active:bg-red-500"
              >
                GAS
              </ControlButton>
            </div>
          )}

          <div className="bg-[#0a0d14]/84 border border-white/12 rounded-sm px-3.5 py-2.5 shadow-2xl w-[158px] sm:w-[186px]">
            <div className="relative flex items-end justify-between">
              <svg viewBox="0 0 180 78" className="absolute -top-1 left-0 w-full h-[76px] pointer-events-none">
                {/* Track */}
                <path
                  d="M 12 72 A 76 76 0 0 1 168 72"
                  fill="none"
                  stroke="rgba(255,255,255,0.12)"
                  strokeWidth="6"
                  strokeLinecap="round"
                />
                {/* Live RPM Sweep */}
                <path
                  d="M 12 72 A 76 76 0 0 1 168 72"
                  fill="none"
                  stroke={rpmColor}
                  strokeWidth="6"
                  strokeLinecap="round"
                  strokeDasharray={arcTotalLen}
                  strokeDashoffset={arcDashOffset}
                />
              </svg>

              <div className="pt-7 flex flex-col">
                <span className="font-mono-num text-3xl sm:text-4xl font-extrabold leading-none text-white">
                  {hud.speedKmh}
                </span>
                <span className="text-[10px] tracking-[0.18em] uppercase text-white/50 mt-0.5">
                  KM/H
                </span>
              </div>

              <div className="pt-6 flex flex-col items-end">
                <span
                  className={`font-display font-bold text-3xl sm:text-4xl leading-none ${
                    hud.gear === -1 ? 'text-amber-400' : 'text-[#ef2334]'
                  }`}
                >
                  {gearLabel}
                </span>
                <span className="text-[9px] font-mono-num text-white/50 mt-0.5">
                  {hud.isManual ? 'M' : 'D'} · {(hud.rpm / 1000).toFixed(1)}k
                </span>
              </div>
            </div>

            {/* Turbo Boost Bar + Subtle Assist Indicators */}
            <div className="mt-2 pt-1.5 border-t border-white/10 flex items-center justify-between gap-2">
              <div className="flex-1">
                <div className="flex items-center justify-between text-[9px] tracking-widest uppercase text-white/45 mb-0.5">
                  <span>BOOST</span>
                  <span className="font-mono-num">{(hud.boost * 1.4).toFixed(1)} bar</span>
                </div>
                <div className="h-1 bg-white/10 overflow-hidden rounded-xs">
                  <div
                    className="h-full bg-gradient-to-r from-[#0072c6] via-[#38bdf8] to-[#ef2334]"
                    style={{ width: `${Math.round(hud.boost * 100)}%` }}
                  />
                </div>
              </div>
              <div className="flex items-center gap-1 text-[9px] font-mono-num font-bold">
                <span className={hud.absActive ? 'text-amber-400' : 'text-white/20'}>ABS</span>
                <span className={hud.tcsActive ? 'text-sky-400' : 'text-white/20'}>TCS</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* === PAUSE MODAL === */}
      {phase === 'paused' && (
        <div className="pointer-events-auto fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md bg-[#0b0f17] border border-white/15 rounded-sm shadow-2xl overflow-hidden">
            <div className="m-stripe-bar h-1 w-full" />
            <div className="p-6">
              <h2 className="font-display text-3xl font-bold tracking-[0.14em] uppercase text-white">
                Paused
              </h2>
              <p className="text-xs uppercase tracking-[0.18em] text-white/50 mt-0.5">
                Fuji Touge · BMW M4 Competition
              </p>

              <div className="grid grid-cols-2 gap-3 my-5 text-xs font-mono-num bg-white/5 p-3 rounded-xs border border-white/8">
                <div>
                  <div className="text-[10px] text-white/45 uppercase">Top Speed</div>
                  <div className="text-lg font-bold text-white">{hud.topSpeedKmh} km/h</div>
                </div>
                <div>
                  <div className="text-[10px] text-white/45 uppercase">Best Lap</div>
                  <div className="text-lg font-bold text-emerald-400">{formatLapTime(hud.bestLapMs)}</div>
                </div>
              </div>

              <div className="space-y-1.5 text-[11px] text-white/70 mb-6 font-mono-num">
                <div className="flex justify-between"><span>Drive / Brake</span><span className="text-white">W/S or ↑/↓</span></div>
                <div className="flex justify-between"><span>Steer</span><span className="text-white">A/D or ←/→</span></div>
                <div className="flex justify-between"><span>Handbrake Drift</span><span className="text-white">Space</span></div>
                <div className="flex justify-between"><span>Shift Up / Down</span><span className="text-white">E/Q or Shift/Ctrl</span></div>
                <div className="flex justify-between"><span>Camera / Lights / Reset</span><span className="text-white">C / L / R</span></div>
                <div className="flex justify-between"><span>Audio Mute</span><span className="text-white">M</span></div>
                <div className="flex justify-between"><span>Weather / Time / Hands</span><span className="text-white">Settings</span></div>
              </div>

              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={onResume}
                  className="w-full py-2.5 bg-[#d91c2b] hover:bg-[#ef2334] text-white font-display font-bold text-lg tracking-[0.16em] uppercase rounded-xs cursor-pointer"
                >
                  Resume Drive
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={onRestart}
                    className="py-2 bg-white/10 hover:bg-white/18 text-white text-xs font-semibold uppercase tracking-widest rounded-xs cursor-pointer"
                  >
                    Restart Lap
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateConfig({ muted: !config.muted })}
                    className="py-2 bg-white/10 hover:bg-white/18 text-white text-xs font-semibold uppercase tracking-widest rounded-xs cursor-pointer"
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
