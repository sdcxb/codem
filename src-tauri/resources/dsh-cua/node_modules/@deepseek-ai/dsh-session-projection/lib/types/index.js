/**
 * Service Definition and drive registry for the session-projection capability seam: the merge-extensible client-view type
 * table, the `ProjectionDefinition` state-driven computation unit contract,
 * and the `ctx.sessionProjections` registry that DRIVES every registered unit
 * forward eagerly over committed session events. Domain host plugins
 * contribute pure folds and optional client views; the framework owns the
 * subscription, the per-session state cells (held by `sessionData`), and change notification;
 * carriers consume the snapshot read face and the change feed. Neither side
 * knows the other
 * (capability-seam three-way split). Design rationale: the session-projection
 * decision (.agents/notes/implemented/architecture/2026-07-27-session-projection-and-command-log.md).
 *
 * Whole-value event rule (load-bearing): a state-carrying log event MUST
 * carry the complete post-change state, never a bare delta — it keeps every
 * unit's transition trivially cheap and every served value self-describing.
 *
 * @module @deepseek-ai/dsh-session-projection
 */
import { Service } from '@deepseek-ai/cordis';
import { SessionSeq } from '@deepseek-ai/dsh-session';
/**
 * Narrow one key selection to the set a read loop consults. A caller that
 * already holds a set (such as `summaryKeys()`) is served without a copy; only
 * an explicit list allocates.
 * @param keys - the caller's selection, or `undefined` for every key.
 * @returns the selection as a set, or `undefined` when no selection was given.
 */
function selectedKeys(keys) {
    if (keys === undefined)
        return undefined;
    return keys instanceof Set ? keys : new Set(keys);
}
/**
 * The cell key of a Session or session data: its data's read-only view.
 * A view passed directly is its own key.
 * @param subject - a Session, writable data, or a view.
 * @returns the view the cells are keyed by.
 */
function viewOf(subject) {
    return 'readonlyView' in subject ? subject.readonlyView() : subject;
}
/**
 * Convert a log offset to the inclusive cursor immediately before it.
 * @param offset - a log offset.
 * @returns the cursor of the event before `offset`; -1 for offset 0.
 */
function cursorBefore(offset) {
    return offset === 0 ? -1 : SessionSeq(offset - 1);
}
/**
 * `ctx.sessionProjections`: the projection unit table and its drive. Each
 * unit's state is registered on `sessionData`, whose prepended `session/event`
 * listener folds it over committed events before this service's own listener
 * runs; `publishView` then compares each client-visible unit's state with the
 * reference it last compared and notifies the change feed only when its raw
 * view changes by `Object.is`.
 * Cells build lazily — a unit registered after events flowed, or a session
 * older than the registry, folds `init` over the in-memory log on first
 * touch (event or read). Consumers declare `sessionProjections` as a required
 * injection, await registration during activation, and retain its ready handle.
 * A transition that throws stops its unit for that Session at the event
 * before the throw: the cell keeps the accepted prefix and folds nothing
 * more, while other units keep driving; `sessionData` warns once for a stop
 * met by its drive. Reads report the stopped unit through the snapshot's `meta`/`error`,
 * handle reads throw the value, and checkpoints keep its row at the stopped seq.
 * Registrants sharing a key share one unit and are counted. The last release
 * removes the unit from live drives and client snapshots, while
 * checkpoints keep each Session's last cell of it until the key registers
 * again and the new unit refolds the log; retained handles still fold new
 * events on demand using the original unit.
 */
export class SessionProjectionRegistry extends Service {
    static inject = ['sessionData'];
    viewCells = new Map();
    /** Stable summary key set; dropped whenever the key table changes. */
    summaryKeySet;
    listeners = new Set();
    eventListeners = new Set();
    /** Keys whose deprecated registry-level read has already been reported. */
    deprecatedStateOfKeys = new Set();
    /**
     * Create and install the registry as `ctx.sessionProjections`.
     * @param ctx - Cordis context that owns the service.
     */
    constructor(ctx) {
        super(ctx, 'sessionProjections');
        ctx.on('session/created', (session) => {
            if (session.seq !== 0)
                return;
            const view = session.readonlyView();
            for (const registration of this.viewCells.values()) {
                if (registration.refs === 0)
                    continue;
                // The empty log builds the unit's `init` cell.
                view.getState(registration.def.key);
            }
        });
        ctx.on('session/event', (session, event) => {
            // `sessionData`'s prepended listener folded the state before this one ran, and that fold
            // is the only state access until the batch-tail publication: a read here would advance
            // the cell past the driven event over a batch append, and a transition that throws there
            // would stop in a read instead of `sessionData`'s drive, which warns.
            this.publishView(session, event);
        });
    }
    /** Legacy runtime behavior: [plugin compatibility](../README.md#deprecated-plugin-compatibility). */
    register(definition) {
        /* jscpd:ignore-start -- `sessionData.register` mirrors this callable-registration result
           line for line, so the nested registration reads as one form during review. */
        const owner = this.ctx;
        // Replaced by the effect disposer unless registration fails before its effect exists.
        let dispose = () => Promise.resolve();
        const ready = this.acquire(definition, (release) => { dispose = release; });
        let observed = false;
        // A legacy caller may never observe the result. Report its rejection instead of leaving an
        // unhandled rejection once the current macrotask and its microtasks have had a chance to
        // observe it; an owner that is no longer loading or active cannot use the handle, so its
        // rejection is dropped.
        void ready.catch((error) => {
            setImmediate(() => {
                if (observed)
                    return;
                if (owner.fiber.state !== 1 /* FiberState.LOADING */ && owner.fiber.state !== 2 /* FiberState.ACTIVE */)
                    return;
                owner.logger.error(error);
            });
        });
        const promise = {
            then(onFulfilled, onRejected) {
                observed = true;
                return ready.then(onFulfilled, onRejected);
            },
            catch(onRejected) {
                observed = true;
                return ready.catch(onRejected);
            },
            finally(onFinally) {
                observed = true;
                return ready.finally(onFinally);
            },
            [Symbol.toStringTag]: 'Promise',
        };
        // Return the effect disposer itself, as the synchronous API did, so a composing effect adopts it.
        // The assigned then() replaces the disposer's own awaitable disposal: awaiting yields the handle.
        // The toStringTag completes the Promise members, so Object.prototype.toString reports a Promise.
        return Object.assign(dispose, promise);
        /* jscpd:ignore-end */
    }
    /** Install one unit; `onEffect` receives its release before the asynchronous handoff. */
    async acquire(definition, onEffect) {
        const wire = definition.wire;
        const erased = {
            key: definition.key,
            // The summary mark has no runtime representation: `wire.view` and
            // `viewSchema` are already typed with the mark stripped, so this erase
            // only widens the state type. `summary` carries the declared membership
            // into the erased unit, where the key set reads it.
            wire: wire === undefined
                ? undefined
                : { viewSchema: wire.viewSchema, view: state => wire.view(state), summary: wire.summary !== false },
            stateVersion: definition.stateVersion,
        };
        if (!Number.isSafeInteger(definition.stateVersion) || definition.stateVersion < 0) {
            throw new Error(`session projection ${JSON.stringify(definition.key)} stateVersion must be a non-negative integer, got ${String(definition.stateVersion)}`);
        }
        let registration;
        let state;
        const dispose = this.ctx.effect(() => {
            const key = erased.key;
            const existing = this.viewCells.get(key);
            if (existing !== undefined && existing.refs > 0 && existing.def.wire?.summary !== erased.wire?.summary) {
                throw new Error(`session projection key ${JSON.stringify(key)} is already registered with summary=${String(existing.def.wire?.summary)}; refusing to share it with summary=${String(erased.wire?.summary)}`);
            }
            // Registers the state synchronously; the result is its effect disposer and the
            // handle's thenable. A `stateVersion` conflict throws here, before the view table moves.
            state = this.ctx.sessionData.register(definition);
            if (existing === undefined || existing.refs === 0) {
                registration = { def: erased, cells: new WeakMap(), refs: 1 };
                this.viewCells.set(key, registration);
                this.summaryKeySet = undefined;
            }
            else {
                existing.refs += 1;
                registration = existing;
            }
            // Both disposers belong to this effect: Cordis adopts them and drops the
            // state registration from the fiber, so an owner that adopts this effect's
            // disposer releases the state when it releases the view.
            return [state, () => {
                    registration.refs -= 1;
                    if (registration.refs === 0) {
                        this.summaryKeySet = undefined;
                    }
                }];
        }, 'sessionProjections.register()');
        onEffect(dispose);
        // The state registration's handoff observes disposal before exposing its reader.
        const stateHandle = await state;
        const handle = {
            async dispose() {
                await dispose();
            },
            stateOf: session => stateHandle.stateOf(session),
            readerFor: session => stateHandle.readerFor(session),
        };
        return handle;
    }
    /**
     * Read a currently registered unit at the Session cursor. Unrelated wire
     * views are not produced.
     * The returned state is live; do not mutate it. A released key has no value.
     * The first read of each key logs one deprecation warning per registry.
     * @param session - Session whose committed events are folded.
     * @param key - key of the registered projection.
     * @returns the current state, or `undefined` when the unit is not registered.
     * @throws the value the unit's `apply` threw, once it has thrown for this Session.
     * @deprecated Use an awaited registration's `handle.stateOf(session)` or the owning domain service.
     */
    stateOf(session, key) {
        if (!this.deprecatedStateOfKeys.has(key)) {
            this.deprecatedStateOfKeys.add(key);
            this.ctx.logger.warn(`sessionProjections.stateOf(session, ${JSON.stringify(key)}) is deprecated; read handle.stateOf(session) from an awaited registration, or use the owning domain service`);
        }
        const registration = this.viewCells.get(key);
        if (registration === undefined || registration.refs === 0)
            return undefined;
        const view = session.readonlyView();
        const entry = view.getState(key);
        /* v8 ignore next -- a live view entry always has a live state entry: the two register and release in one effect. */
        if (entry === undefined)
            return undefined;
        if (entry.meta.error)
            throw entry.error;
        return entry.value;
    }
    /**
     * Subscribe to the change feed. The registration is an effect on the
     * calling context's fiber.
     * @param listener - called once per client-visible unit whose raw view changed by `Object.is` or that this pass
     *   compares for the first time, per driven event; `seq` is the driven event's seq, the watermark the value reflects through.
     * @returns the exact disposer that unsubscribes.
     */
    onChanged(listener) {
        const dispose = this.ctx.effect(() => {
            this.listeners.add(listener);
            return () => {
                this.listeners.delete(listener);
            };
        }, 'sessionProjections.onChanged()');
        return () => void dispose();
    }
    /**
     * Subscribe to the event-level change feed. The registration is an effect on
     * the calling context's fiber. The listener runs synchronously inside the
     * committed event's `session/event` handling, once after every unit has been
     * driven and after every {@link onChanged} call for that event. If an
     * {@link onChanged} listener throws during that drive, the listener still
     * receives the changes made before the throw.
     * @param listener - called once per driven event that changed at least one client-visible unit's raw view by
     *   `Object.is`, or compared one for the first time; `seq` is that event's seq, the watermark the values reflect through.
     * @returns the exact disposer that unsubscribes.
     */
    onEventChanged(listener) {
        const dispose = this.ctx.effect(() => {
            this.eventListeners.add(listener);
            return () => {
                this.eventListeners.delete(listener);
            };
        }, 'sessionProjections.onEventChanged()');
        return () => void dispose();
    }
    /**
     * One consistent cut over the selected registered units for one Session or
     * session data, read from the `sessionData` state cells (missing cells fold
     * lazily over the in-memory log). Only the selected units are computed; a
     * selection-free read folds every registered unit, reporting Host-only units
     * in `meta` without a value. Fully synchronous — every value and `asOfSeq`
     * reflect the same log position. Each value passes its unit's `viewSchema`
     * before leaving. A unit whose transition threw does not fail the read: its
     * value is the view of the prefix it accepted, its `meta.error` is `true`, and
     * the first such client-visible unit's thrown value is the snapshot's `error`.
     * @param subject - the Session or its data, writable or view; state is keyed by the data's view.
     * @param keys - optional key selection; only these units are computed.
     * @returns the snapshot; `values` is empty when no selected client-visible unit is registered.
     */
    getProjections(subject, keys) {
        const data = viewOf(subject);
        const values = {};
        const meta = {};
        let failure;
        const selected = selectedKeys(keys);
        for (const registration of this.viewCells.values()) {
            if (registration.refs === 0)
                continue;
            if (selected !== undefined && !selected.has(registration.def.key))
                continue;
            const entry = data.getState(registration.def.key);
            /* v8 ignore next -- a live view entry always has a live state entry: the two register and release in one effect. */
            if (entry === undefined)
                continue;
            meta[registration.def.key] = { ...entry.meta, stateVersion: registration.def.stateVersion };
            if (registration.def.wire === undefined)
                continue;
            if (entry.meta.error)
                failure ??= { error: entry.error };
            values[registration.def.key] = this.viewCell(registration, entry.value);
        }
        return { asOfSeq: cursorBefore(data.seq), values, meta, ...failure };
    }
    /**
     * {@link getProjections} for a Session.
     * @param session - the session whose projection values are read.
     * @param keys - optional key selection; only these units are computed.
     * @returns the snapshot; `values` is empty when no selected client-visible unit is registered.
     * @deprecated Use `getProjections(session, keys)`.
     */
    snapshot(session, keys) {
        return this.getProjections(session, keys);
    }
    /**
     * {@link getProjections} for session data.
     * @param data - the session data's view (`readonlyView()`); state is keyed by it.
     * @param keys - optional key selection; only these units are computed.
     * @returns the snapshot; `values` is empty when no selected client-visible unit is registered.
     * @deprecated Use `getProjections(data, keys)`.
     */
    snapshotData(data, keys) {
        return this.getProjections(data, keys);
    }
    /**
     * The keys a Session summary carries: every registered client-visible key
     * whose unit does not declare `summary: false`. The returned set is stable —
     * the same instance on every call — until a registration or its disposal
     * changes the key table, so a consumer may hold it across rows. Callers pass
     * it to a key-taking read face such as `getProjections(session, summaryKeys())`
     * or `getProjectionsFromCache(header, summaryKeys())`; those faces use the set as-is.
     * @returns the current summary key set; do not mutate it.
     */
    summaryKeys() {
        this.summaryKeySet ??= this.deriveSummaryKeys();
        return this.summaryKeySet;
    }
    /** Rebuild the summary key set from the current registrations. */
    deriveSummaryKeys() {
        const keys = new Set();
        for (const registration of this.viewCells.values()) {
            if (registration.refs === 0)
                continue;
            if (registration.def.wire === undefined || !registration.def.wire.summary)
                continue;
            keys.add(registration.def.key);
        }
        return keys;
    }
    /**
     * The zero-I/O read: runs each unit's `view` on the decoded state; runs no
     * transition and opens no log. The states come from `sessionData`'s
     * persisted cache for the header's lifecycle (`sessionData.getStatesFromCache`),
     * for every selected registered unit with a usable stored state. `values` holds the
     * client-visible units; `meta` covers every registered unit whose row
     * decoded, Host-only units included, each at its row's own seq with
     * `error: false` (a row holds no stop), so a selection without a
     * client-visible unit returns empty `values` beside its `meta`. Values are
     * as stale as their rows, never wrong, and never from an unrelated log;
     * `asOfSeq` is the stored record's own position, which the header cannot
     * relate to the log a caller later opens.
     * @param header - the Session's header, the only identity witness.
     * @param keys - optional key selection; only these units are read.
     * @param options - `acceptLowerFormatVersion: true` also accepts a record written under a lower
     *   Session format version than the header's; omitted, the record must carry the header's.
     * @returns the viewed block, or `undefined` when `sessionData` serves no stored state for the selection.
     */
    getProjectionsFromCache(header, keys, options) {
        const states = this.ctx.sessionData.getStatesFromCache(header, keys, options);
        if (states === undefined)
            return undefined;
        const values = {};
        const meta = {};
        for (const registration of this.viewCells.values()) {
            if (registration.refs === 0)
                continue;
            const key = registration.def.key;
            const row = states.meta[key];
            if (row === undefined || !Object.hasOwn(states.states, key))
                continue;
            meta[key] = { seq: row.seq, stateVersion: registration.def.stateVersion, registered: true, error: false };
            if (registration.def.wire === undefined)
                continue;
            values[key] = this.viewCell(registration, states.states[key]);
        }
        return { asOfSeq: states.asOfSeq, values, meta };
    }
    /**
     * View pass of the eager drive: compare each client-visible unit's state
     * with the reference this pass last compared — a unit without one publishes
     * its current view once — notify per-key listeners on each changed raw view
     * reference, then event listeners once. It runs only on the event whose seq
     * is the log's folded watermark, so a published seq is the watermark its
     * values reflect through. Stopped units publish nothing and are not warned
     * again. When a per-key listener throws, event listeners still receive the
     * changes collected before the throw, and the error then propagates.
     */
    publishView(session, event) {
        // A batch enters the log whole before its members publish in order: earlier
        // members dispatch while a read may already have folded the state past
        // them, so only the event at the log watermark labels a frame.
        if (event.seq !== session.seq - 1)
            return;
        const observed = this.listeners.size > 0 || this.eventListeners.size > 0;
        const changes = [];
        const view = session.readonlyView();
        try {
            for (const registration of this.viewCells.values()) {
                if (registration.refs === 0)
                    continue;
                const entry = view.getState(registration.def.key);
                if (entry === undefined || entry.meta.error)
                    continue;
                const state = entry.value;
                let cell = registration.cells.get(view);
                if (cell === undefined) {
                    cell = { views: [undefined, undefined] };
                    registration.cells.set(view, cell);
                }
                // A property check, not `=== undefined`: the state itself may be undefined.
                const changed = !Object.hasOwn(cell, 'previousState') || !Object.is(state, cell.previousState);
                cell.previousState = state;
                const wire = registration.def.wire;
                if (changed && wire !== undefined) {
                    const views = cell.views;
                    views[0] = views[1];
                    if (observed) {
                        views[1] = wire.view(state);
                        if (!Object.is(views[0], views[1])) {
                            const key = registration.def.key;
                            const value = wire.viewSchema.parse(views[1]);
                            changes.push({ key, val: value });
                            for (const listener of this.listeners) {
                                listener(session, key, value, event.seq);
                            }
                        }
                    }
                    else {
                        views[1] = undefined;
                    }
                }
                // An unchanged state keeps its current view as the valid comparison
                // value for the next state change.
            }
        }
        finally {
            if (changes.length > 0) {
                for (const listener of this.eventListeners) {
                    listener(session, changes, event.seq);
                }
            }
        }
    }
    /** Return one schema-validated wire value. */
    viewCell(registration, state) {
        const wire = registration.def.wire;
        /* v8 ignore next -- every caller filters to units with wire before calling viewCell. */
        if (wire === undefined)
            throw new Error(`session projection ${JSON.stringify(registration.def.key)} has no wire view`);
        return wire.viewSchema.parse(wire.view(state));
    }
}
export default SessionProjectionRegistry;
//# sourceMappingURL=index.js.map