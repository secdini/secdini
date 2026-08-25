import type { Drone } from '../domain/drones.js';
import { distanceMetres, isValidLatLon, withinCurfew, type LatLon } from '../util/geo.js';

export interface SafetyCheck {
  id: string;
  ok: boolean;
  detail: string;
}

/** Time allowed on station, and for the climb and descent, when budgeting battery. */
const LOITER_ALLOWANCE_S = 60;
const CLIMB_DESCENT_ALLOWANCE_S = 40;
/** The margin the return leg is budgeted with; wind and diversions are not free. */
const RETURN_MARGIN = 1.3;

export function drainPerSecond(drone: Drone): number {
  return 100 / Math.max(drone.limits.enduranceSeconds, 1);
}

/** Seconds to fly a distance at cruise, never dividing by zero. */
export function flightSeconds(drone: Drone, metres: number): number {
  return metres / Math.max(drone.limits.cruiseSpeedMs, 0.1);
}

/**
 * Battery needed to reach a target, spend a moment there, and get home again —
 * on top of the reserve, which is not for spending.
 */
export function roundTripBattery(drone: Drone, target: LatLon): number {
  const outbound = distanceMetres(drone.home, target);
  const seconds = flightSeconds(drone, outbound * 2) + LOITER_ALLOWANCE_S + CLIMB_DESCENT_ALLOWANCE_S;
  return seconds * drainPerSecond(drone) + drone.limits.reservePercent;
}

/**
 * Everything that must be true before an aircraft leaves the pad.
 *
 * These run at authorisation and are re-run immediately before launch, because
 * an operator may sit on a proposal long enough for the answer to change.
 */
export function preflightChecks(
  drone: Drone,
  target: LatLon,
  now = Date.now(),
  missionInFlight = false,
): SafetyCheck[] {
  const checks: SafetyCheck[] = [];

  checks.push({
    id: 'enabled',
    ok: drone.enabled,
    detail: drone.enabled ? 'aircraft is in service' : 'aircraft is out of service',
  });

  const readyStates = ['docked'];
  checks.push({
    id: 'state',
    ok: readyStates.includes(drone.state),
    detail: readyStates.includes(drone.state)
      ? 'docked and ready'
      : `cannot launch from state "${drone.state}"`,
  });

  checks.push({
    id: 'no-other-mission',
    ok: !missionInFlight,
    detail: missionInFlight ? 'this aircraft is already flying a mission' : 'no mission in progress',
  });

  const curfewOk = withinCurfew(now, drone.limits.curfewStartMinute, drone.limits.curfewEndMinute);
  checks.push({
    id: 'curfew',
    ok: curfewOk,
    detail: curfewOk ? 'inside permitted hours' : 'outside the hours this aircraft may fly',
  });

  const targetOk = isValidLatLon(target);
  checks.push({
    id: 'target',
    ok: targetOk,
    detail: targetOk ? 'target position is valid' : 'target position is missing or implausible',
  });

  if (targetOk) {
    const range = distanceMetres(drone.home, target);
    const withinRange = range <= drone.limits.maxRangeM;
    checks.push({
      id: 'geofence',
      ok: withinRange,
      detail: withinRange
        ? `target is ${Math.round(range)} m from the dock`
        : `target is ${Math.round(range)} m away, beyond the ${drone.limits.maxRangeM} m limit`,
    });

    const needed = roundTripBattery(drone, target);
    const batteryOk = drone.batteryPercent >= needed;
    checks.push({
      id: 'battery',
      ok: batteryOk,
      detail: batteryOk
        ? `${Math.round(drone.batteryPercent)}% available, ${Math.round(needed)}% needed`
        : `${Math.round(drone.batteryPercent)}% available but ${Math.round(needed)}% needed for the round trip`,
    });

    const duration = flightSeconds(drone, range * 2) + LOITER_ALLOWANCE_S + CLIMB_DESCENT_ALLOWANCE_S;
    const durationOk = duration <= drone.limits.maxMissionSeconds;
    checks.push({
      id: 'duration',
      ok: durationOk,
      detail: durationOk
        ? `about ${Math.round(duration)} s of flying`
        : `needs about ${Math.round(duration)} s, over the ${drone.limits.maxMissionSeconds} s limit`,
    });
  }

  return checks;
}

export const passesPreflight = (checks: SafetyCheck[]): boolean => checks.every((check) => check.ok);

export const failedChecks = (checks: SafetyCheck[]): SafetyCheck[] => checks.filter((check) => !check.ok);

export interface InFlightVerdict {
  mustReturn: boolean;
  reason: string;
}

/**
 * Whether an airborne aircraft has to break off and come home.
 *
 * Checked every tick rather than only at waypoints: the whole point is to catch
 * the conditions that develop during a flight — a battery that will not make it
 * back, a pursuit that has wandered past the geofence, a link that has gone
 * quiet.
 */
export function inFlightCheck(input: {
  drone: Drone;
  position: LatLon;
  altitudeM: number;
  batteryPercent: number;
  linkOk: boolean;
  missionStartedAt: number;
  now?: number;
}): InFlightVerdict {
  const { drone, position, altitudeM, batteryPercent, linkOk, missionStartedAt } = input;
  const now = input.now ?? Date.now();

  if (!linkOk) return { mustReturn: true, reason: 'command link lost' };

  const homeDistance = distanceMetres(position, drone.home);
  const returnBattery = flightSeconds(drone, homeDistance) * drainPerSecond(drone) * RETURN_MARGIN
    + drone.limits.reservePercent;
  if (batteryPercent <= returnBattery) {
    return {
      mustReturn: true,
      reason: `battery at ${Math.round(batteryPercent)}%, the return leg needs ${Math.round(returnBattery)}%`,
    };
  }

  // A little beyond the fence is a diversion; well beyond it is a fault.
  if (homeDistance > drone.limits.maxRangeM * 1.05) {
    return {
      mustReturn: true,
      reason: `${Math.round(homeDistance)} m from the dock, outside the ${drone.limits.maxRangeM} m limit`,
    };
  }

  if (altitudeM > drone.limits.maxAltitudeM) {
    return { mustReturn: true, reason: `altitude ${Math.round(altitudeM)} m is above the permitted ceiling` };
  }

  const elapsed = (now - missionStartedAt) / 1000;
  if (elapsed > drone.limits.maxMissionSeconds) {
    return { mustReturn: true, reason: `mission has run ${Math.round(elapsed)} s, over its limit` };
  }

  if (!withinCurfew(now, drone.limits.curfewStartMinute, drone.limits.curfewEndMinute)) {
    return { mustReturn: true, reason: 'permitted flying hours have ended' };
  }

  return { mustReturn: false, reason: '' };
}
