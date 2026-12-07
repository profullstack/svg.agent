import { serve } from '@hono/node-server';
import { open } from './db.js';
import { NAME } from './version.js';

open();
const { app } = await import('./app.js');
const { recoverJobs } = await import('./features.js');
recoverJobs();

const port = Number(process.env.PORT || 8080);
const hostname = process.env.HOST || '0.0.0.0';
serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`${NAME} listening on http://${hostname}:${port}`);
});
