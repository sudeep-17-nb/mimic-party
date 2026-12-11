import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './config.js';
import { seedAdmin } from './db.js';
import { api } from './routes.js';
import { attachGame } from './game.js';

await seedAdmin();
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"],
    mediaSrc: ["'self'", 'blob:'], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'", 'ws:', 'wss:'],
    upgradeInsecureRequests: null,
  } },
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));
if (config.corsOrigins.length) app.use('/api', cors({ origin: config.corsOrigins }));
app.use('/api', api);
if (fs.existsSync(config.clientDist)) {
  app.use(express.static(config.clientDist, { maxAge: '1h' }));
  app.get(/^\/(?!api|socket\.io).*/, (_q, r) => r.sendFile(path.join(config.clientDist, 'index.html')));
}
const server = http.createServer(app);
attachGame(server);
server.listen(config.port, () => console.log(`Mimic Mania server on :${config.port}`));
