import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import cors from 'cors';
import type { CorsOptions } from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';

import { config, validateConfig } from './config/index.ts';
import { loggedRequest } from './lib/log-redaction.ts';
import { logger } from './lib/logger.ts';
import { REVALIDATE, staticCache } from './lib/static-cache.ts';
import { currentTraceId, newTraceId, TRACE_HEADER, traceMiddleware } from './lib/trace.ts';
import { httpRequestDuration } from './lib/metrics.ts';
import { errorHandler, notFound } from './middlewares/error-handler.ts';
import { apiRateLimiter } from './middlewares/rate-limit.ts';
import { sharedDriveRouter } from './routes/shared-drive.routes.ts';
import { authRouter } from './routes/auth.routes.ts';
import { categoryRouter } from './routes/category.routes.ts';
import { chatRouter } from './routes/chat.routes.ts';
import { duplicateRouter } from './routes/duplicate.routes.ts';
import { fileRouter } from './routes/file.routes.ts';
import { healthRouter } from './routes/health.routes.ts';
import { metricsRouter } from './routes/metrics.routes.ts';
import { adminRouter } from './routes/admin.routes.ts';
import { exportDownloadRouter, profileRouter } from './routes/profile.routes.ts';
import { publicShareRouter, shareRouter } from './routes/share.routes.ts';
import { versionRouter } from './routes/version.routes.ts';
import { startUploadSweep } from './lib/chunked-upload.ts';
import { listen } from './lib/cluster.ts';
import { closeStreams, startEventBus } from './lib/events.ts';
import { forgetSessions, SESSION_CHANNEL } from './repository/session.repository.ts';
import { handBackJobs, startJobs } from './lib/jobs.ts';
import { isDraining, startDraining } from './lib/lifecycle.ts';
import { schedulerService } from './services/scheduler-service.ts';
import { isKnownRoute } from './lib/known-routes.ts';
import { PAGES, SEO_ALIASES } from './seo/pages.ts';
import { renderIndex, renderShare } from './seo/render.ts';
import { shareService } from './services/share-service.ts';

/**
 * The one startup file: it configures the app at module scope and only listens when run directly, so a test
 * can `import { app }` without opening a port or a database connection.
 */
export const app = express();

// Caddy terminates TLS and forwards plain HTTP with X-Forwarded-*; `1` trusts exactly that hop. Without it
// req.protocol is always http (breaking the OAuth redirect_uri) and every client shares Caddy's rate-limit key.
app.set('trust proxy', 1);

// Before everything else, so even a request the rest refuses has an id in the log and in the answer.
app.use(traceMiddleware);
// A replica on its way out asks callers not to send their next request over the same connection.
app.use((_req, res, next) => {
    if (isDraining()) res.set('Connection', 'close');
    next();
});

app.use(
    helmet({
        contentSecurityPolicy: {
            directives: {
                ...helmet.contentSecurityPolicy.getDefaultDirectives(),
                // Thumbnails and previews come from this origin only; nothing is framed by anyone.
                'img-src': ["'self'", 'data:', 'blob:'],
                // PDFs, audio and video are shown from object URLs the page makes itself, never from a remote address.
                'frame-src': ["'self'", 'blob:'],
                'media-src': ["'self'", 'blob:'],
                'frame-ancestors': ["'none'"],
                // Upload pieces may go to the optional HTTP/1.1 upload origin (config.uploadOrigin).
                'connect-src': ["'self'", ...(config.uploadOrigin ? [config.uploadOrigin] : [])],
            },
        },
        strictTransportSecurity: { maxAge: 63_072_000, includeSubDomains: true },
    }),
);

const corsOptions: CorsOptions = {
    // Same-origin browsers and non-browser callers send no Origin; only a browser that sent one is constrained.
    origin: (origin, callback) =>
        callback(null, origin === undefined || config.corsAllowedOrigins.includes(origin)),
    preflightContinue: true,
    // A browser may remember the answer, so a big upload does not ask before every piece.
    maxAge: 7200,
    // A page on the upload origin can read the id of a failed piece to show it.
    exposedHeaders: [TRACE_HEADER],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', TRACE_HEADER],
};
app.use(cors(corsOptions));
// The preflight for a piece sent to the upload origin: cors() has already checked the Origin and set the headers.
// Only this one route answers it; every other cross-origin request stays refused.
app.options('/api/uploads/:id/chunks/:index', (_req, res) => {
    res.status(204).end();
});
app.use(
    pinoHttp({
        logger,
        genReqId: () => currentTraceId() ?? newTraceId(),
        serializers: { req: loggedRequest },
    }),
);
app.use(express.json({ limit: '100kb' }));

// Latency per matched route pattern (not raw path), so /files/<a> and /files/<b> are one series. Anything no route
// matched is one series too: its path is picked by the caller, and a label per made-up address grows without end.
app.use((req, res, next) => {
    const stop = httpRequestDuration.startTimer();
    res.on('finish', () => {
        const route = req.route as { path?: string } | undefined;
        stop({
            method: req.method,
            route: route?.path === undefined ? 'unmatched' : String(route.path),
            status_code: res.statusCode,
        });
    });
    next();
});
app.use(metricsRouter);
app.use(healthRouter);
app.use(apiRateLimiter);

app.use(versionRouter);
app.use('/api/auth', authRouter);
app.use('/api/categories', categoryRouter);
app.use('/api', publicShareRouter);
// Before the signed-in routers: an open link works without an account.
app.use('/api', sharedDriveRouter);
app.use('/api', exportDownloadRouter);
app.use('/api', duplicateRouter);
app.use('/api', chatRouter);
app.use('/api', shareRouter);
app.use('/api', profileRouter);
app.use('/api', adminRouter);
app.use('/api', fileRouter);

// The built frontend, when present (the Dockerfile copies it to ../public). Mounted after every API router:
// it falls back to index.html for anything not matched above, so a client route that shares a literal path
// with an API route would be unreachable by a hard reload.
const frontendDist = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const API_PREFIXES = ['/api', '/health', '/livez', '/readyz', '/metrics'];
if (existsSync(frontendDist)) {
    app.use(express.static(frontendDist, staticCache(frontendDist)));
    // Read once: index.html only changes with a deploy, and a failed read falls back to sending the file untouched.
    let indexTemplate: string | undefined;
    try {
        indexTemplate = readFileSync(join(frontendDist, 'index.html'), 'utf8');
    } catch {
        indexTemplate = undefined;
    }
    // RFC 9116. express.static skips dot-directories, and a path with an extension never reaches the fallback below,
    // so this one file is served by hand.
    app.get('/.well-known/security.txt', (_req, res, next) => {
        res.type('text/plain').sendFile(
            join(frontendDist, '.well-known', 'security.txt'),
            { dotfiles: 'allow' },
            (error) => {
                if (error) next();
            },
        );
    });
    app.get(/.*/, (req, res, next) => {
        // A path with a file extension is an asset, not a client route: a missing one must be a 404, not an HTML
        // page that a stale cache would then try to run as a script.
        if (
            extname(req.path) !== '' ||
            API_PREFIXES.some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`))
        ) {
            next();
            return;
        }
        // Only the paths the app has a page for are a 200. A made-up address gets the same shell with a 404, so
        // crawlers drop it and the client renders its not-found page.
        const known = isKnownRoute(req.path);
        res.status(known ? 200 : 404).set('Cache-Control', REVALIDATE);
        // The drive, share links and sign-in step are not content. The client adds the same noindex and Caddy sends the
        // header too, but the app is the one owner that knows which routes are public, so it says so on the first fetch.
        const normalised = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
        // The root redirects an anonymous visitor to /login, so a crawler that follows it lands there: /login is
        // the front page under another address and is indexed (canonical "/"), not marked noindex.
        const seoPath = SEO_ALIASES[normalised] ?? normalised;
        if (known && PAGES[seoPath] === undefined) res.set('X-Robots-Tag', 'noindex, nofollow');
        if (indexTemplate === undefined) {
            res.sendFile(join(frontendDist, 'index.html'));
            return;
        }
        const token = /^\/s\/([\w-]{20,80})$/.exec(normalised)?.[1];
        if (token === undefined) {
            res.type('html').send(renderIndex(indexTemplate, seoPath));
            return;
        }
        const template = indexTemplate;
        // A failed lookup must not take the page down: it then has the standard tags.
        shareService
            .preview(token)
            .catch(() => null)
            .then((found) => {
                res.type('html').send(
                    found
                        ? renderShare(template, token, found.name, found.picture !== null)
                        : template,
                );
            })
            .catch(next);
    });
}

app.use(notFound);
app.use(errorHandler);

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);

if (isMainModule) {
    validateConfig();
    // A file-backed upload to the vision service that is cut off mid-read throws from inside Node's stream code, where
    // no handler can catch it. It only fails that one request, so it is logged and the server keeps running.
    process.on('uncaughtException', (error: Error) => {
        if (error.name === 'NotReadableError') {
            logger.error({ err: error }, 'a file could not be read while it was being sent');
            return;
        }
        logger.fatal({ err: error }, 'uncaught exception');
        process.exit(1);
    });
    const server = app.listen(config.port, () => {
        logger.info({ port: config.port }, 'apps/api listening');
    });
    // Node's default gives a request five minutes in total; a piece of a big upload on a slow line needs longer.
    server.requestTimeout = 30 * 60_000;
    const stopBus = startEventBus();
    // Another replica ended a session: what this one remembers about sessions may be wrong now.
    const stopForgetting = listen(SESSION_CHANNEL, forgetSessions);
    const stopScheduler = schedulerService.start();
    const stopSweep = startUploadSweep();
    const stopJobs = startJobs();

    // Docker sends SIGKILL ten seconds after SIGTERM unless the compose file says otherwise, so the defaults fit in
    // that. With a longer stop_grace_period, raise SHUTDOWN_TIMEOUT_MS to let big requests finish.
    const drainDelay = Number(process.env.DRAIN_DELAY_MS ?? 3_000);
    const drainTimeout = Number(process.env.SHUTDOWN_TIMEOUT_MS ?? 9_000);
    const shutdown = (signal: string): void => {
        if (isDraining()) return;
        logger.info({ signal }, 'shutting down');
        // /readyz answers 503 from here on, but requests are still taken until the proxy has stopped sending them.
        startDraining();
        stopScheduler();
        stopJobs();
        stopSweep();
        const leave = (code: number): void => {
            stopBus();
            stopForgetting();
            handBackJobs()
                .catch(() => undefined)
                .finally(() => process.exit(code));
        };
        setTimeout(() => {
            // Open event streams never end by themselves; the page reconnects to another replica.
            closeStreams();
            server.close(() => leave(0));
            server.closeIdleConnections();
        }, drainDelay);
        // What is still running now is cut off; uploads and jobs carry on elsewhere.
        setTimeout(() => leave(0), drainTimeout).unref();
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}
