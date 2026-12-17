import { readSetting, writeSetting } from '../db/index.js';
import { createBookmark } from '../domain/events.js';
import { logger } from '../util/log.js';
import { bus } from './bus.js';

const log = logger('rules');

export interface AlarmRule {
  id: string;
  name: string;
  enabled: boolean;
  /** Event types the rule reacts to, e.g. ["motion", "camera.offline"]. */
  eventTypes: string[];
  /** Empty means every camera. */
  cameraIds: string[];
  minSeverity: 'info' | 'warning' | 'alarm' | 'critical';
  actions: Array<'notify' | 'bookmark'>;
}

const SEVERITY_ORDER = { info: 0, warning: 1, alarm: 2, critical: 3 } as const;
const SETTING_KEY = 'alarm.rules';

const DEFAULT_RULES: AlarmRule[] = [
  {
    id: 'rule_offline',
    name: 'Camera lost',
    enabled: true,
    eventTypes: ['camera.offline'],
    cameraIds: [],
    minSeverity: 'warning',
    actions: ['notify'],
  },
  {
    id: 'rule_motion_bookmark',
    name: 'Bookmark motion',
    enabled: false,
    eventTypes: ['motion'],
    cameraIds: [],
    minSeverity: 'warning',
    actions: ['notify', 'bookmark'],
  },
];

export function listRules(): AlarmRule[] {
  const raw = readSetting(SETTING_KEY, '');
  if (!raw) {
    writeSetting(SETTING_KEY, JSON.stringify(DEFAULT_RULES));
    return DEFAULT_RULES;
  }
  try {
    return JSON.parse(raw) as AlarmRule[];
  } catch {
    return DEFAULT_RULES;
  }
}

export function saveRules(rules: AlarmRule[]): AlarmRule[] {
  writeSetting(SETTING_KEY, JSON.stringify(rules));
  return rules;
}

function matches(rule: AlarmRule, type: string, severity: string, cameraId: string | null): boolean {
  if (!rule.enabled) return false;
  if (rule.eventTypes.length > 0 && !rule.eventTypes.includes(type)) return false;
  if (rule.cameraIds.length > 0 && (!cameraId || !rule.cameraIds.includes(cameraId))) return false;
  const level = SEVERITY_ORDER[severity as keyof typeof SEVERITY_ORDER] ?? 0;
  return level >= SEVERITY_ORDER[rule.minSeverity];
}

/**
 * Rules run on newly created events only. Actions are deliberately modest:
 * raise an alert to connected clients, and optionally pin the footage with a
 * locked bookmark so retention cannot sweep it away.
 */
export function startRuleEngine(): void {
  bus.on('event.new', (event) => {
    for (const rule of listRules()) {
      if (!matches(rule, event.type, event.severity, event.cameraId)) continue;
      if (rule.actions.includes('bookmark') && event.cameraId) {
        try {
          createBookmark({
            cameraId: event.cameraId,
            atTs: event.startedAt,
            durationMs: 60_000,
            name: `${rule.name}: ${event.message || event.type}`,
            description: `Created automatically by rule "${rule.name}".`,
            locked: true,
            createdBy: null,
          });
        } catch (error) {
          log.warn('rule bookmark failed', error);
        }
      }
      if (rule.actions.includes('notify')) {
        bus.emit('event.updated', { ...event, meta: { ...event.meta, rule: rule.name } });
      }
    }
  });
  log.info('rule engine started');
}
