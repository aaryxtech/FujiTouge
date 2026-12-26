export type WeatherMode = 'auto' | 'clear' | 'mist' | 'rain' | 'storm' | 'snow';
export type ActiveWeather = 'clear' | 'mist' | 'rain' | 'storm' | 'snow';

export type TimeMode = 'cycle' | 'dawn' | 'day' | 'sunset' | 'night';

export type CameraMode = 'chase' | 'low' | 'hood' | 'cockpit' | 'orbit';

export type GamePhase = 'title' | 'playing' | 'paused';

export interface MinimapPoint {
  x: number;
  y: number;
}

export interface HudSnapshot {
  speedKmh: number;
  rpm: number;
  redlineRpm: number;
  gear: number; // -1 = R, 0 = N, 1..8
  throttle: number;
  brake: number;
  boost: number; // 0..1
  driftAngleDeg: number;
  isDrifting: boolean;
  isBraking: boolean;
  isManual: boolean;
  surface: 'asphalt' | 'curb' | 'gravel';
  distanceM: number; // 0..2000
  trackLengthM: number;
  lap: number;
  lapTimeMs: number;
  lastLapMs: number | null;
  bestLapMs: number | null;
  topSpeedKmh: number;
  carNormX: number; // 0..1 on minimap
  carNormY: number; // 0..1 on minimap
  carHeadingRad: number;
  activeWeather: ActiveWeather;
  timeOfDay: number; // 0..1 (0.25 dawn, 0.5 day, 0.75 sunset, 0/1 night)
  headlightsOn: boolean;
  absActive: boolean;
  tcsActive: boolean;
}

export interface GameConfig {
  weatherMode: WeatherMode;
  timeMode: TimeMode;
  cameraMode: CameraMode;
  headlightsAuto: boolean;
  headlightsManualOn: boolean;
  muted: boolean;
  manualShift: boolean;
  hudCollapsed: boolean;
  showHandControls: boolean;
}

export interface CarInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (left) .. +1 (right)
  handbrake: boolean;
  shiftUp: boolean;
  shiftDown: boolean;
}

export interface TrackSample {
  x: number;
  y: number;
  z: number;
  tx: number; // tangent x
  ty: number;
  tz: number;
  rx: number; // right vector x
  ry: number;
  rz: number;
  nx: number; // up/normal x
  ny: number;
  nz: number;
  s: number; // arc length in meters 0..trackLength
  curvature: number;
  bank: number;
}
