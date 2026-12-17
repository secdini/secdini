import type { DroneState } from '../domain/drones.js';
import type { LatLon } from '../util/geo.js';

export interface DroneTelemetry {
  state: DroneState;
  position: LatLon;
  altitudeM: number;
  headingDeg: number;
  batteryPercent: number;
  /** False when the command link is not healthy, which forces a return. */
  linkOk: boolean;
}

export interface DroneProfile {
  home: LatLon;
  homeAltitude: number;
  cruiseSpeedMs: number;
  cruiseAltitudeM: number;
  maxAltitudeM: number;
  enduranceSeconds: number;
  endpoint: string;
}

/**
 * What Argus needs an aircraft to do.
 *
 * The set is deliberately small and maps directly onto MAVLink, which is the
 * open protocol ArduPilot and PX4 speak: `launch` is ARM plus
 * `MAV_CMD_NAV_TAKEOFF`, `goto` is `MAV_CMD_DO_REPOSITION` or a one-item
 * mission, `returnHome` is `MAV_CMD_NAV_RETURN_TO_LAUNCH`, and telemetry comes
 * from `GLOBAL_POSITION_INT`, `BATTERY_STATUS` and `HEARTBEAT`. A DJI Dock
 * implementation maps the same calls onto its cloud API.
 *
 * Implementations must treat `abort` as unconditional: it is the control an
 * operator reaches for when something is wrong, and it may not wait on a
 * mission state, a network round trip that might hang, or a confirmation.
 */
export interface DroneAdapter {
  readonly kind: string;

  connect(profile: DroneProfile): Promise<void>;
  disconnect(): Promise<void>;

  /** Latest known telemetry. Never throws; reports a bad link instead. */
  telemetry(): DroneTelemetry;

  launch(altitudeM: number): Promise<void>;
  goto(target: LatLon, altitudeM: number): Promise<void>;
  hold(): Promise<void>;
  returnHome(): Promise<void>;
  abort(reason: string): Promise<void>;

  /** Simulated aircraft advance their model here; real ones ignore it. */
  tick?(dtSeconds: number): void;
}
