import { readSetting, writeSetting } from '../db/index.js';

/**
 * Dispatch policy.
 *
 * `autoLaunch` is deliberately absent. In most jurisdictions a flight needs a
 * remote pilot in command who is responsible for it, and beyond-visual-line-of-
 * sight operation needs specific authorisation; a system that launches on an
 * alarm with nobody accountable is not one an operator can lawfully run. So the
 * automation stops at proposing, and a person authorises.
 */
export interface DispatchPolicy {
  /** Whether events may raise dispatch proposals at all. */
  enabled: boolean;
  /** Event types that raise a proposal. */
  eventTypes: string[];
  /** Seconds a proposal stands before it lapses unauthorised. */
  proposalTtlSeconds: number;
  /** Retask an airborne aircraft when the same vehicle is seen again. */
  pursuitEnabled: boolean;
  /** Notice text for the site, mirroring the analytics one. */
  noticeText: string;
}

const DEFAULTS: DispatchPolicy = {
  enabled: true,
  eventTypes: ['gate.breach', 'gate.forced'],
  proposalTtlSeconds: 120,
  pursuitEnabled: true,
  noticeText:
    'Aerial patrols operate at this site. Flights are authorised individually by a named operator '
    + 'and are logged.',
};

export function readDispatchPolicy(): DispatchPolicy {
  let eventTypes = DEFAULTS.eventTypes;
  try {
    const raw = readSetting('drone.dispatch.eventTypes', '');
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) eventTypes = parsed.filter((entry): entry is string => typeof entry === 'string');
    }
  } catch {
    eventTypes = DEFAULTS.eventTypes;
  }

  return {
    enabled: readSetting('drone.dispatch.enabled', '1') === '1',
    eventTypes,
    proposalTtlSeconds: Number(readSetting('drone.dispatch.ttl', String(DEFAULTS.proposalTtlSeconds))),
    pursuitEnabled: readSetting('drone.dispatch.pursuit', '1') === '1',
    noticeText: readSetting('drone.notice', DEFAULTS.noticeText),
  };
}

export function writeDispatchPolicy(policy: Partial<DispatchPolicy>): DispatchPolicy {
  const next = { ...readDispatchPolicy(), ...policy };
  next.proposalTtlSeconds = Math.min(900, Math.max(15, Math.round(next.proposalTtlSeconds)));

  writeSetting('drone.dispatch.enabled', next.enabled ? '1' : '0');
  writeSetting('drone.dispatch.eventTypes', JSON.stringify(next.eventTypes));
  writeSetting('drone.dispatch.ttl', String(next.proposalTtlSeconds));
  writeSetting('drone.dispatch.pursuit', next.pursuitEnabled ? '1' : '0');
  writeSetting('drone.notice', next.noticeText);
  return next;
}
