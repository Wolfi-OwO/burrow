import type { NextFunction, Request, Response } from 'express';
import { MulterError } from 'multer';

import { isProduction } from '../config/index.ts';
import { AppError, LoginRejectedError, NotFoundError, ValidationError } from '../lib/errors.ts';
import { logger } from '../lib/logger.ts';
import { currentTraceId } from '../lib/trace.ts';

/**
 * Catch-all for unmatched routes -> forwards a 404 to the error handler.
 *
 * @param req - The incoming request.
 * @param _res - Unused; the error handler owns the response.
 * @param next - Forwards the generated {@link NotFoundError}.
 */
export function notFound(req: Request, _res: Response, next: NextFunction): void {
    next(new NotFoundError(`Cannot ${req.method} ${req.originalUrl}`));
}

/**
 * Centralised error handler — maps AppError instances to their status code
 * and keeps internal (5xx) details out of client responses in production.
 *
 * @param err - The thrown or rejected value, from any upstream handler.
 * @param _req - Unused.
 * @param res - Used to send the mapped status code and JSON error body.
 * @param _next - Unused; this is the terminal handler in the chain.
 */
export function errorHandler(
    err: unknown,
    _req: Request,
    res: Response,
    _next: NextFunction,
): void {
    if (err instanceof AppError) {
        res.status(err.statusCode).json({
            error: err.name,
            message: err.expose || !isProduction ? err.message : 'Internal Server Error',
            statusCode: err.statusCode,
            traceId: currentTraceId(),
            ...(err instanceof ValidationError ? { issues: err.issues } : {}),
            ...(err instanceof LoginRejectedError ? { legacyLogin: err.legacyLogin } : {}),
        });
        return;
    }

    // multer aborts an over-sized upload mid-stream (FR-017) and rejects here; without this
    // branch it would surface as a 500. Its messages are multer's own fixed strings.
    if (err instanceof MulterError) {
        const tooLarge = err.code === 'LIMIT_FILE_SIZE';
        res.status(tooLarge ? 413 : 400).json({
            error: tooLarge ? 'PayloadTooLargeError' : 'BadRequestError',
            message: tooLarge ? 'The file is larger than the upload limit.' : err.message,
            statusCode: tooLarge ? 413 : 400,
            traceId: currentTraceId(),
        });
        return;
    }

    // body-parser (express.json) rejects an oversized or malformed body with an http-errors object. Pen test 2026-12-23:
    // a 200 KB login body answered 500 instead of 413, which also fed the error log with client mistakes.
    const parserStatus = (err as { status?: unknown; type?: unknown } | null)?.status;
    if (typeof parserStatus === 'number' && parserStatus >= 400 && parserStatus < 500) {
        const tooLarge = parserStatus === 413;
        res.status(tooLarge ? 413 : 400).json({
            error: tooLarge ? 'PayloadTooLargeError' : 'BadRequestError',
            message: tooLarge
                ? 'The request body is too large.'
                : 'The request body could not be read.',
            statusCode: tooLarge ? 413 : 400,
            traceId: currentTraceId(),
        });
        return;
    }

    const message = err instanceof Error ? err.message : 'Internal server error';
    // The client is told nothing in production (below) — so this is the only
    // record that the failure happened at all. pino-http logs the 500 status
    // but not what threw.
    logger.error({ err }, 'unhandled error');
    res.status(500).json({
        error: 'InternalServerError',
        message: isProduction ? 'Internal Server Error' : message,
        statusCode: 500,
        traceId: currentTraceId(),
    });
}
