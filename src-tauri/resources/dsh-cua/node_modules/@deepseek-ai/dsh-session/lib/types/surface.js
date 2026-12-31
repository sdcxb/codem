/**
 * Surface layer on top of the session event log: an ordered view of events
 * that produce LLM messages. The append-only log remains the source of truth.
 *
 * Browser-safe: `types.ts` re-exports this module and web clients import that
 * entry, so it must stay free of `node:` imports (they break the vite bundle).
 *
 * @module @deepseek-ai/dsh-session/surface
 */
import { KNOWN_SESSION_EVENT_TYPES } from "./known-event-types.js";
/** Runtime counterpart of the message-producing event union. */
const SURFACE_EVENT_TYPES = new Set([
    'system/message',
    'developer/message',
    'user/message',
    'assistant/message',
    'tool/result',
]);
/**
 * Whether an event type can join the model-visible surface.
 * @param type - event type to test.
 * @returns true for one of the message-producing event types.
 */
export function isSurfaceEligibleType(type) {
    return SURFACE_EVENT_TYPES.has(type);
}
/**
 * Narrow an event to a surface-eligible event carrying its required marker.
 * @param event - event to test.
 * @returns true when both the type and marker identify a surface event.
 */
export function isSurfaceEvent(event) {
    if (!SURFACE_EVENT_TYPES.has(event.type))
        return false;
    const candidate = event;
    return candidate.surfaceOp !== undefined;
}
/**
 * Narrow an event to an append-origin surface event: one that entered the
 * surface at its own log position and was never itself a replacement copy.
 *
 * The model-visible surface deliberately shadows replaced ranges, so it is the
 * wrong source for a human transcript — a landed replacement would erase
 * conversation the user already saw. Append-origin events are that transcript's
 * durable source material; replacement copies stay model-only.
 * @param event - event to test.
 * @returns true when the event appended to the surface tail.
 */
export function isAppendSurfaceEvent(event) {
    return isSurfaceEvent(event) && event.surfaceOp === 'append';
}
/**
 * Narrow an event to a surface replacement: a node that shadowed an existing
 * surface range instead of appending to the tail. The counterpart of
 * {@link isAppendSurfaceEvent} over the two {@link SurfaceOp} variants.
 * @param event - event to test.
 * @returns true when the event replaced a surface range.
 */
export function isReplacementSurfaceEvent(event) {
    return isSurfaceEvent(event) && event.surfaceOp !== 'append';
}
/**
 * Project a single event into the LLM message it derives to, or null when it
 * produces none — a non-surface event (attempt, boundary, log-only record) or an
 * empty-content system, developer, or assistant message. A caller
 * reconstructing model input supplies the same prefix's `projectedMessages`
 * from `foldSurface`; without that map this function reads original
 * event content. Session instance methods apply the live projection. Messages
 * are immutable and unchanged content retains its durable identity.
 * @param event - the event to project.
 * @param projectedMessages - message projections from the same log prefix's surface fold.
 * @returns the derived message, or null when the event produces none.
 */
export function deriveEventMessage(event, projectedMessages) {
    const projected = projectedMessages?.get(event.seq);
    if (projected !== undefined)
        return projected;
    // Intentionally non-exhaustive: only message-producing events derive
    // history; turn/step boundaries, failed attempts, and errors are trace/replay
    // data.
    switch (event.type) {
        // Ordinary prompts and injected context retain producer-owned framing.
        // See Derived history in packages/core/session/README.md.
        case 'user/message': {
            return event.data;
        }
        // Empty system and developer nodes retain their surface positions without
        // adding wire messages. An empty assistant event hosts a max-tokens step's
        // usage and must not inject a content-less turn into the provider transcript.
        case 'system/message':
        case 'developer/message':
        case 'assistant/message': {
            if (event.data.message.content.length === 0)
                return null;
            return event.data.message;
        }
        case 'tool/result': {
            return event.data.message;
        }
        default:
            // A non-surface event (boundary, attempt, log-only record) projects to
            // no message. Merge-extensible union: no assertNever here.
            return null;
    }
}
/** Whether a payload field is a JSON object rather than an array or scalar. */
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/**
 * Reject noncanonical request-header fields, developer roles/content, and contradictory tool failure metadata.
 * This does not validate complete event payloads or embedded provider streams.
 * @param event - event whose locally related payload fields are inspected.
 * @param subject - event location to include in validation errors.
 * @throws when request-header fields, developer roles/content, or tool failure metadata are invalid.
 */
export function validateSessionEventData(event, subject) {
    const data = event.data;
    if (SURFACE_EVENT_TYPES.has(event.type) && isRecord(data)) {
        const message = event.type === 'user/message' ? data : data['message'];
        if (isRecord(message)) {
            if ((event.type === 'developer/message') !== (message['role'] === 'developer')) {
                throw new Error(`${subject} developer/message and developer role must occur together`);
            }
            if (message['role'] !== 'developer' && Array.isArray(message['content'])
                && message['content'].some((block) => isRecord(block)
                    && (block['type'] === 'tool-addition' || block['type'] === 'tool-removal'))) {
                throw new Error(`${subject} tool-change blocks require developer role`);
            }
            if (event.type === 'developer/message' && Array.isArray(message['content'])) {
                let hasAdditions = false;
                for (const block of message['content']) {
                    if (!isRecord(block) || (block['type'] !== 'tool-addition' && block['type'] !== 'tool-removal'))
                        continue;
                    if (typeof block['toolName'] !== 'string' || block['toolName'].length === 0) {
                        throw new Error(`${subject} ${block['type']} requires a nonempty toolName`);
                    }
                    if (block['type'] === 'tool-addition') {
                        hasAdditions = true;
                        if (Object.hasOwn(block, 'tool'))
                            throw new Error(`${subject} tool-addition must omit inline tool definitions`);
                    }
                }
                if (hasAdditions ? !isEventSeq(data['headerSeq']) : Object.hasOwn(data, 'headerSeq')) {
                    throw new Error(`${subject} requires headerSeq exactly when tool additions are present`);
                }
            }
        }
    }
    if (event.type === 'request/header') {
        if (!isRecord(data))
            throw new Error(`${subject} data must be an object`);
        const header = data['header'];
        if (!isRecord(header))
            throw new Error(`${subject} header must be an object`);
        if (Object.hasOwn(header, 'system'))
            throw new Error(`${subject} must omit header.system; use system/message`);
        if (Array.isArray(header['tools']) && header['tools'].length === 0) {
            throw new Error(`${subject} must omit empty tools`);
        }
        const defaults = header['adapterDefaults'];
        if (isRecord(defaults) && Object.keys(defaults).length === 0) {
            throw new Error(`${subject} must omit empty adapterDefaults`);
        }
    }
    else if (event.type === 'tool/result') {
        if (!isRecord(data))
            throw new Error(`${subject} data must be an object`);
        if (data['error'] === undefined)
            return;
        const message = data['message'];
        if (!isRecord(message) || message['isError'] !== true) {
            throw new Error(`${subject} error requires message.isError === true`);
        }
    }
}
/** Whether a runtime value is a non-negative safe event sequence. */
function isEventSeq(value) {
    return typeof value === 'number'
        && Number.isSafeInteger(value)
        && value >= 0
        && !Object.is(value, -0);
}
/** Whether a runtime value is the exact positional-replacement shape. */
function isReplaceOp(value) {
    const op = value;
    return Object.keys(op).length === 3
        && Object.hasOwn(op, 'op')
        && Object.hasOwn(op, 'startSeq')
        && Object.hasOwn(op, 'endSeq')
        && op['op'] === 'replace'
        && isEventSeq(op['startSeq'])
        && isEventSeq(op['endSeq']);
}
/** Validate event-local surface eligibility and return its operation. */
function surfaceOpOf(event) {
    const raw = event;
    if (!isSurfaceEligibleType(event.type)) {
        // Unknown ignorable records retain opaque metadata without affecting history.
        if (!KNOWN_SESSION_EVENT_TYPES.has(event.type) && event.ignorable === true)
            return;
        if (raw.surfaceOp !== undefined) {
            throw new Error(`session event "${event.type}" is not surface-eligible and cannot carry surfaceOp`);
        }
        if (raw.sourceEventSeqs !== undefined) {
            throw new Error(`session event "${event.type}" is not surface-eligible and cannot carry sourceEventSeqs`);
        }
        return;
    }
    const op = raw.surfaceOp;
    if (op === undefined) {
        throw new Error(`session event "${event.type}" is surface-eligible and requires a surfaceOp marker`);
    }
    if (op === 'append')
        return op;
    if (op === null || typeof op !== 'object' || Array.isArray(op)) {
        throw new Error(`session event "${event.type}" carries an invalid surfaceOp`);
    }
    if (!isReplaceOp(op)) {
        throw new Error(`session event "${event.type}" carries an invalid replace surfaceOp`);
    }
    return op;
}
/**
 * Validate cited source-event seqs against prior log entries and the replacement range.
 * @param event - event whose `sourceEventSeqs` is inspected.
 * @param shadowedSeqs - surface nodes a replacement removes; empty when only the format is checked.
 * @throws when the list is malformed, cites the event itself or a later event, or omits a shadowed node.
 */
export function assertSourceEventReferences(event, shadowedSeqs) {
    const raw = event.sourceEventSeqs;
    if (event.type === 'assistant/message' && raw !== undefined) {
        throw new Error('assistant/message embeds its source stream and cannot carry sourceEventSeqs');
    }
    const sources = new Set();
    if (raw !== undefined) {
        if (!Array.isArray(raw)) {
            throw new Error(`sourceEventSeqs on event at seq ${event.seq} must be an array when present`);
        }
        if (raw.length === 0) {
            throw new Error('sourceEventSeqs must not be empty');
        }
        let nonEarlierSource;
        for (const source of raw) {
            if (!isEventSeq(source)) {
                throw new Error(`session event "${event.type}" sourceEventSeqs must densely contain non-negative safe integers`);
            }
            sources.add(source);
            if (nonEarlierSource === undefined && source >= event.seq)
                nonEarlierSource = source;
        }
        if (sources.size !== raw.length) {
            throw new Error('sourceEventSeqs must not contain duplicates');
        }
        if (nonEarlierSource !== undefined) {
            throw new Error(`sourceEventSeqs must reference earlier events: ${nonEarlierSource} >= current seq ${event.seq}`);
        }
    }
    const missing = shadowedSeqs.filter(seq => !sources.has(seq));
    if (missing.length > 0) {
        throw new Error(`surface replace: sourceEventSeqs must include every shadowed surface node; missing ${missing.join(', ')}`);
    }
}
/**
 * Validate one event's surface metadata without checking membership in a log or surface.
 * @param event - event whose marker and source sequence values are inspected.
 * Unknown ignorable records retain opaque metadata and never change the surface.
 * @returns the validated operation, or undefined for a log-only or unknown ignorable event.
 * @throws when metadata violates event-local eligibility, marker, or source-sequence rules.
 */
export function validateSurfaceMetadata(event) {
    const op = surfaceOpOf(event);
    if (op !== undefined && op !== 'append'
        && (op.startSeq >= event.seq || op.endSeq >= event.seq)) {
        throw new Error(`surface replace at seq ${event.seq}: startSeq and endSeq must reference earlier events`);
    }
    if (op !== undefined)
        assertSourceEventReferences(event, []);
    return op;
}
//# sourceMappingURL=surface.js.map