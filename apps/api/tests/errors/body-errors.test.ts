import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { errorHandler } from '../../src/middlewares/error-handler.ts';

function run(err: unknown): { status: number; body: Record<string, unknown> } {
    let status = 0;
    let body: Record<string, unknown> = {};
    const res = {
        status(code: number) {
            status = code;
            return this;
        },
        json(value: Record<string, unknown>) {
            body = value;
            return this;
        },
    };
    errorHandler(err, {} as never, res as never, (() => undefined) as never);
    return { status, body };
}

describe('body-parser errors', () => {
    it('answers an oversized JSON body with 413, not 500', () => {
        const err = Object.assign(new Error('request entity too large'), {
            status: 413,
            type: 'entity.too.large',
        });
        const out = run(err);
        assert.equal(out.status, 413);
        assert.equal(out.body.error, 'PayloadTooLargeError');
    });

    it('answers malformed JSON with 400 and does not echo the parser message', () => {
        const err = Object.assign(new SyntaxError('Unexpected token } in JSON at position 7'), {
            status: 400,
            type: 'entity.parse.failed',
        });
        const out = run(err);
        assert.equal(out.status, 400);
        assert.equal(out.body.message, 'The request body could not be read.');
    });

    it('still answers an unknown failure with 500', () => {
        assert.equal(run(new Error('boom')).status, 500);
    });
});
