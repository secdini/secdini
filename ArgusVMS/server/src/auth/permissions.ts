/**
 * Permission model. A role holds a list of these strings, plus an optional tag
 * scope that narrows which cameras the role can see at all. `*` grants
 * everything and is reserved for the built-in Administrator role.
 */
export const PERMISSIONS = [
  'camera.view',
  'camera.manage',
  'video.live',
  'video.playback',
  'video.export',
  'ptz.control',
  'events.view',
  'events.ack',
  'analytics.view',
  'analytics.search',
  'analytics.face',
  'analytics.enroll',
  'analytics.manage',
  'access.view',
  'access.manage',
  'drone.view',
  'drone.launch',
  'drone.control',
  'drone.manage',
  'bookmarks.view',
  'bookmarks.manage',
  'investigations.view',
  'investigations.manage',
  'layouts.share',
  'users.manage',
  'roles.manage',
  'system.manage',
  'audit.view',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const PERMISSION_LABELS: Record<Permission, string> = {
  'camera.view': 'See cameras in the tree',
  'camera.manage': 'Add, edit and remove cameras',
  'video.live': 'Watch live video',
  'video.playback': 'Search and watch recorded video',
  'video.export': 'Export recorded video',
  'ptz.control': 'Drive PTZ cameras',
  'events.view': 'See the event and alarm log',
  'events.ack': 'Acknowledge events and alarms',
  'analytics.view': 'See detections and watchlist hits',
  'analytics.search': 'Search the detection database, including plate reads',
  'analytics.face': 'See and search face detections and biometric matches',
  'analytics.enroll': 'Add and edit watchlist entries, including face templates',
  'analytics.manage': 'Turn analytics engines on or off and set system biometric policy',
  'access.view': 'See gates, tags and access events',
  'access.manage': 'Configure gates and the tag register',
  'drone.view': 'See aircraft, missions and live telemetry',
  'drone.launch': 'Authorise a flight — the authorising user owns it',
  'drone.control': 'Retask, recall and abort a flight in progress',
  'drone.manage': 'Configure aircraft, their limits and dispatch rules',
  'bookmarks.view': 'See bookmarks',
  'bookmarks.manage': 'Create, edit and delete bookmarks',
  'investigations.view': 'See investigations',
  'investigations.manage': 'Create and edit investigations',
  'layouts.share': 'Publish layouts to other users',
  'users.manage': 'Manage user accounts',
  'roles.manage': 'Manage roles and permissions',
  'system.manage': 'Change system settings and storage',
  'audit.view': 'Read the audit trail',
};

export function hasPermission(granted: readonly string[], needed: Permission): boolean {
  return granted.includes('*') || granted.includes(needed);
}

export const BUILTIN_ROLES: Array<{
  name: string;
  description: string;
  permissions: string[];
}> = [
  {
    name: 'Administrator',
    description: 'Unrestricted access to every part of the system.',
    permissions: ['*'],
  },
  {
    name: 'Supervisor',
    description: 'Full operational access including export and event handling, but no user administration.',
    permissions: [
      'camera.view', 'camera.manage', 'video.live', 'video.playback', 'video.export',
      'ptz.control', 'events.view', 'events.ack', 'bookmarks.view', 'bookmarks.manage',
      'investigations.view', 'investigations.manage', 'layouts.share', 'audit.view',
      'analytics.view', 'analytics.search', 'analytics.face', 'analytics.enroll',
      'access.view', 'access.manage', 'drone.view', 'drone.launch', 'drone.control',
    ],
  },
  {
    name: 'Operator',
    description: 'Day-to-day monitoring: live, playback, PTZ, bookmarks, acknowledgements and plate '
      + 'search. Can recall an aircraft but not authorise a launch, and cannot identify people.',
    permissions: [
      'camera.view', 'video.live', 'video.playback', 'ptz.control', 'events.view',
      'events.ack', 'bookmarks.view', 'bookmarks.manage', 'investigations.view',
      'analytics.view', 'analytics.search', 'access.view', 'drone.view', 'drone.control',
    ],
  },
  {
    name: 'Viewer',
    description: 'Live video only. Cannot control cameras or reach recorded video.',
    permissions: ['camera.view', 'video.live', 'events.view', 'bookmarks.view'],
  },
];
