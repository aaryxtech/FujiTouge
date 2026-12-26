import { useCallback, useEffect, useRef, useState } from 'react';
import type { FujiGameEngine } from './game/engine';
import { GameHud } from './components/GameHud';
import { GameConfig, GamePhase, HudSnapshot, MinimapPoint } from './game/types';

const INITIAL_HUD: HudSnapshot = {
  speedKmh: 0,
  rpm: 850,
  redlineRpm: 7200,
  gear: 1,
  throttle: 0,
  brake: 0,
  boost: 0,
  driftAngleDeg: 0,
  isDrifting: false,
  isBraking: false,
  isManual: false,
  surface: 'asphalt',
  distanceM: 0,
  trackLengthM: 2000,
  lap: 1,
  lapTimeMs: 0,
  lastLapMs: null,
  bestLapMs: null,
  topSpeedKmh: 0,
  carNormX: 0.5,
  carNormY: 0.5,
  carHeadingRad: 0,
  activeWeather: 'clear',
  timeOfDay: 0.56,
  headlightsOn: false,
  absActive: false,
  tcsActive: false,
};

const INITIAL_CONFIG: GameConfig = {
  weatherMode: 'clear',
  timeMode: 'day',
  cameraMode: 'chase',
  headlightsAuto: true,
  headlightsManualOn: true,
  muted: false,
  manualShift: false,
  hudCollapsed: false,
  showHandControls: true,
};

export default function App() {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<FujiGameEngine | null>(null);

  const [phase, setPhase] = useState<GamePhase>('title');
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [config, setConfig] = useState<GameConfig>(INITIAL_CONFIG);
  const [minimapPoints, setMinimapPoints] = useState<MinimapPoint[]>([]);
  const [trackLengthM, setTrackLengthM] = useState<number>(2000);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;
    let cancelled = false;

    import('./game/engine').then(({ FujiGameEngine }) => {
      if (cancelled) return;
      const engine = new FujiGameEngine(mount, {
        onHudUpdate: (snapshot) => setHud(snapshot),
        onPhaseChange: (nextPhase) => setPhase(nextPhase),
        onConfigChange: (partial) => setConfig((prev) => ({ ...prev, ...partial })),
        onWorldReady: (points, lengthM) => {
          setMinimapPoints(points);
          setTrackLengthM(lengthM);
        },
      });
      engineRef.current = engine;
    });

    return () => {
      cancelled = true;
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  const handleUpdateConfig = useCallback((partial: Partial<GameConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...partial };
      engineRef.current?.updateConfig(partial);
      return next;
    });
  }, []);

  const handleStart = useCallback(() => engineRef.current?.startGame(), []);
  const handleResume = useCallback(() => engineRef.current?.setPhase('playing'), []);
  const handlePause = useCallback(() => engineRef.current?.setPhase('paused'), []);
  const handleRestart = useCallback(() => engineRef.current?.restartRun(), []);
  const handleResetTrack = useCallback(() => engineRef.current?.resetToTrack(), []);
  const handleTouchInput = useCallback(
    (partial: { throttle?: number; brake?: number; steer?: number; handbrake?: boolean }) =>
      engineRef.current?.setTouchInput(partial),
    [],
  );

  useEffect(() => {
    const syncFullscreen = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      setIsFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));
    };
    syncFullscreen();
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen);
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncFullscreen);
    };
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const el = rootRef.current as (HTMLDivElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    }) | null;

    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      if (doc.exitFullscreen) {
        doc.exitFullscreen().catch(() => {});
      } else if (doc.webkitExitFullscreen) {
        doc.webkitExitFullscreen();
      }
      return;
    }

    if (!el) return;
    if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => {});
    } else if (el.webkitRequestFullscreen) {
      el.webkitRequestFullscreen();
    }
  }, []);

  return (
    <div ref={rootRef} className="relative w-full h-full overflow-hidden bg-[#090b10]">
      {/* Isolated WebGL canvas container — React HUD updates never re-mount or interrupt 60fps loop */}
      <div ref={canvasMountRef} className="absolute inset-0 w-full h-full" />

      <GameHud
        phase={phase}
        hud={hud}
        config={config}
        minimapPoints={minimapPoints}
        trackLengthM={trackLengthM}
        isFullscreen={isFullscreen}
        onToggleFullscreen={handleToggleFullscreen}
        onStart={handleStart}
        onResume={handleResume}
        onPause={handlePause}
        onRestart={handleRestart}
        onResetTrack={handleResetTrack}
        onUpdateConfig={handleUpdateConfig}
        onTouchInput={handleTouchInput}
      />
    </div>
  );
}
