/** Host deadline for a blocking question. Observing it never pauses the timer. */
import { once } from 'node:events';
/** A hold cancels expiry for every observer without ending the question. */
export class QuestionDeadline {
    expired;
    closed = new AbortController();
    held = new AbortController();
    expiresAt;
    timer;
    /** Cancellation of the answer request, independent of the caller's Turn. */
    signal = this.closed.signal;
    constructor(timeoutMs, expired) {
        this.expired = expired;
        this.expiresAt = Date.now() + timeoutMs;
        this.timer = setTimeout(() => { this.close(expired); }, timeoutMs);
    }
    /** Check the deadline even when the event loop has delayed the timer callback. */
    checkExpiry() {
        if (!this.held.signal.aborted && Date.now() >= this.expiresAt)
            this.close(this.expired);
    }
    /**
     * Permanently disable expiry for a live request.
     * @returns Whether the request was still open.
     */
    hold() {
        this.checkExpiry();
        if (this.signal.aborted)
            return false;
        clearTimeout(this.timer);
        this.held.abort();
        return true;
    }
    /**
     * Report the current deadline without taking ownership of the timer.
     * @param signal - Observer lifetime.
     * @returns Remaining duration followed by a permanent hold, or only the hold on reconnect.
     */
    async *watch(signal) {
        this.checkExpiry();
        const ended = () => signal.aborted || this.signal.aborted;
        if (ended())
            return;
        if (!this.held.signal.aborted) {
            yield { remainingMs: Math.max(0, this.expiresAt - Date.now()) };
            const changed = AbortSignal.any([signal, this.signal, this.held.signal]);
            if (!changed.aborted)
                await once(changed, 'abort');
        }
        if (!ended())
            yield { held: true };
    }
    /**
     * End the request and its observers.
     * @param reason - Expiry, disposal, or completion of the answer request.
     */
    close(reason) {
        clearTimeout(this.timer);
        this.closed.abort(reason);
    }
}
//# sourceMappingURL=question-deadline.js.map