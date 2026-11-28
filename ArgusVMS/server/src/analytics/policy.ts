import { readSetting, writeSetting } from '../db/index.js';

/**
 * System-level analytics policy.
 *
 * Face recognition is off until somebody turns it on deliberately: identifying
 * people by their face is a different undertaking from watching a camera, and
 * in several jurisdictions it needs a stated basis, notice, and in some cases
 * consent before it may run at all. The switch, the purpose text and the
 * retention limits live here so there is one place that answers "what is this
 * system allowed to do".
 */
export interface AnalyticsPolicy {
  /** Master switch for all biometric processing. */
  faceEnabled: boolean;
  /** Days a face detection and its template are kept. */
  faceRetentionDays: number;
  /** Days a plate read is kept. */
  plateRetentionDays: number;
  /** Longest a watchlist entry may live before it must be renewed. */
  maxEntryDays: number;
  /** Notice shown in the UI and intended for on-site signage. */
  noticeText: string;
  /** Which plate detector to use: auto, neural or gradient. */
  plateDetector: 'auto' | 'neural' | 'gradient';
}

const DEFAULTS: AnalyticsPolicy = {
  faceEnabled: false,
  faceRetentionDays: 7,
  plateRetentionDays: 30,
  maxEntryDays: 365,
  noticeText:
    'This site operates video analytics. Ask the operator for the privacy notice '
    + 'covering what is recorded, why, and how long it is kept.',
  plateDetector: 'auto',
};

function readDetector(): AnalyticsPolicy['plateDetector'] {
  const raw = readSetting('analytics.plate.detector', 'auto');
  return raw === 'neural' || raw === 'gradient' ? raw : 'auto';
}

export function readPolicy(): AnalyticsPolicy {
  return {
    faceEnabled: readSetting('analytics.face.enabled', '0') === '1',
    faceRetentionDays: Number(readSetting('analytics.face.retentionDays', String(DEFAULTS.faceRetentionDays))),
    plateRetentionDays: Number(readSetting('analytics.plate.retentionDays', String(DEFAULTS.plateRetentionDays))),
    maxEntryDays: Number(readSetting('analytics.face.maxEntryDays', String(DEFAULTS.maxEntryDays))),
    noticeText: readSetting('analytics.notice', DEFAULTS.noticeText),
    plateDetector: readDetector(),
  };
}

export function writePolicy(policy: Partial<AnalyticsPolicy>): AnalyticsPolicy {
  const current = readPolicy();
  const next = { ...current, ...policy };
  // Retention is a ceiling, not a suggestion: refuse values that would keep
  // biometric data indefinitely.
  next.faceRetentionDays = Math.min(365, Math.max(1, Math.round(next.faceRetentionDays)));
  next.plateRetentionDays = Math.min(730, Math.max(1, Math.round(next.plateRetentionDays)));
  next.maxEntryDays = Math.min(1095, Math.max(1, Math.round(next.maxEntryDays)));

  writeSetting('analytics.face.enabled', next.faceEnabled ? '1' : '0');
  writeSetting('analytics.face.retentionDays', String(next.faceRetentionDays));
  writeSetting('analytics.plate.retentionDays', String(next.plateRetentionDays));
  writeSetting('analytics.face.maxEntryDays', String(next.maxEntryDays));
  writeSetting('analytics.notice', next.noticeText);
  writeSetting('analytics.plate.detector', next.plateDetector);
  return next;
}
