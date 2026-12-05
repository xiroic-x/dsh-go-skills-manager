import { errorCode, errorMessage } from './errors.js';
export function ok(data) {
    return { ok: true, data };
}
export function err(code, message, details) {
    return { ok: false, error: { code, message, details } };
}
export function fromThrowable(fn) {
    try {
        return ok(fn());
    }
    catch (error) {
        const details = error instanceof Error && 'details' in error ? error.details : undefined;
        return err(errorCode(error), errorMessage(error), details);
    }
}
//# sourceMappingURL=result.js.map