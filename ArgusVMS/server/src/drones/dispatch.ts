import {
  activeMission, listDrones, missionForSubject, pendingProposalFor, type Drone,
} from '../domain/drones.js';
import { getCamera } from '../domain/cameras.js';
import { bus } from '../events/bus.js';
import { distanceMetres, isValidLatLon, type LatLon } from '../util/geo.js';
import { logger } from '../util/log.js';
import { droneManager } from './manager.js';
import { readDispatchPolicy } from './policy.js';
import { preflightChecks, failedChecks } from './safety.js';

const log = logger('dispatch');

/** Pick the serviceable aircraft closest to the target. */
export function chooseDrone(target: LatLon): Drone | null {
  const candidates = listDrones()
    .filter((drone) => drone.enabled && drone.state === 'docked' && !activeMission(drone.id))
    .filter((drone) => isValidLatLon(drone.home) && distanceMetres(drone.home, target) <= drone.limits.maxRangeM)
    .sort((a, b) => distanceMetres(a.home, target) - distanceMetres(b.home, target));
  return candidates[0] ?? null;
}

function targetFromEvent(meta: Record<string, unknown>): { point: LatLon; label: string } | null {
  const latitude = Number(meta.latitude);
  const longitude = Number(meta.longitude);
  const point = { latitude, longitude };
  if (!isValidLatLon(point)) return null;
  const label = typeof meta.gateName === 'string' && meta.gateName
    ? meta.gateName
    : typeof meta.cameraName === 'string' ? meta.cameraName : 'incident location';
  return { point, label };
}

/**
 * Turn qualifying events into dispatch proposals, and keep an airborne mission
 * pointed at its subject.
 *
 * Nothing in here launches anything. A proposal is a request put to a person,
 * and it lapses on its own if nobody takes it.
 */
export function startDispatch(): () => void {
  const unsubscribeEvent = bus.on('event.new', (event) => {
    const policy = readDispatchPolicy();
    if (!policy.enabled || !policy.eventTypes.includes(event.type)) return;

    const target = targetFromEvent(event.meta ?? {});
    if (!target) {
      log.debug(`${event.type} has no usable position; not proposing a flight`);
      return;
    }

    const plate = typeof event.meta?.plate === 'string' ? event.meta.plate : '';

    // The same vehicle passing the same gate again is the same decision. Do not
    // hand an operator a second copy of it.
    const standing = pendingProposalFor(plate, target.label);
    if (standing) {
      log.debug(`${event.type} at ${target.label}: a proposal for ${plate || 'this'} already stands`);
      return;
    }
    const inFlight = missionForSubject(plate);
    if (inFlight) {
      log.debug(`${event.type}: an aircraft is already airborne for ${plate}`);
      return;
    }

    const drone = chooseDrone(target.point);
    if (!drone) {
      log.info(`${event.type} at ${target.label}: no aircraft available to propose`);
      return;
    }
    const { mission, checks } = droneManager.propose({
      drone,
      target: target.point,
      targetLabel: target.label,
      reason: event.message || event.type,
      subjectPlate: plate,
      triggerEventId: event.id,
    });

    const blocked = failedChecks(checks);
    if (blocked.length > 0) {
      log.warn(`mission ${mission.id} proposed but blocked: ${blocked.map((c) => c.detail).join('; ')}`);
    }
  });

  /**
   * Pursuit by camera network: when the same plate is read again on a camera
   * that has a position, the airborne mission is retasked there. It is not
   * vision tracking — the aircraft is being sent to where the vehicle was last
   * seen by a fixed camera, which is honest about what it can actually do.
   */
  const unsubscribeSighting = bus.on('object.detected', (detection) => {
    const policy = readDispatchPolicy();
    if (!policy.pursuitEnabled || detection.class !== 'plate' || !detection.text) return;

    for (const drone of listDrones()) {
      const mission = activeMission(drone.id);
      if (!mission || mission.status !== 'flying') continue;
      if (!mission.subjectPlate || mission.subjectPlate !== detection.text) continue;

      const camera = getCamera(detection.cameraId);
      if (!camera) continue;
      const point = { latitude: camera.latitude, longitude: camera.longitude };
      if (!isValidLatLon(point)) continue;
      // Already heading there.
      if (distanceMetres(mission.target, point) < 20) continue;

      void droneManager.retask(
        mission.id,
        point,
        camera.name,
        `${detection.text} seen again on ${camera.name}`,
      ).then((accepted) => {
        if (accepted) log.info(`mission ${mission.id} following ${detection.text} to ${camera.name}`);
      });
    }
  });

  log.info('dispatch rules started');
  return () => {
    unsubscribeEvent();
    unsubscribeSighting();
  };
}

export { preflightChecks };
