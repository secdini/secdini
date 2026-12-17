import { segmentsInRange } from '../domain/segments.js';
import type { Segment } from '../domain/types.js';

export interface VodPlaylist {
  body: string;
  /** Seconds into the playlist that correspond to the requested start time. */
  seekOffset: number;
  firstSegmentStart: number;
  segmentCount: number;
}

/** Gaps below this are treated as continuous; above it the playlist breaks. */
const CONTINUITY_TOLERANCE_MS = 1500;

function segmentUri(segment: Segment, token: string | null): string {
  const base = `/api/media/rec/${segment.file}`;
  return token ? `${base}?t=${encodeURIComponent(token)}` : base;
}

/**
 * Recorded video is served to the browser as a synthetic VOD playlist stitched
 * out of the archive index. Nothing is transcoded or copied: the same MPEG-TS
 * files ffmpeg wrote are listed with their real durations, with a
 * discontinuity wherever the camera was down.
 */
export function buildVodPlaylist(
  cameraId: string,
  from: number,
  to: number,
  token: string | null,
): VodPlaylist {
  const segments = segmentsInRange(cameraId, from, to);
  if (segments.length === 0) {
    return {
      body: '#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:1\n#EXT-X-ENDLIST\n',
      seekOffset: 0,
      firstSegmentStart: from,
      segmentCount: 0,
    };
  }

  const first = segments[0]!;
  const target = Math.ceil(Math.max(...segments.map((s) => s.durationMs)) / 1000);

  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-INDEPENDENT-SEGMENTS',
    `#EXT-X-TARGETDURATION:${Math.max(1, target)}`,
    '#EXT-X-MEDIA-SEQUENCE:0',
  ];

  let previousEnd: number | null = null;
  for (const segment of segments) {
    if (previousEnd !== null && segment.startedAt - previousEnd > CONTINUITY_TOLERANCE_MS) {
      lines.push('#EXT-X-DISCONTINUITY');
    }
    if (previousEnd === null || segment.startedAt - previousEnd > CONTINUITY_TOLERANCE_MS) {
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(segment.startedAt).toISOString()}`);
    }
    lines.push(`#EXTINF:${(segment.durationMs / 1000).toFixed(3)},`);
    lines.push(segmentUri(segment, token));
    previousEnd = segment.endedAt;
  }
  lines.push('#EXT-X-ENDLIST', '');

  return {
    body: lines.join('\n'),
    seekOffset: Math.max(0, (from - first.startedAt) / 1000),
    firstSegmentStart: first.startedAt,
    segmentCount: segments.length,
  };
}
