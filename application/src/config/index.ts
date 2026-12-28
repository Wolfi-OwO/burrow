// Centralised application configuration (12-factor: read from the environment).
// The only file that reads process.env; everything else
// imports `config`.

import { parseKey } from '../lib/blob-crypto.ts';
import { pinVerifyFullSsl } from '../lib/database-url.ts';

const MEBIBYTE = 1024 * 1024;

export const config = {
    /** HTTP port the API listens on. */
    port: Number(process.env.PORT) || 8080,
    nodeEnv: process.env.NODE_ENV ?? 'development',
    /**
     * Test mode: nobody signs in, every request is the one fixed test user. For trying the app on a laptop or in a
     * preview without accounts; validateConfig refuses it in production, so it can never open a real deployment.
     */
    testMode: process.env.TEST_MODE === 'true',
    /** pino level: trace/debug/info/warn/error/fatal/silent. */
    logLevel: process.env.LOG_LEVEL ?? 'info',
    /** Gates GET /metrics; mandatory in production (see validateConfig). */
    metricsToken: process.env.METRICS_TOKEN,
    /** PostgreSQL connection string. No default — there is no safe one. */
    databaseUrl: process.env.DATABASE_URL ? pinVerifyFullSsl(process.env.DATABASE_URL) : undefined,
    databasePoolMax: Number(process.env.DATABASE_POOL_MAX) || 20,

    /** Secret used to sign access tokens. No default. */
    jwtSecret: process.env.JWT_SECRET,
    /** Access tokens are short-lived on purpose: logout revokes the session row, and this bounds a stolen token. */
    jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '10m',
    /** How long a refresh token (and so a login) lives. */
    refreshTokenTtlDays: Number(process.env.REFRESH_TOKEN_TTL_DAYS) || 30,

    /** Browser origins allowed to call this API cross-origin, comma-separated. No wildcard. */
    corsAllowedOrigins: (process.env.CORS_ALLOWED_ORIGINS ?? '')
        .split(',')
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0),

    /**
     * An optional second origin that serves only HTTP/1.1, announced to the page for upload pieces (the page falls
     * back to its own origin when it cannot be reached). Browsers use one connection per origin for HTTP/2 and
     * HTTP/3, which carries about half of a slow uplink; HTTP/1.1 opens several. Empty means the page's own origin.
     */
    uploadOrigin: (process.env.UPLOAD_ORIGIN ?? '').trim().replace(/\/+$/, ''),

    /** Per-IP caps (middlewares/rate-limit.ts). */
    apiRateLimitMax: Number(process.env.API_RATE_LIMIT_MAX) || 3000,
    loginRateLimitMax: Number(process.env.LOGIN_RATE_LIMIT_MAX) || 10,
    /** Uploads per IP per 15 minutes. Generous on purpose: dropping a folder of photos is one request per file. */
    uploadRateLimitMax: Number(process.env.UPLOAD_RATE_LIMIT_MAX) || 10_000,
    /** Cosine distance under which two different files count as the same picture (0.03 is about 97 % alike). */
    duplicateMaxDistance: Number(process.env.DUPLICATE_MAX_DISTANCE) || 0.03,
    /** Files compared per background step (one a minute), so a big drive is worked through over the day. */
    duplicateBatch: Number(process.env.DUPLICATE_BATCH) || 1000,
    zip: {
        maxEntries: Number(process.env.ZIP_MAX_ENTRIES) || 5000,
        /** Everything one archive may unpack to, however small the zip itself is. */
        maxTotalBytes: (Number(process.env.ZIP_MAX_TOTAL_MB) || 32768) * MEBIBYTE,
    },

    /**
     * Import from a link: the server downloads the file itself over its own connection, so a slow uplink does not
     * matter (lib/safe-fetch.ts holds the rules that keep a link away from private addresses).
     */
    importUrl: {
        enabled: (process.env.IMPORT_ENABLED ?? 'true') !== 'false',
        maxBytes: (Number(process.env.IMPORT_MAX_GB) || 10) * 1024 * MEBIBYTE,
        /** Links one account may have downloading at once. */
        maxPerUser: Number(process.env.IMPORT_MAX_PER_USER) || 2,
        /** Tests and local development only: lets a link point at this machine. Never set it in production. */
        allowPrivate: process.env.IMPORT_ALLOW_PRIVATE === 'true',
    },

    quota: {
        /** What one account may store, in bytes; 0 = no limit. A single account can override it (users.quota_bytes). */
        userBytes: Number(process.env.USER_QUOTA_GB ?? 5) * 1024 * MEBIBYTE,
        /**
         * Free space the disk must keep. Below it every write is refused, so a full disk never takes the other
         * applications on the machine down with it.
         */
        // Only production needs it: a developer's laptop or a test runner should not refuse uploads over a full disk.
        diskReserveBytes:
            Number(
                process.env.DISK_RESERVE_GB ?? (process.env.NODE_ENV === 'production' ? 10 : 0),
            ) *
            1024 *
            MEBIBYTE,
    },

    /** FR-017: an upload larger than this is rejected before any byte is stored. */
    maxUploadBytes: (Number(process.env.MAX_UPLOAD_MB) || 200) * MEBIBYTE,
    maxAvatarBytes: 2 * MEBIBYTE,
    jobs: {
        /** Preview, tags, sorting and rating are queued for each new file; tests leave them off and ask on purpose. */
        processUploads:
            (process.env.PROCESS_UPLOADS ?? String(process.env.NODE_ENV !== 'test')) === 'true',
    },
    /**
     * The largest file the chunked upload accepts, and the largest single entry of a zip. Big files arrive in small
     * pieces (so no proxy limit or dropped connection can sink them), written straight into place.
     */
    maxFileBytes: (Number(process.env.MAX_FILE_GB) || 20) * 1024 * MEBIBYTE,
    /** Admins are not held to the file cap or the storage quota (the disk reserve still applies); 0 = no limit. */
    adminMaxFileBytes: Number(process.env.ADMIN_MAX_FILE_GB ?? 0) * 1024 * MEBIBYTE,
    /** Size of one piece of a chunked upload. */
    uploadChunkBytes: (Number(process.env.UPLOAD_CHUNK_MB) || 16) * MEBIBYTE,

    storage: {
        /**
         * The store of record (ADR-0006): content-addressed blobs live here, and multer stages uploads under it.
         * In production this is a bind-mounted directory that the nightly backup copies off the box.
         */
        dir: process.env.BLOB_DIR ?? './data',
        /**
         * An S3-compatible object store (Backblaze B2, MinIO, ...). Unset (the default): the local directory is the
         * only live copy and the nightly backup is the second. Set: every blob is also written there before the
         * upload counts as stored, and a blob missing locally is fetched back from it.
         */
        s3: {
            endpoint: process.env.S3_ENDPOINT,
            region: process.env.S3_REGION ?? 'eu-central-1',
            bucket: process.env.S3_BUCKET,
            accessKeyId: process.env.S3_ACCESS_KEY_ID,
            secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
            /** Files at least this big go up in parts (a single request tops out at 5 GB, and a part can be retried). */
            partBytes: (Number(process.env.S3_PART_MB) || 16) * MEBIBYTE,
            /** Parts sent at once. Each one is held in memory, so this times the part size is what an upload costs. */
            parallelParts: Number(process.env.S3_PARALLEL_PARTS) || 2,
        },
        /**
         * How much of the local disk the blobs may use when an S3 store is configured; 0 = no limit (the local copy
         * of everything is kept, the S3 store is then a second copy). Above it, the least recently used blobs are
         * removed from the disk, but only after the S3 store is confirmed to hold them, and are fetched back on use.
         */
        cacheMaxBytes: Number(process.env.BLOB_CACHE_GB ?? 0) * 1024 * MEBIBYTE,
        /**
         * Base64 of 32 random bytes (`openssl rand -base64 32`). Set: everything sent to the object store is encrypted
         * on this server first (AES-256-GCM), so the provider only ever holds bytes it cannot read. Keep it somewhere
         * safe apart from the server: without it the bucket's contents cannot be read by anyone. Unset: stored as is.
         */
        encryptionKey: process.env.BLOB_ENCRYPTION_KEY
            ? parseKey(process.env.BLOB_ENCRYPTION_KEY)
            : undefined,
    },

    vision: {
        /** Base URL of apps/vision. Unset → the scheduler stays idle. */
        url: process.env.VISION_SERVICE_URL,
        /** Sent as X-Internal-Service-Token; apps/vision refuses every request without it once it has one set. */
        serviceToken: process.env.INTERNAL_SERVICE_TOKEN,
        timeoutMs: Number(process.env.VISION_TIMEOUT_MS) || 30_000,
        /** The largest picture the service takes (its own MAX_IMAGE_BYTES); bigger ones are sent as a small copy. */
        maxBytes: Number(process.env.VISION_MAX_BYTES) || 25 * MEBIBYTE,
    },

    llm: {
        /** Base URL of a llama.cpp server (OpenAI-compatible). Unset → the assistant chat is switched off. */
        url: process.env.LLM_SERVICE_URL,
        /** A generation that takes longer than this is cut off. A small model on CPU needs a while. */
        timeoutMs: Number(process.env.LLM_TIMEOUT_MS) || 300_000,
        /** Generations running at the same time; the rest wait their turn (the model runs on the server's CPU). */
        concurrency: Number(process.env.LLM_CONCURRENCY) || 1,
        /** Longest answer, in tokens. */
        maxTokens: Number(process.env.LLM_MAX_TOKENS) || 1800,
        /** Messages one account may send per minute: each answer costs seconds of the server's CPU. */
        rateLimitMax: Number(process.env.CHAT_RATE_LIMIT_MAX) || 12,
    },

    /** "Find pictures like this" in the assistant: how a description is matched against the stored pictures. */
    find: {
        /** A picture needs at least this cosine similarity to the description (CLIP matches sit around 0.2 to 0.35). */
        minSimilarity: Number(process.env.FIND_MIN_SIMILARITY) || 0.21,
        /** And it must be within this of the best match, so one clear hit does not drag in weak ones. */
        window: Number(process.env.FIND_WINDOW) || 0.07,
        /** The most pictures one request may move. */
        max: Number(process.env.FIND_MAX) || 300,
    },

    sorting: {
        /** FR-035: below this confidence a file goes to the review queue instead of being auto-filed. */
        /** Below this a best guess is not even offered for review; the file stays in Unsorted. */
        reviewFloor: Number(process.env.REVIEW_FLOOR) || 0.3,
        autoFileThreshold: Number(process.env.AUTO_FILE_THRESHOLD) || 0.6,
        /** FR-037: files scored at or above this count as NSFW for the preview gate. */
        nsfwThreshold: Number(process.env.NSFW_THRESHOLD) || 0.5,
        /**
         * Learning from the person's own filing (lib/learned-sorting.ts). Picture-to-picture similarity below the floor
         * is no evidence; this much total weight (about three close examples) is full strength; and the examples never
         * take over completely, so the picture itself still counts. Not tuned on real libraries: adjust here.
         */
        learnMinSimilarity: Number(process.env.LEARN_MIN_SIMILARITY) || 0.75,
        learnFullWeight: Number(process.env.LEARN_FULL_WEIGHT) || 2,
        learnMaxTrust: Number(process.env.LEARN_MAX_TRUST) || 0.85,
        /** The most a folder's score is cut by pictures like this one that were turned down for it. */
        learnMaxPenalty: Number(process.env.LEARN_MAX_PENALTY) || 0.9,
        /** How many nearest examples are looked at for one picture. */
        learnNeighbours: Number(process.env.LEARN_NEIGHBOURS) || 12,
        /** FR-040: bounds of the scheduler's runs per day; the backlog moves it between them. */
        minRunsPerDay: Number(process.env.SCHEDULER_MIN_RUNS_PER_DAY) || 10,
        maxRunsPerDay: Number(process.env.SCHEDULER_MAX_RUNS_PER_DAY) || 30,
        /** Backlog size at which the scheduler reaches its maximum frequency. */
        backlogForMaxRuns: Number(process.env.SCHEDULER_BACKLOG_FOR_MAX) || 500,
        /** Files looked at per run, so a run is bounded no matter how big the backlog is. */
        batchSize: Number(process.env.SCHEDULER_BATCH_SIZE) || 100,
        /** Files classified at the same time during "Sort now". The vision service answers them in parallel. */
        concurrency: Number(process.env.SORT_CONCURRENCY) || 3,
        /** How many files one account's turn in the sort line covers before the next account gets its turn. */
        sliceFiles: Number(process.env.SORT_SLICE_FILES) || 150,
        /** How long after start-up an interrupted sort line is taken up again. */
        resumeDelayMs: process.env.SORT_RESUME_DELAY_MS
            ? Number(process.env.SORT_RESUME_DELAY_MS)
            : 30_000,
        /** Set to `false` on every replica but one (FR-042). */
        schedulerEnabled: (process.env.SCHEDULER_ENABLED ?? 'true') === 'true',
    },

    // OIDC login: each provider is optional; an unconfigured one simply isn't offered.
    oauth: {
        github: {
            clientId: process.env.GITHUB_CLIENT_ID,
            clientSecret: process.env.GITHUB_CLIENT_SECRET,
        },
        google: {
            clientId: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        },
        microsoft: {
            clientId: process.env.MICROSOFT_CLIENT_ID,
            clientSecret: process.env.MICROSOFT_CLIENT_SECRET,
        },
        /** Fallback origin for the callback redirect when a request has no usable Host header. */
        frontendBaseUrl: process.env.OAUTH_FRONTEND_BASE_URL,
    },

    buildInfo: {
        name: 'burrow',
        version: process.env.APP_VERSION ?? 'dev',
        revision: process.env.APP_REVISION ?? '',
        buildDate: process.env.APP_BUILD_DATE ?? '',
        repositoryUrl: process.env.APP_REPOSITORY_URL ?? 'https://github.com/Wolfi-OwO/burrow',
    },
};

export const isProduction = config.nodeEnv === 'production';

/** 256 bits expressed as characters; `openssl rand -base64 48` yields 64. */
const MIN_JWT_SECRET_LENGTH = 32;

/** Fail fast on missing required configuration, before server.ts does anything else. */
export function validateConfig(): void {
    if (!config.databaseUrl) {
        throw new Error('DATABASE_URL is not set.');
    }
    if (!config.jwtSecret) {
        throw new Error('JWT_SECRET is not set.');
    }
    if (config.jwtSecret.length < MIN_JWT_SECRET_LENGTH) {
        throw new Error(
            `JWT_SECRET must be at least ${String(MIN_JWT_SECRET_LENGTH)} characters — generate one with \`openssl rand -base64 48\`.`,
        );
    }
    if (config.testMode && config.nodeEnv === 'production') {
        throw new Error('TEST_MODE=true is not allowed in production: it switches sign-in off.');
    }
    if (config.corsAllowedOrigins.length === 0) {
        throw new Error(
            'CORS_ALLOWED_ORIGINS is not set. Set it to this deployment\'s own frontend origin; "*" is not accepted.',
        );
    }
    if (config.corsAllowedOrigins.includes('*')) {
        throw new Error('CORS_ALLOWED_ORIGINS must list real origins.');
    }
    if (config.uploadOrigin !== '') {
        let origin: string | null = null;
        try {
            origin = new URL(config.uploadOrigin).origin;
        } catch {
            // reported below
        }
        if (origin !== config.uploadOrigin || !/^https?:/.test(origin))
            throw new Error(
                'UPLOAD_ORIGIN must be an origin such as https://host:8443, with no path.',
            );
    }
    if (config.nodeEnv === 'production' && !config.metricsToken) {
        throw new Error(
            'METRICS_TOKEN is not set. GET /metrics would be fully public in production.',
        );
    }
    const { s3 } = config.storage;
    const s3Set = [s3.endpoint, s3.bucket, s3.accessKeyId, s3.secretAccessKey].filter(
        Boolean,
    ).length;
    if (s3Set !== 0 && s3Set !== 4) {
        throw new Error(
            'S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set together or not at all.',
        );
    }
}
