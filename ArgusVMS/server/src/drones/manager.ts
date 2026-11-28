import {
  activeMission, addDistance, anyMissionInFlight, authoriseMission, createMission, expireProposals,
  getDrone, getMission, listDrones, logMission, markLaunched, retarget, setMissionStatus,
  writeTelemetry, type Drone, type Mission,
} from '../domain/drones.js';
import { createEvent } from '../domain/events.js';
import { recordAudit } from '../domain/users.js';
import { bus } from '../events/bus.js';
import { distanceMetres, type LatLon } from '../util/geo.js';
import { logger } from '../util/log.js';
import type { DroneAdapter } from './adapter.js';
import { SimulatedDrone } from './simulator.js';
import {
  failedChecks, inFlightCheck, passesPreflight, preflightChecks, type SafetyCheck,
} from './safety.js';

const log = logger('drones');

const TICK_MS = 1000;
/** How long an unauthorised proposal stands before it lapses. */
export const PROPOSAL_TTL_MS = 120_000;
/** Distance from the target within which the aircraft is considered on station. */
const ON_STATION_M = 25;

interface Attached {
  adapter: DroneAdapter;
  lastPosition: LatLon | null;
  /** Targets this mission has already been logged as reaching. */
  arrivals: Set<string>;
}

/**
 * How many times a mission may be re-pointed by further sightings.
 *
 * Battery and duration already bound a flight, but a subject that keeps
 * reappearing on two cameras will otherwise drive the aircraft back and forth
 * until one of those limits stops it. A cap makes the behaviour predictable and
 * gives an operator a flight that ends when the chase stops making progress.
 */
export const MAX_RETASKS = 8;
const retaskCounts = new Map<string, number>();
/** Missions already told, once, that they have run out of retasks. */
const retaskCapNoted = new Set<string>();

class DroneManager {
  private readonly attached = new Map<string, Attached>();
  private timer: NodeJS.Timeout | null = null;

  async start(): Promise<void> {
    if (this.timer) return;
    await this.sync();
    this.timer = setInterval(() => { void this.tick(); }, TICK_MS);
    log.info(`drone manager started with ${this.attached.size} aircraft`);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const [, entry] of this.attached) void entry.adapter.disconnect();
    this.attached.clear();
  }

  /** Bring attached adapters into line with the configured aircraft. */
  async sync(): Promise<void> {
    const configured = listDrones();
    const wanted = new Set<string>();

    for (const drone of configured) {
      if (!drone.enabled) continue;
      wanted.add(drone.id);
      if (this.attached.has(drone.id)) continue;

      const adapter = this.createAdapter(drone);
      if (!adapter) {
        log.warn(`${drone.name}: no adapter for "${drone.adapter}"`);
        writeTelemetry(drone.id, { state: 'offline', lastError: `unknown adapter "${drone.adapter}"` });
        continue;
      }
      try {
        await adapter.connect({
          home: drone.home,
          homeAltitude: drone.homeAltitude,
          cruiseSpeedMs: drone.limits.cruiseSpeedMs,
          cruiseAltitudeM: drone.limits.cruiseAltitudeM,
          maxAltitudeM: drone.limits.maxAltitudeM,
          enduranceSeconds: drone.limits.enduranceSeconds,
          endpoint: drone.endpoint,
        });
        this.attached.set(drone.id, { adapter, lastPosition: null, arrivals: new Set() });
        log.info(`${drone.name}: connected via ${adapter.kind}`);
      } catch (error) {
        log.warn(`${drone.name}: could not connect`, error);
        writeTelemetry(drone.id, {
          state: 'offline',
          lastError: error instanceof Error ? error.message : String(error),
        });
      }
    }

    for (const [id, entry] of this.attached) {
      if (wanted.has(id)) continue;
      void entry.adapter.disconnect();
      this.attached.delete(id);
    }
  }

  private createAdapter(drone: Drone): DroneAdapter | null {
    // Real adapters register here. The contract they implement is in adapter.ts.
    return drone.adapter === 'simulator' ? new SimulatedDrone() : null;
  }

  /* ------------------------------- dispatch ------------------------------- */

  /**
   * Put a flight to a human.
   *
   * Nothing here launches anything: it records that a flight has been asked
   * for, and why. Somebody holding `drone.launch` has to authorise it before an
   * aircraft moves, and if nobody does within the proposal's life it lapses.
   */
  propose(input: {
    drone: Drone;
    target: LatLon;
    targetLabel: string;
    reason: string;
    subjectPlate?: string;
    triggerEventId?: string | null;
  }): { mission: Mission; checks: SafetyCheck[] } {
    const checks = preflightChecks(
      input.drone,
      input.target,
      Date.now(),
      Boolean(activeMission(input.drone.id)),
    );

    const mission = createMission({
      droneId: input.drone.id,
      reason: input.reason,
      triggerEventId: input.triggerEventId ?? null,
      subjectPlate: input.subjectPlate ?? '',
      target: input.target,
      targetLabel: input.targetLabel,
      expiresInMs: PROPOSAL_TTL_MS,
    });

    logMission({
      missionId: mission.id,
      kind: 'proposed',
      position: input.target,
      detail: `${input.reason} — ${failedChecks(checks).length} check(s) failing`,
    });

    const event = createEvent({
      cameraId: null,
      type: 'drone.proposed',
      severity: 'warning',
      message: `Drone dispatch proposed: ${input.reason}`,
      meta: {
        missionId: mission.id,
        droneId: input.drone.id,
        target: input.targetLabel,
        blocked: failedChecks(checks).map((check) => check.id),
      },
    });
    bus.emit('event.new', event);
    bus.emit('drone.mission', mission);
    log.info(`mission ${mission.id} proposed: ${input.reason}`);

    return { mission, checks };
  }

  /** Authorise and launch. The authorising user owns the flight. */
  async authorise(missionId: string, user: { id: string; username: string }, authority: string): Promise<{
    mission: Mission | undefined;
    checks: SafetyCheck[];
    launched: boolean;
    problem?: string;
  }> {
    const mission = getMission(missionId);
    if (!mission || !mission.droneId) return { mission: undefined, checks: [], launched: false, problem: 'no such mission' };
    if (mission.status !== 'proposed') {
      return { mission, checks: [], launched: false, problem: `mission is ${mission.status}` };
    }
    if (mission.expiresAt <= Date.now()) {
      setMissionStatus(mission.id, 'expired', 'the proposal lapsed before it was authorised');
      return { mission: getMission(mission.id), checks: [], launched: false, problem: 'the proposal has lapsed' };
    }

    const drone = getDrone(mission.droneId);
    if (!drone) return { mission, checks: [], launched: false, problem: 'the aircraft is no longer configured' };

    // Re-run the gates: an operator may have sat on this for two minutes.
    const checks = preflightChecks(drone, mission.target, Date.now(), Boolean(activeMission(drone.id)));
    if (!passesPreflight(checks)) {
      const problem = failedChecks(checks).map((check) => check.detail).join('; ');
      logMission({ missionId: mission.id, kind: 'refused', detail: problem });
      recordAudit({
        userId: user.id,
        username: user.username,
        action: 'drone.authorise.refused',
        target: mission.id,
        detail: problem,
      });
      return { mission, checks, launched: false, problem };
    }

    const authorised = authoriseMission(mission.id, user.id, authority);
    recordAudit({
      userId: user.id,
      username: user.username,
      action: 'drone.authorised',
      target: mission.id,
      detail: `${drone.name} to ${mission.targetLabel} — ${mission.reason} — authority "${authority}"`,
    });
    logMission({
      missionId: mission.id,
      kind: 'authorised',
      detail: `by ${user.username}, authority "${authority}"`,
    });

    const launched = await this.launch(drone, authorised ?? mission);
    return { mission: getMission(mission.id), checks, launched };
  }

  private async launch(drone: Drone, mission: Mission): Promise<boolean> {
    const entry = this.attached.get(drone.id);
    if (!entry) {
      setMissionStatus(mission.id, 'failed', 'the aircraft is not connected');
      return false;
    }
    try {
      await entry.adapter.launch(drone.limits.cruiseAltitudeM);
      await entry.adapter.goto(mission.target, drone.limits.cruiseAltitudeM);
      markLaunched(mission.id);
      logMission({
        missionId: mission.id,
        kind: 'launched',
        position: drone.home,
        batteryPercent: drone.batteryPercent,
        detail: `climbing to ${drone.limits.cruiseAltitudeM} m`,
      });
      const event = createEvent({
        cameraId: null,
        type: 'drone.launched',
        severity: 'alarm',
        message: `${drone.name} launched to ${mission.targetLabel}`,
        meta: { missionId: mission.id, droneId: drone.id },
      });
      bus.emit('event.new', event);
      bus.emit('drone.mission', getMission(mission.id)!);
      log.info(`${drone.name} launched on mission ${mission.id}`);
      return true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      setMissionStatus(mission.id, 'failed', detail);
      logMission({ missionId: mission.id, kind: 'failed', detail });
      log.error(`${drone.name}: launch failed`, error);
      return false;
    }
  }

  decline(missionId: string, user: { id: string; username: string }, note: string): Mission | undefined {
    const mission = setMissionStatus(missionId, 'declined', note || 'declined by an operator');
    recordAudit({
      userId: user.id, username: user.username, action: 'drone.declined', target: missionId, detail: note,
    });
    logMission({ missionId, kind: 'declined', detail: `${user.username}: ${note}` });
    if (mission) bus.emit('drone.mission', mission);
    return mission;
  }

  /** Break off and come home. Always available, never gated on mission state. */
  async abort(missionId: string, who: string, reason: string): Promise<Mission | undefined> {
    const mission = getMission(missionId);
    if (!mission?.droneId) return undefined;
    const entry = this.attached.get(mission.droneId);
    if (entry) {
      try {
        await entry.adapter.abort(reason);
      } catch (error) {
        log.error('abort command failed', error);
      }
    }
    setMissionStatus(mission.id, 'returning', reason);
    logMission({ missionId: mission.id, kind: 'abort', detail: `${who}: ${reason}` });
    const event = createEvent({
      cameraId: null,
      type: 'drone.abort',
      severity: 'alarm',
      message: `${mission.droneName ?? 'Aircraft'} recalled: ${reason}`,
      meta: { missionId: mission.id },
    });
    bus.emit('event.new', event);
    const updated = getMission(mission.id);
    if (updated) bus.emit('drone.mission', updated);
    return updated;
  }

  /**
   * Point an airborne mission at a new position.
   *
   * Used when the subject is seen again on another camera. The geofence is
   * checked here rather than trusted to the flight controller, because a
   * pursuit is exactly how an aircraft ends up somewhere nobody intended.
   */
  async retask(missionId: string, target: LatLon, label: string, why: string): Promise<boolean> {
    const mission = getMission(missionId);
    if (!mission?.droneId || mission.status !== 'flying') return false;
    const drone = getDrone(mission.droneId);
    const entry = this.attached.get(mission.droneId);
    if (!drone || !entry) return false;

    const used = retaskCounts.get(missionId) ?? 0;
    if (used >= MAX_RETASKS) {
      // Worth saying once. The subject may be seen many more times, and a line
      // per sighting would bury the flight in its own log.
      if (!retaskCapNoted.has(missionId)) {
        retaskCapNoted.add(missionId);
        logMission({
          missionId,
          kind: 'retask-refused',
          position: target,
          detail: `${label}: ${used} retasks used, holding station until recalled`,
        });
      }
      return false;
    }

    const range = distanceMetres(drone.home, target);
    if (range > drone.limits.maxRangeM) {
      logMission({
        missionId,
        kind: 'retask-refused',
        position: target,
        detail: `${label} is ${Math.round(range)} m out, beyond the geofence`,
      });
      return false;
    }

    await entry.adapter.goto(target, drone.limits.cruiseAltitudeM);
    retarget(missionId, target, label);
    retaskCounts.set(missionId, used + 1);
    entry.arrivals.delete(missionId);
    logMission({
      missionId,
      kind: 'retask',
      position: target,
      detail: `${label}: ${why} (${used + 1} of ${MAX_RETASKS})`,
    });
    const updated = getMission(missionId);
    if (updated) bus.emit('drone.mission', updated);
    log.info(`mission ${missionId} retasked to ${label}`);
    return true;
  }

  adapterFor(droneId: string): DroneAdapter | undefined {
    return this.attached.get(droneId)?.adapter;
  }

  /* --------------------------------- tick --------------------------------- */

  private async tick(): Promise<void> {
    for (const mission of expireProposals()) {
      bus.emit('drone.mission', mission);
      log.info(`mission ${mission.id} lapsed unauthorised`);
    }

    for (const [droneId, entry] of this.attached) {
      const drone = getDrone(droneId);
      if (!drone) continue;

      entry.adapter.tick?.(TICK_MS / 1000);
      const telemetry = entry.adapter.telemetry();

      if (entry.lastPosition) {
        const step = distanceMetres(entry.lastPosition, telemetry.position);
        const mission = activeMission(droneId);
        if (mission && step > 0.5) addDistance(mission.id, step);
      }
      entry.lastPosition = telemetry.position;

      writeTelemetry(droneId, {
        state: telemetry.state,
        batteryPercent: telemetry.batteryPercent,
        position: telemetry.position,
        altitudeM: telemetry.altitudeM,
        headingDeg: telemetry.headingDeg,
      });
      bus.emit('drone.telemetry', {
        droneId,
        state: telemetry.state,
        batteryPercent: telemetry.batteryPercent,
        latitude: telemetry.position.latitude,
        longitude: telemetry.position.longitude,
        altitudeM: telemetry.altitudeM,
        headingDeg: telemetry.headingDeg,
        at: Date.now(),
      });

      await this.advanceMission(getDrone(droneId)!, entry, telemetry);
    }
  }

  private async advanceMission(
    drone: Drone,
    entry: Attached,
    telemetry: ReturnType<DroneAdapter['telemetry']>,
  ): Promise<void> {
    const mission = activeMission(drone.id);
    if (!mission) return;

    const startedAt = mission.launchedAt ?? mission.authorisedAt ?? mission.proposedAt;

    if (mission.status === 'flying') {
      const verdict = inFlightCheck({
        drone,
        position: telemetry.position,
        altitudeM: telemetry.altitudeM,
        batteryPercent: telemetry.batteryPercent,
        linkOk: telemetry.linkOk,
        missionStartedAt: startedAt,
      });

      if (verdict.mustReturn) {
        await entry.adapter.returnHome();
        setMissionStatus(mission.id, 'returning', verdict.reason);
        logMission({
          missionId: mission.id,
          kind: 'recall',
          position: telemetry.position,
          batteryPercent: telemetry.batteryPercent,
          detail: verdict.reason,
        });
        const event = createEvent({
          cameraId: null,
          type: 'drone.recall',
          severity: 'warning',
          message: `${drone.name} returning: ${verdict.reason}`,
          meta: { missionId: mission.id },
        });
        bus.emit('event.new', event);
        bus.emit('drone.mission', getMission(mission.id)!);
        return;
      }

      // Arrival is worth one line in the log, not one a second for as long as
      // the aircraft holds station.
      const toTarget = distanceMetres(telemetry.position, mission.target);
      const arrivalKey = `${mission.id}:${mission.targetLabel}`;
      if (telemetry.state === 'on_station' && toTarget <= ON_STATION_M && !entry.arrivals.has(arrivalKey)) {
        entry.arrivals.add(arrivalKey);
        logMission({
          missionId: mission.id,
          kind: 'on-station',
          position: telemetry.position,
          altitudeM: telemetry.altitudeM,
          batteryPercent: telemetry.batteryPercent,
          detail: `over ${mission.targetLabel}`,
        });
      }
    }

    // Landing back on the pad ends the mission, however it got there.
    if (telemetry.state === 'docked' && (mission.status === 'returning' || mission.status === 'flying')) {
      const outcome = mission.outcome || 'returned and landed';
      setMissionStatus(mission.id, 'complete', outcome);
      retaskCounts.delete(mission.id);
      retaskCapNoted.delete(mission.id);
      entry.arrivals.clear();
      logMission({
        missionId: mission.id,
        kind: 'landed',
        position: telemetry.position,
        batteryPercent: telemetry.batteryPercent,
        detail: outcome,
      });
      const event = createEvent({
        cameraId: null,
        type: 'drone.landed',
        severity: 'info',
        message: `${drone.name} landed — ${outcome}`,
        meta: { missionId: mission.id, distanceM: Math.round(mission.distanceM) },
      });
      bus.emit('event.new', event);
      bus.emit('drone.mission', getMission(mission.id)!);
      log.info(`mission ${mission.id} complete: ${outcome}`);
    }
  }
}

export const droneManager = new DroneManager();
export { anyMissionInFlight };
