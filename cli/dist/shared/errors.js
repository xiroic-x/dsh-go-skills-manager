export class SkillsManagerError extends Error {
    code;
    details;
    constructor(code, message, details) {
        super(message);
        this.name = 'SkillsManagerError';
        this.code = code;
        this.details = details;
    }
}
export function errorCode(error) {
    return error instanceof SkillsManagerError ? error.code : 'unexpected_error';
}
export function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
//# sourceMappingURL=errors.js.map