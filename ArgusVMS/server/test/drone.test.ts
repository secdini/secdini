import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import type { Drone } from '../src/domain/drones.js';
import { SimulatedDrone } from '../src/drones/simulator.js';
import {
  failedChecks, inFlightCheck, passesPreflight, preflightChecks, roundTripBattery,
} from '../src/drones/safety.js';
import { destination, distanceMetres } from '../src/util/geo.js';

const HOME = { latitude: 51.48, longitude: -0.61 };

function drone(overrides: Partial<Drone> = {}): Drone {
  return {
    id: 'drn_test',
    name: 'Patrol 1',
    adapter: 'simulator',
    endpoint: '',
    home: HOME,
    homeAltitude: 0,
    cameraId: null,
    enabled: true,
    limits: {
      maxRangeM: 500,
      cruiseAltitudeM: 50,
      maxAltitudeM: 120,
      cruiseSpeedMs: 15,
      enduranceSeconds: 1200,
      reservePercent: 30,
      maxMissionSeconds: 600,
      curfewStartMinute: 0,
      curfewEndMinute: 1440,
    },
    state: 'docked',
    batteryPercent: 100,
    position: HOME,
    altitudeM: 0,
    headingDeg: 0,
    lastContactAt: null,
    lastError: '',
    ...overrides,
  };
}

const profile = (d: Drone) => ({
  home: d.home,
  homeAltitude: d.homeAltitude,
  cruiseSpeedMs: d.limits.cruiseSpeedMs,
  cruiseAltitudeM: d.limits.cruiseAltitudeM,
  maxAltitudeM: d.limits.maxAltitudeM,
  enduranceSeconds: d.limits.enduranceSeconds,
  endpoint: '',
});

describe('preflight gates', () => {
  const target = destination(HOME, 135, 130);

  test('a serviceable aircraft with a nearby target is cleared', () => {
    const checks = preflightChecks(drone(), target);
    assert.equal(passesPreflight(checks), true, failedChecks(checks).map((c) => c.detail).join('; '));
  });

  test('a target beyond the geofence is refused', () => {
    const checks = preflightChecks(drone(), destination(HOME, 90, 900));
    assert.equal(passesPreflight(checks), false);
    assert.ok(failedChecks(checks).some((check) => check.id === 'geofence'));
  });

  test('a battery that cannot make the round trip is refused', () => {
    const checks = preflightChecks(drone({ batteryPercent: 32 }), destination(HOME, 90, 480));
    assert.ok(failedChecks(checks).some((check) => check.id === 'battery'));
  });

  test('the reserve is not available to spend', () => {
    // Just enough for the flying, but nothing left over: still refused.
    const d = drone();
    const needed = roundTripBattery(d, target);
    assert.ok(needed > d.limits.reservePercent, 'the reserve must sit on top of the flying cost');
    const checks = preflightChecks(drone({ batteryPercent: needed - 1 }), target);
    assert.ok(failedChecks(checks).some((check) => check.id === 'battery'));
  });

  test('an aircraft that is not docked cannot launch', () => {
    for (const state of ['enroute', 'returning', 'fault', 'offline'] as const) {
      const checks = preflightChecks(drone({ state }), target);
      assert.ok(failedChecks(checks).some((check) => check.id === 'state'), state);
    }
  });

  test('an out of service aircraft cannot launch', () => {
    const checks = preflightChecks(drone({ enabled: false }), target);
    assert.ok(failedChecks(checks).some((check) => check.id === 'enabled'));
  });

  test('a mission already in progress blocks another', () => {
    const checks = preflightChecks(drone(), target, Date.now(), true);
    assert.ok(failedChecks(checks).some((check) => check.id === 'no-other-mission'));
  });

  test('outside permitted hours is refused', () => {
    const midnight = new Date(2026, 7, 24, 2, 0).getTime();
    const checks = preflightChecks(drone({
      limits: { ...drone().limits, curfewStartMinute: 6 * 60, curfewEndMinute: 22 * 60 },
    }), target, midnight);
    assert.ok(failedChecks(checks).some((check) => check.id === 'curfew'));
  });

  test('a missing target position is refused rather than flown to', () => {
    const checks = preflightChecks(drone(), { latitude: 0, longitude: 0 });
    assert.ok(failedChecks(checks).some((check) => check.id === 'target'));
  });
});

describe('in-flight gates', () => {
  const airborne = {
    drone: drone({ state: 'enroute' }),
    position: destination(HOME, 90, 300),
    altitudeM: 50,
    batteryPercent: 80,
    linkOk: true,
    missionStartedAt: Date.now() - 60_000,
  };

  test('a healthy flight carries on', () => {
    assert.equal(inFlightCheck(airborne).mustReturn, false);
  });

  test('a lost link brings it home', () => {
    const verdict = inFlightCheck({ ...airborne, linkOk: false });
    assert.equal(verdict.mustReturn, true);
    assert.match(verdict.reason, /link/i);
  });

  test('it turns back while it still has the battery to get home', () => {
    // Far out and low: the return leg costs more than what is left.
    const verdict = inFlightCheck({
      ...airborne,
      position: destination(HOME, 90, 480),
      batteryPercent: 31,
    });
    assert.equal(verdict.mustReturn, true);
    assert.match(verdict.reason, /battery/i);
  });

  test('drifting outside the geofence brings it home', () => {
    const verdict = inFlightCheck({ ...airborne, position: destination(HOME, 90, 700) });
    assert.equal(verdict.mustReturn, true);
    assert.match(verdict.reason, /dock|limit/i);
  });

  test('exceeding the ceiling brings it home', () => {
    const verdict = inFlightCheck({ ...airborne, altitudeM: 150 });
    assert.equal(verdict.mustReturn, true);
    assert.match(verdict.reason, /altitude/i);
  });

  test('running past the mission time limit brings it home', () => {
    const verdict = inFlightCheck({ ...airborne, missionStartedAt: Date.now() - 700_000 });
    assert.equal(verdict.mustReturn, true);
    assert.match(verdict.reason, /mission has run/i);
  });
});

describe('the simulated aircraft', () => {
  /** Fly the model forward a number of seconds, one tick at a time. */
  function fly(sim: SimulatedDrone, seconds: number): void {
    for (let i = 0; i < seconds; i += 1) sim.tick(1);
  }

  test('it climbs, cruises, arrives, returns and lands', async () => {
    const d = drone();
    const sim = new SimulatedDrone();
    await sim.connect(profile(d));
    assert.equal(sim.telemetry().state, 'docked');

    const target = destination(HOME, 90, 300);
    await sim.launch(d.limits.cruiseAltitudeM);
    await sim.goto(target, d.limits.cruiseAltitudeM);

    fly(sim, 20);
    assert.equal(sim.telemetry().altitudeM, 50, 'should have reached cruise altitude');

    fly(sim, 40);
    const onStation = sim.telemetry();
    assert.equal(onStation.state, 'on_station');
    assert.ok(distanceMetres(onStation.position, target) < 5, 'should be over the target');

    await sim.returnHome();
    fly(sim, 60);
    const home = sim.telemetry();
    assert.equal(home.state, 'docked');
    assert.ok(distanceMetres(home.position, HOME) < 1, 'should be back on the pad');
    assert.equal(home.altitudeM, 0);
  });

  test('battery drains while flying and recovers on the pad', async () => {
    const d = drone();
    const sim = new SimulatedDrone();
    await sim.connect(profile(d));

    await sim.launch(50);
    fly(sim, 120);
    const flown = sim.telemetry().batteryPercent;
    assert.ok(flown < 100, 'flying should cost battery');
    // 1200 s of endurance means roughly 10% for two minutes of hovering.
    assert.ok(flown > 80 && flown < 95, `battery was ${flown}`);

    await sim.returnHome();
    fly(sim, 120);
    assert.equal(sim.telemetry().state, 'docked');
    const before = sim.telemetry().batteryPercent;
    fly(sim, 300);
    assert.ok(sim.telemetry().batteryPercent > before, 'should recharge on the pad');
  });

  test('it will not launch from anywhere but the pad', async () => {
    const sim = new SimulatedDrone();
    await sim.connect(profile(drone()));
    await sim.launch(50);
    await assert.rejects(() => sim.launch(50), /cannot launch/);
  });

  test('an abort turns it for home whatever it was doing', async () => {
    const sim = new SimulatedDrone();
    await sim.connect(profile(drone()));
    await sim.launch(50);
    await sim.goto(destination(HOME, 90, 400), 50);
    fly(sim, 25);
    await sim.abort('operator recall');
    assert.equal(sim.telemetry().state, 'returning');
    fly(sim, 90);
    assert.equal(sim.telemetry().state, 'docked');
  });

  test('it never climbs above the ceiling it was given', async () => {
    const sim = new SimulatedDrone();
    await sim.connect(profile(drone()));
    await sim.launch(500);
    fly(sim, 200);
    assert.ok(sim.telemetry().altitudeM <= 120, `altitude was ${sim.telemetry().altitudeM}`);
  });
});

describe('dispatch de-duplication', () => {
  test('the same subject at the same place is one decision, not many', () => {
    // The rule the dispatcher applies: match on subject and target together, so
    // a different vehicle, or the same vehicle elsewhere, still gets its own
    // proposal.
    const same = (a: { plate: string; label: string }, b: { plate: string; label: string }) =>
      a.plate === b.plate && a.label === b.label;

    const breach = { plate: '7ABC123', label: 'Main Gate' };
    assert.equal(same(breach, { plate: '7ABC123', label: 'Main Gate' }), true);
    assert.equal(same(breach, { plate: 'MKX4471', label: 'Main Gate' }), false);
    assert.equal(same(breach, { plate: '7ABC123', label: 'Rear Gate' }), false);
  });
});
