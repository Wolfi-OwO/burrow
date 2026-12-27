/**
 * The worker process: takes queued jobs and runs them, apart from the web server, so its memory and its crashes are its
 * own. Start the API with JOBS_WORKER=external when this runs next to it.
 */
import { validateConfig } from './config/index.ts';
import { getPool } from './database/connection.ts';
import { handBackJobs, startJobs } from './lib/jobs.ts';
import { startDraining } from './lib/lifecycle.ts';
import { logger } from './lib/logger.ts';
import './services/background-jobs.ts';
import './services/file-jobs.ts';
import './services/import-service.ts';

delete process.env.JOBS_WORKER;
validateConfig();
const stopJobs = startJobs();
// The queue's own timers do not hold the process open.
const alive = setInterval(() => undefined, 60_000);
logger.info('worker started');

const shutdown = (signal: string): void => {
    logger.info({ signal }, 'worker shutting down');
    startDraining();
    stopJobs();
    clearInterval(alive);
    void handBackJobs()
        .catch(() => undefined)
        .then(() => getPool().shutdown())
        .finally(() => process.exit(0));
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
