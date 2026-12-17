import { createHash, randomBytes } from 'node:crypto';
import { all, get, run } from '../db/index.js';
import type { CameraRow, PtzPreset } from '../domain/types.js';
import { newId } from '../util/ids.js';
import { logger } from '../util/log.js';

const log = logger('ptz');

export interface PtzVector {
  pan: number;
  tilt: number;
  zoom: number;
}

export interface PtzPosition extends PtzVector {
  moving: boolean;
  updatedAt: number;
}

const positions = new Map<string, PtzPosition>();

export function ptzPosition(cameraId: string): PtzPosition {
  return positions.get(cameraId) ?? { pan: 0, tilt: 0, zoom: 0, moving: false, updatedAt: 0 };
}

const clamp = (value: number, min = -1, max = 1): number => Math.min(max, Math.max(min, value));

/* ------------------------------- ONVIF ---------------------------------- */

/**
 * WS-Security UsernameToken with a password digest, which is what ONVIF
 * Profile S devices expect on PTZ calls.
 */
function securityHeader(username: string, password: string): string {
  const nonce = randomBytes(16);
  const created = new Date().toISOString();
  const digest = createHash('sha1')
    .update(Buffer.concat([nonce, Buffer.from(created, 'utf8'), Buffer.from(password, 'utf8')]))
    .digest('base64');
  return `<s:Header>
    <Security s:mustUnderstand="1" xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
      <UsernameToken>
        <Username>${escapeXml(username)}</Username>
        <Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">${digest}</Password>
        <Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">${nonce.toString('base64')}</Nonce>
        <Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">${created}</Created>
      </UsernameToken>
    </Security>
  </s:Header>`;
}

function escapeXml(value: string): string {
  return value.replace(/[<>&'"]/g, (char) => (
    { '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[char]!
  ));
}

async function soap(camera: CameraRow, body: string): Promise<string> {
  const envelope = `<?xml version="1.0" encoding="UTF-8"?>
<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"
            xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"
            xmlns:tt="http://www.onvif.org/ver10/schema"
            xmlns:trt="http://www.onvif.org/ver10/media/wsdl">
  ${camera.username ? securityHeader(camera.username, camera.password) : ''}
  <s:Body>${body}</s:Body>
</s:Envelope>`;

  const response = await fetch(camera.ptz_url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' },
    body: envelope,
    signal: AbortSignal.timeout(6000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`ONVIF ${response.status}: ${text.slice(0, 200)}`);
  return text;
}

const profileCache = new Map<string, string>();

async function profileToken(camera: CameraRow): Promise<string> {
  const cached = profileCache.get(camera.id);
  if (cached) return cached;
  const text = await soap(camera, '<trt:GetProfiles/>');
  const match = /token="([^"]+)"/.exec(text);
  const token = match?.[1] ?? 'Profile_1';
  profileCache.set(camera.id, token);
  return token;
}

/* ------------------------------ operations ------------------------------- */

export async function continuousMove(camera: CameraRow, vector: PtzVector, speed = 1): Promise<void> {
  const move: PtzVector = {
    pan: clamp(vector.pan) * clamp(speed, 0.05, 1),
    tilt: clamp(vector.tilt) * clamp(speed, 0.05, 1),
    zoom: clamp(vector.zoom) * clamp(speed, 0.05, 1),
  };
  const current = ptzPosition(camera.id);
  positions.set(camera.id, {
    pan: clamp(current.pan + move.pan * 0.08),
    tilt: clamp(current.tilt + move.tilt * 0.08),
    zoom: clamp(current.zoom + move.zoom * 0.08, 0, 1),
    moving: move.pan !== 0 || move.tilt !== 0 || move.zoom !== 0,
    updatedAt: Date.now(),
  });

  if (camera.ptz_kind !== 'onvif') return;
  const token = await profileToken(camera);
  await soap(camera, `<tptz:ContinuousMove>
      <tptz:ProfileToken>${escapeXml(token)}</tptz:ProfileToken>
      <tptz:Velocity>
        <tt:PanTilt x="${move.pan}" y="${move.tilt}"/>
        <tt:Zoom x="${move.zoom}"/>
      </tptz:Velocity>
    </tptz:ContinuousMove>`);
}

export async function stopMove(camera: CameraRow): Promise<void> {
  const current = ptzPosition(camera.id);
  positions.set(camera.id, { ...current, moving: false, updatedAt: Date.now() });
  if (camera.ptz_kind !== 'onvif') return;
  const token = await profileToken(camera);
  await soap(camera, `<tptz:Stop>
      <tptz:ProfileToken>${escapeXml(token)}</tptz:ProfileToken>
      <tptz:PanTilt>true</tptz:PanTilt>
      <tptz:Zoom>true</tptz:Zoom>
    </tptz:Stop>`);
}

export async function gotoPreset(camera: CameraRow, preset: PtzPreset): Promise<void> {
  positions.set(camera.id, {
    pan: preset.pan, tilt: preset.tilt, zoom: preset.zoom, moving: false, updatedAt: Date.now(),
  });
  if (camera.ptz_kind !== 'onvif') return;
  const token = await profileToken(camera);
  await soap(camera, `<tptz:GotoPreset>
      <tptz:ProfileToken>${escapeXml(token)}</tptz:ProfileToken>
      <tptz:PresetToken>${preset.number}</tptz:PresetToken>
    </tptz:GotoPreset>`).catch((error) => {
    log.warn(`goto preset failed on ${camera.name}`, error);
    throw error;
  });
}

/* -------------------------------- presets -------------------------------- */

interface PresetRow {
  id: string;
  camera_id: string;
  number: number;
  name: string;
  pan: number;
  tilt: number;
  zoom: number;
}

const mapPreset = (row: PresetRow): PtzPreset => ({
  id: row.id,
  cameraId: row.camera_id,
  number: row.number,
  name: row.name,
  pan: row.pan,
  tilt: row.tilt,
  zoom: row.zoom,
});

export function listPresets(cameraId: string): PtzPreset[] {
  return all<PresetRow>('SELECT * FROM ptz_presets WHERE camera_id = ? ORDER BY number', cameraId)
    .map(mapPreset);
}

export function getPreset(id: string): PtzPreset | undefined {
  const row = get<PresetRow>('SELECT * FROM ptz_presets WHERE id = ?', id);
  return row ? mapPreset(row) : undefined;
}

export function savePreset(cameraId: string, input: { number?: number; name: string }): PtzPreset {
  const position = ptzPosition(cameraId);
  const number = input.number ?? nextPresetNumber(cameraId);
  const existing = get<PresetRow>(
    'SELECT * FROM ptz_presets WHERE camera_id = ? AND number = ?', cameraId, number,
  );
  if (existing) {
    run(
      'UPDATE ptz_presets SET name = ?, pan = ?, tilt = ?, zoom = ? WHERE id = ?',
      input.name, position.pan, position.tilt, position.zoom, existing.id,
    );
    return getPreset(existing.id)!;
  }
  const id = newId('pst');
  run(
    'INSERT INTO ptz_presets (id, camera_id, number, name, pan, tilt, zoom, created_at) VALUES (?,?,?,?,?,?,?,?)',
    id, cameraId, number, input.name, position.pan, position.tilt, position.zoom, Date.now(),
  );
  return getPreset(id)!;
}

export function deletePreset(id: string): boolean {
  return run('DELETE FROM ptz_presets WHERE id = ?', id).changes > 0;
}

function nextPresetNumber(cameraId: string): number {
  const row = get<{ n: number | null }>(
    'SELECT MAX(number) AS n FROM ptz_presets WHERE camera_id = ?', cameraId,
  );
  return (row?.n ?? 0) + 1;
}
