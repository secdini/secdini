import { parentPort } from 'node:worker_threads';
import { FaceEngine } from './face/engine.js';
import { PlateEngine } from './plate/engine.js';
import type { DetectedObject } from './types.js';
import type { WithoutId, WorkerReply, WorkerRequest } from './protocol.js';

/**
 * Recognition, in a thread of its own.
 *
 * Reading a plate costs around 120 ms and a face around 1.4 s, all of it
 * synchronous inside WebAssembly. On the main thread that time is time the
 * server cannot answer anything — measured at a 1.3 s p99 on a trivial endpoint
 * with face recognition on. Here it holds up nothing but itself.
 *
 * Nothing in this file may reach the database. The engines were given their
 * policy as arguments for that reason: importing the catalogue here would open
 * a second handle onto the same file and re-run its migrations.
 */
const plate = new PlateEngine();
const face = new FaceEngine();

async function handle(request: WorkerRequest): Promise<WithoutId<WorkerReply>> {
  switch (request.op) {
    case 'status': {
      const [plateState, faceState, detectors] = await Promise.all([
        plate.ready(),
        face.ready(request.policy.faceEnabled),
        plate.detectors(),
      ]);
      return { ok: true, status: { plate: plateState, face: faceState, detectors } };
    }
    case 'analyse': {
      const frame = { cameraId: request.cameraId, at: request.at, jpeg: Buffer.from(request.jpeg) };
      const detections: DetectedObject[] = [];
      if (request.plate) {
        detections.push(...await plate.analyse(frame, {
          ...request.plate,
          detector: request.policy.plateDetector,
        }));
      }
      if (request.face) {
        detections.push(...await face.analyse(frame, {
          ...request.face,
          enabled: request.policy.faceEnabled,
        }));
      }
      return { ok: true, detections };
    }
    default:
      return { ok: false, error: `unknown operation ${(request as { op: string }).op}` };
  }
}

parentPort?.on('message', (request: WorkerRequest) => {
  handle(request)
    .then((reply) => parentPort!.postMessage({ ...reply, id: request.id }))
    .catch((error: unknown) => parentPort!.postMessage({
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }));
});
