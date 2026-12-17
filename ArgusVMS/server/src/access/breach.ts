import { getObject } from '../domain/analytics.js';
import { getCamera } from '../domain/cameras.js';
import { createEvent } from '../domain/events.js';
import { gateForCamera, gateLocation, validTagNear } from '../domain/gates.js';
import { bus } from '../events/bus.js';
import { logger } from '../util/log.js';

const log = logger('access');

/**
 * Decide whether a vehicle that passed a gate was entitled to.
 *
 * The plate reader says a vehicle went through; the tag reader says a
 * credential was presented. A plate read with no valid tag alongside it is a
 * breach — a vehicle that tailgated, forced the barrier, or simply has no
 * credential. The window is per gate because a slow barrier and a fast-read
 * lane need different tolerances.
 */
export function startBreachDetection(): () => void {
  const unsubscribe = bus.on('object.detected', (detection) => {
    if (detection.class !== 'plate' || !detection.text) return;

    const gate = gateForCamera(detection.cameraId);
    if (!gate || !gate.enabled) return;

    const tagRead = validTagNear(gate.id, detection.at, gate.tagWindowSeconds);
    const object = getObject(detection.objectId);
    const camera = getCamera(detection.cameraId);

    if (tagRead) {
      const event = createEvent({
        cameraId: detection.cameraId,
        type: 'gate.authorised',
        severity: 'info',
        startedAt: detection.at,
        endedAt: detection.at,
        message: `${detection.text} entered ${gate.name} with a valid tag`,
        meta: { gateId: gate.id, plate: detection.text, tagId: tagRead.tagId, objectId: detection.objectId },
        thumb: object?.thumb ?? null,
      });
      bus.emit('event.new', event);
      return;
    }

    const event = createEvent({
      cameraId: detection.cameraId,
      type: 'gate.breach',
      severity: 'alarm',
      startedAt: detection.at,
      endedAt: detection.at,
      message: `${detection.text} passed ${gate.name} with no valid tag`,
      meta: {
        gateId: gate.id,
        gateName: gate.name,
        plate: detection.text,
        objectId: detection.objectId,
        latitude: gateLocation(gate).latitude,
        longitude: gateLocation(gate).longitude,
        cameraName: camera?.name ?? '',
      },
      thumb: object?.thumb ?? null,
    });
    bus.emit('event.new', event);
    log.info(`breach at ${gate.name}: ${detection.text} with no valid tag`);
  });

  log.info('gate breach detection started');
  return unsubscribe;
}
