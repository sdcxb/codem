/**
 * Session definitions: the event, header, and surface types; the `Session` and
 * `SessionStore` interfaces; the `Context.sessions`, `session/*` event, and
 * Typert lookup declarations; and the constants, type guards, validators, and
 * pure functions that read or check a session log. This package provides no
 * service: the Session Store plugin provides `ctx.sessions`.
 *
 * @module @deepseek-ai/dsh-session
 */
import { deepFreeze } from '@deepseek-ai/dsh-util-values';
import { validateSessionEventData, validateSurfaceMetadata } from "./surface.js";
import { assertMessageEventShape } from "./validation.js";
export { buildForkSeed } from "./fork.js";
export { SessionForkError } from "./fork-error.js";
export * from "./types.js";
export { interruptedTurnClosers, ToolCallRecovery, TOOL_NOT_STARTED, TOOL_OUTCOME_UNKNOWN } from "./repair.js";
export { deriveEventMessage, isAppendSurfaceEvent, isReplacementSurfaceEvent, isSurfaceEvent, isSurfaceEligibleType } from "./surface.js";
export { KNOWN_SESSION_EVENT_TYPES, MESSAGE_PROJECTION_EVENT_TYPES } from "./known-event-types.js";
export { buildSessionHeader, checkSessionLog, needsInheritedSeedMarker } from "./validation.js";
/**
 * Validate an exclusively owned event and deeply freeze its identified message
 * without copying the event. The caller transfers an object graph that no
 * producer retains and that shares no mutable children with another event.
 * Use {@link snapshotSessionEvent} when exclusive ownership is not guaranteed.
 * @param event - exclusively owned event imported across a trusted boundary.
 * @returns the same event object with a validated, deeply frozen message.
 * @throws when event-local surface metadata, request-header fields, or message invariants are invalid; history relations are not checked.
 */
export function adoptSessionEvent(event) {
    validateSessionEventData(event, `session event at seq ${event.seq}`);
    validateSurfaceMetadata(event);
    assertMessageEventShape(event, `session event at seq ${event.seq}`);
    switch (event.type) {
        case 'user/message':
            deepFreeze(event.data);
            break;
        case 'developer/message':
        case 'system/message':
        case 'assistant/message':
        case 'tool/result':
            deepFreeze(event.data.message);
            break;
        default:
            // SessionEventMap is merge-extensible; plugin-owned events carry no core message.
            break;
    }
    return event;
}
/**
 * Detach one event while preserving deep immutability for its identified message.
 * @param event - event imported across a query or persistence boundary.
 * @returns a detached event snapshot with a validated, deeply frozen message.
 */
export function snapshotSessionEvent(event) {
    return adoptSessionEvent(structuredClone(event));
}
export { decodeSeqRanges, encodeSeqRanges } from "./seq-ranges.js";
//# sourceMappingURL=index.js.map