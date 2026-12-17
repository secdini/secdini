import { bearingDegrees, destination, distanceMetres, type LatLon } from '../util/geo.js';
import type { DroneAdapter, DroneProfile, DroneTelemetry } from './adapter.js';
import type { DroneState } from '../domain/drones.js';

const CLIMB_RATE_MS = 3;
const DESCENT_RATE_MS = 2;
/** Percent per second regained on the pad. A dock recharge is far slower. */
const RECHARGE_RATE = 100 / (45 * 60);
/** Hovering costs a little more than cruising in most airframes. */
const HOVER_PENALTY = 1.15;

/**
 * A simulated aircraft.
 *
 * It exists so the dispatch logic, the safety gates and the operator screens
 * can be exercised and tested without an airframe — the same reason the camera
 * pipeline has simulated sources. The flight model is deliberately simple but
 * physically plausible: it climbs and descends at fixed rates, cruises at its
 * configured speed, and drains a battery in proportion to the time it spends
 * flying. It is not an airworthiness model and nothing about it should be read
 * as one.
 */
export class SimulatedDrone implements DroneAdapter {
  readonly kind = 'simulator';

  private profile: DroneProfile | null = null;
  private state: DroneState = 'offline';
  private position: LatLon = { latitude: 0, longitude: 0 };
  private altitude = 0;
  private heading = 0;
  private battery = 100;
  private target: LatLon | null = null;
  private targetAltitude = 0;

  async connect(profile: DroneProfile): Promise<void> {
    this.profile = profile;
    this.position = { ...profile.home };
    this.altitude = profile.homeAltitude;
    this.state = 'docked';
  }

  async disconnect(): Promise<void> {
    this.state = 'offline';
  }

  telemetry(): DroneTelemetry {
    return {
      state: this.state,
      position: { ...this.position },
      altitudeM: Number(this.altitude.toFixed(1)),
      headingDeg: Number(this.heading.toFixed(1)),
      batteryPercent: Number(this.battery.toFixed(1)),
      linkOk: this.state !== 'offline',
    };
  }

  async launch(altitudeM: number): Promise<void> {
    if (!this.profile) throw new Error('not connected');
    if (this.state !== 'docked') throw new Error(`cannot launch from state ${this.state}`);
    this.targetAltitude = Math.min(altitudeM, this.profile.maxAltitudeM);
    this.state = 'launching';
  }

  async goto(target: LatLon, altitudeM: number): Promise<void> {
    if (!this.profile) throw new Error('not connected');
    this.target = { ...target };
    this.targetAltitude = Math.min(altitudeM, this.profile.maxAltitudeM);
    if (this.state === 'on_station' || this.state === 'enroute') this.state = 'enroute';
  }

  async hold(): Promise<void> {
    this.target = null;
    if (this.state === 'enroute') this.state = 'on_station';
  }

  async returnHome(): Promise<void> {
    if (!this.profile) return;
    this.target = { ...this.profile.home };
    this.state = 'returning';
  }

  async abort(_reason: string): Promise<void> {
    await this.returnHome();
  }

  /** Advance the model. Called once a second by the manager. */
  tick(dtSeconds: number): void {
    const profile = this.profile;
    if (!profile || this.state === 'offline') return;

    if (this.state === 'docked') {
      this.battery = Math.min(100, this.battery + RECHARGE_RATE * dtSeconds);
      return;
    }

    const drainPerSecond = 100 / Math.max(profile.enduranceSeconds, 1);
    const cruising = this.state === 'enroute' || this.state === 'returning';
    this.battery = Math.max(0, this.battery - drainPerSecond * dtSeconds * (cruising ? 1 : HOVER_PENALTY));

    switch (this.state) {
      case 'launching': {
        this.altitude = Math.min(this.targetAltitude, this.altitude + CLIMB_RATE_MS * dtSeconds);
        if (this.altitude >= this.targetAltitude - 0.5) {
          this.altitude = this.targetAltitude;
          this.state = this.target ? 'enroute' : 'on_station';
        }
        break;
      }
      case 'enroute':
      case 'returning': {
        if (!this.target) {
          this.state = this.state === 'returning' ? 'landing' : 'on_station';
          break;
        }
        this.heading = bearingDegrees(this.position, this.target);
        const remaining = distanceMetres(this.position, this.target);
        const step = profile.cruiseSpeedMs * dtSeconds;

        if (remaining <= step) {
          this.position = { ...this.target };
          if (this.state === 'returning') {
            this.state = 'landing';
          } else {
            this.state = 'on_station';
            this.target = null;
          }
        } else {
          this.position = destination(this.position, this.heading, step);
        }
        // Settle onto the commanded altitude while under way.
        const altitudeError = this.targetAltitude - this.altitude;
        const climbStep = CLIMB_RATE_MS * dtSeconds;
        this.altitude += Math.max(-climbStep, Math.min(climbStep, altitudeError));
        break;
      }
      case 'landing': {
        this.altitude = Math.max(profile.homeAltitude, this.altitude - DESCENT_RATE_MS * dtSeconds);
        if (this.altitude <= profile.homeAltitude + 0.2) {
          this.altitude = profile.homeAltitude;
          this.position = { ...profile.home };
          this.state = 'docked';
          this.target = null;
        }
        break;
      }
      default:
        break;
    }

    // A flat battery lands the aircraft wherever it happens to be, which is
    // what the safety gates exist to prevent ever happening.
    if (this.battery <= 0 && this.state !== 'docked' && this.state !== 'landing') {
      this.state = 'landing';
    }
  }

  /** Test seam: put the aircraft in a given condition. */
  forceState(state: DroneState, battery?: number): void {
    this.state = state;
    if (battery !== undefined) this.battery = battery;
  }
}
