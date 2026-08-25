import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import {
  bearingDegrees, destination, distanceMetres, isValidLatLon, toLocalMetres, withinCurfew, withinRadius,
} from '../src/util/geo.js';

const SITE = { latitude: 51.48, longitude: -0.61 };

describe('distance and bearing', () => {
  test('a point is no distance from itself', () => {
    assert.equal(distanceMetres(SITE, SITE), 0);
  });

  test('travelling a distance along a bearing lands that distance away', () => {
    for (const bearing of [0, 45, 90, 180, 275, 359]) {
      for (const metres of [10, 130, 500, 2000]) {
        const there = destination(SITE, bearing, metres);
        assert.ok(
          Math.abs(distanceMetres(SITE, there) - metres) < 0.5,
          `${metres} m on ${bearing}° came back as ${distanceMetres(SITE, there)}`,
        );
      }
    }
  });

  test('the bearing back is the bearing out, reversed', () => {
    const there = destination(SITE, 70, 240);
    assert.ok(Math.abs(bearingDegrees(SITE, there) - 70) < 0.5);
    const back = (bearingDegrees(there, SITE) + 180) % 360;
    assert.ok(Math.abs(back - 70) < 0.5, `reverse bearing was ${back}`);
  });

  test('north is positive north, east is positive east', () => {
    const north = toLocalMetres(SITE, destination(SITE, 0, 100));
    assert.ok(north.north > 99 && north.north < 101, `north was ${north.north}`);
    assert.ok(Math.abs(north.east) < 1);

    const east = toLocalMetres(SITE, destination(SITE, 90, 100));
    assert.ok(east.east > 99 && east.east < 101, `east was ${east.east}`);
    assert.ok(Math.abs(east.north) < 1);
  });

  test('the geofence is a circle about the dock', () => {
    assert.equal(withinRadius(SITE, destination(SITE, 30, 499), 500), true);
    assert.equal(withinRadius(SITE, destination(SITE, 30, 501), 500), false);
  });
});

describe('position validity', () => {
  test('null island is treated as unset, because that is what it always is', () => {
    assert.equal(isValidLatLon({ latitude: 0, longitude: 0 }), false);
  });

  test('out of range or missing coordinates are refused', () => {
    assert.equal(isValidLatLon({ latitude: 91, longitude: 0 }), false);
    assert.equal(isValidLatLon({ latitude: 0, longitude: 181 }), false);
    assert.equal(isValidLatLon({ latitude: Number.NaN, longitude: 12 }), false);
  });

  test('a real position is accepted', () => {
    assert.equal(isValidLatLon(SITE), true);
  });
});

describe('curfew', () => {
  const on = (hour: number, minute = 0) => new Date(2026, 7, 24, hour, minute).getTime();

  test('an ordinary daytime window', () => {
    assert.equal(withinCurfew(on(9), 6 * 60, 22 * 60), true);
    assert.equal(withinCurfew(on(23), 6 * 60, 22 * 60), false);
    assert.equal(withinCurfew(on(5, 59), 6 * 60, 22 * 60), false);
  });

  test('a window that wraps past midnight', () => {
    // Night patrol: 22:00 to 05:00.
    assert.equal(withinCurfew(on(23), 22 * 60, 5 * 60), true);
    assert.equal(withinCurfew(on(3), 22 * 60, 5 * 60), true);
    assert.equal(withinCurfew(on(12), 22 * 60, 5 * 60), false);
  });

  test('the default window permits any hour', () => {
    for (const hour of [0, 6, 13, 23]) assert.equal(withinCurfew(on(hour), 0, 1440), true);
  });
});
