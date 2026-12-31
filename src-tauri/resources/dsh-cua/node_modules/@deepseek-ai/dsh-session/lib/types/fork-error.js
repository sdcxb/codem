/** Typed rejection errors for session forking. */
/** Typed error for session fork rejections. */
export class SessionForkError extends Error {
    code;
    constructor(message, code) {
        super(message);
        this.code = code;
        this.name = 'SessionForkError';
    }
}
//# sourceMappingURL=fork-error.js.map