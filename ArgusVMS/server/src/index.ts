import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type ErrorRequestHandler } from 'express';
import { config, ensureDirs } from './config.js';
import { startAnalytics, stopAnalytics } from './analytics/dispatcher.js';
import { authenticate } from './auth/middleware.js';
import { bootstrap, seedDemo } from './db/seed.js';
import { startRuleEngine } from './events/rules.js';
import { reconcileExportsOnBoot } from './media/exporter.js';
import { streamManager } from './media/manager.js';
import { startRecorder, stopRecorder } from './media/recorder.js';
import { startBreachDetection } from './access/breach.js';
import { startAccessSync, stopAccessSync } from './access/sync.js';
import { startDispatch } from './drones/dispatch.js';
import { droneManager } from './drones/manager.js';
import { accessRouter } from './routes/access.js';
import { analyticsRouter } from './routes/analytics.js';
import { droneRouter } from './routes/drones.js';
import { authRouter } from './routes/auth.js';
import { cameraRouter, tagRouter } from './routes/cameras.js';
import { eventRouter } from './routes/events.js';
import { bookmarkRouter } from './routes/bookmarks.js';
import { exportRouter } from './routes/exports.js';
import { investigationRouter } from './routes/investigations.js';
import { layoutRouter, roleRouter, systemRouter, userRouter } from './routes/admin.js';
import { mediaRouter } from './routes/media.js';
import { timelineRouter } from './routes/timeline.js';
import { attachWebSocket } from './ws/hub.js';
import { HttpError } from './util/errors.js';
import { logger } from './util/log.js';

const log = logger('server');

ensureDirs();
bootstrap();
if (process.env.ARGUS_DEMO === '1') seedDemo();
reconcileExportsOnBoot();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

app.use(cors({ origin: config.corsOrigin, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(authenticate);

app.get('/api/ping', (_req, res) => {
  res.json({ ok: true, service: 'argus-vms', time: Date.now() });
});

app.use('/api/auth', authRouter);
app.use('/api/cameras', cameraRouter);
app.use('/api/tags', tagRouter);
app.use('/api/media', mediaRouter);
app.use('/api/timeline', timelineRouter);
app.use('/api/events', eventRouter);
app.use('/api/bookmarks', bookmarkRouter);
app.use('/api/exports', exportRouter);
app.use('/api/investigations', investigationRouter);
app.use('/api/users', userRouter);
app.use('/api/roles', roleRouter);
app.use('/api/layouts', layoutRouter);
app.use('/api/system', systemRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/access', accessRouter);
app.use('/api/drones', droneRouter);

// The built client, when there is one: a single origin in production.
const webDist = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../web/dist');
if (fs.existsSync(webDist)) {
  app.use(express.static(webDist, { index: false }));
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.sendFile(path.join(webDist, 'index.html'));
  });
  log.info(`serving web client from ${webDist}`);
}

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'No such endpoint.' });
});

const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message, detail: error.detail });
    return;
  }
  log.error(`unhandled error on ${req.method} ${req.originalUrl}`, error);
  res.status(500).json({ error: 'Internal server error.' });
};
app.use(errorHandler);

const server = http.createServer(app);
attachWebSocket(server);

server.listen(config.port, config.host, () => {
  log.info(`Argus VMS listening on http://${config.host}:${config.port}`);
  streamManager.start();
  startRecorder();
  startRuleEngine();
  void startAnalytics();
  startBreachDetection();
  startAccessSync();
  startDispatch();
  void droneManager.start();
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`${signal} received, shutting down`);
  stopRecorder();
  stopAnalytics();
  stopAccessSync();
  droneManager.stop();
  streamManager.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 8000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => log.error('unhandled rejection', reason));
