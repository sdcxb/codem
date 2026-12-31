import { Service } from "@deepseek-ai/cordis";
import { HarnessError } from "@deepseek-ai/dsh-error";
import { SessionForkError, SessionLogOffset, SessionSeq, buildForkSeed, buildSessionHeader, needsInheritedSeedMarker } from "@deepseek-ai/dsh-session";
import { deepFreeze } from "@deepseek-ai/dsh-util-values";
//#region lib/types/state.js
/**
* The State Map behind `ctx.sessionData`: the registration table of state
* definitions and, per data view, one cell per key holding the state and the
* seq of the last event folded into it.
* @module @deepseek-ai/dsh-session-data/state
*/
/**
* `HarnessError` code with which `register` refuses to share a key that is
* live at another `stateVersion`.
*/
const SESSION_STATE_VERSION_CONFLICT = "SESSION_STATE_VERSION_CONFLICT";
/**
* `HarnessError` code of a drive asked to fold across a seq the committed log
* does not hold; the Session log invariant keeps it from firing.
*/
const SESSION_STATE_LOG_GAP = "SESSION_STATE_LOG_GAP";
/**
* The registry key of a Session or session data: its data's read-only view.
* A view passed directly is its own key.
* @param source - a Session, writable data, or a view.
* @returns the view the cells are keyed by.
*/
function viewOf(source) {
	return "readonlyView" in source ? source.readonlyView() : source;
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
* Narrow one key selection to the set a read loop consults.
* @param keys - the caller's selection, or `undefined` for every key.
* @returns the selection as a set, or `undefined` when no selection was given.
*/
function selectedKeys(keys) {
	if (keys === void 0) return void 0;
	return keys instanceof Set ? keys : new Set(keys);
}
/** The meta of one generation's cell. */
function metaOf(def, cell, registered) {
	return {
		seq: cell.observedSeq,
		stateVersion: def.stateVersion,
		registered,
		error: cell.failure !== void 0
	};
}
/**
* The registration table and the per-view cells of one `sessionData` service.
* Cells build lazily — a key registered after events flowed, or a session
* older than the registry, folds `init` over the in-memory log on first
* touch (event or read). A transition that throws stops its key for that
* data at the event before the throw: the cell keeps the accepted prefix and
* folds nothing more, while other keys keep advancing; reads report the stop
* through the entry's `meta`/`error`, and handle reads throw the value.
* Registrants sharing a key share one generation and are counted. The last
* release stops advancing the generation; `getState` and `getStates` keep
* serving each data's existing cell of it frozen, with `registered` false, until
* the key registers again and the new generation refolds the log; retained
* handles still fold new events on demand using the original generation.
*/
var SessionStateRegistry = class {
	entries = /* @__PURE__ */ new Map();
	/**
	* Retain one registration on `ctx`'s fiber: share the live generation of its
	* key, or start a new one. Conflicts throw synchronously inside the effect.
	* @param ctx - the registrant's context, whose fiber owns the effect.
	* @param registration - key, initial state, transition, and persisted form.
	* @returns the generation retained and the effect disposer releasing it.
	* @throws `HarnessError` with code {@link SESSION_STATE_VERSION_CONFLICT}, synchronously, when the key is
	*   live at another `stateVersion`.
	*/
	retain(ctx, registration) {
		const erased = {
			key: registration.key,
			init: (header, inheritedEventCount) => registration.init(header, inheritedEventCount),
			apply: (state, event) => registration.apply(state, event),
			stateVersion: registration.stateVersion,
			stateSchema: registration.stateSchema
		};
		let entry;
		const dispose = ctx.effect(() => {
			const key = erased.key;
			const existing = this.entries.get(key);
			if (existing === void 0 || existing.refs === 0) {
				entry = {
					def: erased,
					cells: /* @__PURE__ */ new WeakMap(),
					refs: 1
				};
				this.entries.set(key, entry);
			} else {
				if (existing.def.stateVersion !== erased.stateVersion) throw new HarnessError(`session state key ${JSON.stringify(key)} is already registered at stateVersion ${String(existing.def.stateVersion)}; refusing to share it with stateVersion ${String(erased.stateVersion)}`, SESSION_STATE_VERSION_CONFLICT);
				existing.refs += 1;
				entry = existing;
			}
			return () => {
				entry.refs -= 1;
			};
		}, "sessionData.register()");
		return {
			entry,
			dispose
		};
	}
	/**
	* Build the handle of one retained generation.
	* @param entry - the generation the handle reads.
	* @param dispose - the effect disposer releasing the registration.
	* @returns the handle.
	*/
	handleFor(entry, dispose) {
		const handle = {
			async dispose() {
				await dispose();
			},
			stateOf: (subject) => {
				const cell = this.cellFor(entry, viewOf(subject));
				if (cell.failure !== void 0) throw cell.failure.error;
				return cell.state;
			},
			readerFor: (subject) => () => handle.stateOf(subject)
		};
		return handle;
	}
	/**
	* Advance every live generation through one committed event in registration
	* order — lazily build or catch up its cell over the log prefix, then apply.
	* A transition that throws stops its key at the event before, records the
	* thrown value, and folds nothing more; the other keys still advance.
	* @param view - the data view whose events are folded.
	* @param event - the committed event every live cell reaches.
	* @returns the keys whose transition threw during this advance, with the seq they stopped at and the thrown values.
	*/
	advance(view, event) {
		const failures = [];
		for (const entry of this.entries.values()) {
			if (entry.refs === 0) continue;
			let cell = entry.cells.get(view);
			if (cell?.failure !== void 0) continue;
			if (cell === void 0) {
				cell = this.buildCell(entry.def, view.header, view.inheritedEventCount, view.snapshotEvents(SessionLogOffset(0), SessionLogOffset(event.seq)));
				entry.cells.set(view, cell);
			} else this.advanceCell(entry.def, cell, view, event.seq === 0 ? -1 : SessionSeq(event.seq - 1));
			try {
				if (cell.failure !== void 0) throw cell.failure.error;
				if (cell.observedSeq < event.seq) {
					cell.state = entry.def.apply(cell.state, event);
					cell.observedSeq = event.seq;
				}
			} catch (error) {
				cell.failure ??= { error };
				failures.push({
					key: entry.def.key,
					seq: cell.observedSeq,
					error
				});
			}
		}
		return failures;
	}
	/**
	* Read one key's state at the log end: a live generation advances first; a
	* released generation serves its existing cell without advancing.
	* @param view - the data view whose state is read.
	* @param key - the state key.
	* @returns the state and its meta, or `undefined` when the key is not registered or a released generation has no cell for `view`.
	*/
	getState(view, key) {
		const entry = this.entries.get(key);
		if (entry === void 0) return void 0;
		return this.readEntry(entry, view);
	}
	/**
	* Read every selected key as {@link getState} does.
	* @param view - the data view whose states are read.
	* @param keys - optional key selection; omitted reads every key in the table. A released
	*   generation is served either way, frozen, when it has a cell for `view`.
	* @returns the states and meta per served key at the log end.
	*/
	getStates(view, keys) {
		const selected = selectedKeys(keys);
		const states = {};
		const meta = {};
		let failure;
		for (const entry of this.entries.values()) {
			if (selected !== void 0 && !selected.has(entry.def.key)) continue;
			const read = this.readEntry(entry, view);
			if (read === void 0) continue;
			states[entry.def.key] = read.value;
			meta[entry.def.key] = read.meta;
			if (read.meta.error) failure ??= { error: read.error };
		}
		return {
			asOfSeq: cursorBefore(view.seq),
			states,
			meta,
			...failure
		};
	}
	/**
	* Decode stored rows through the registration table: a row is served when
	* its key is live, its `ver` equals the generation's `stateVersion`, and its
	* `val` passes the generation's `stateSchema`; any other row is skipped.
	* @param rows - stored rows keyed by state key.
	* @param keys - optional key selection; omitted decodes every row.
	* @returns the decoded states with `asOfSeq` at the lowest served row, or `undefined` when no row decodes.
	*/
	decodeCheckpoint(rows, keys) {
		const states = {};
		const meta = {};
		let asOfSeq;
		for (const { entry, state, seq } of this.decodeRows(rows, keys)) {
			states[entry.def.key] = state;
			meta[entry.def.key] = {
				seq,
				stateVersion: entry.def.stateVersion,
				registered: true,
				error: false
			};
			if (asOfSeq === void 0 || seq < asOfSeq) asOfSeq = seq;
		}
		return asOfSeq === void 0 ? void 0 : {
			asOfSeq,
			states,
			meta
		};
	}
	/**
	* Install the rows {@link decodeCheckpoint} accepts as the starting cells of
	* `data`, then fold each seeded key to the log end to validate its row. A row
	* past the log end, or one whose key already has a cell past the row, is
	* skipped. A row whose key cannot be folded through the log (its transition
	* throws) is discarded, and the key folds from `init` on its first read like
	* a key without a row; a key without a row is not folded here. Nothing
	* throws: a failure met while folding from `init` is reported through that
	* read's meta. The State Map checks only `stateSchema` and `apply`; a
	* definition's own view of the state is its own responsibility, and a view
	* that rejects the restored state fails where it is viewed.
	* @param data - a Session, writable data, or a view; cells are keyed by the data's view, as every read resolves them.
	* @param rows - stored rows keyed by state key.
	*/
	restoreFromCheckpoint(data, rows) {
		const view = viewOf(data);
		const end = cursorBefore(view.seq);
		for (const { entry, state, seq } of this.decodeRows(rows, void 0)) {
			if (seq > end) continue;
			const cell = entry.cells.get(view);
			/* v8 ignore next -- providers restore before any read or event builds a cell for the opened data. */
			if (cell !== void 0 && cell.observedSeq > seq) continue;
			const seededCell = {
				state,
				observedSeq: seq
			};
			entry.cells.set(view, seededCell);
			this.advanceCell(entry.def, seededCell, view, end);
			if (seededCell.failure !== void 0) entry.cells.delete(view);
		}
	}
	/** The selected rows a live generation accepts, in row order; see {@link decodeCheckpoint}. */
	decodeRows(rows, keys) {
		const selected = selectedKeys(keys);
		const decoded = [];
		for (const [key, row] of Object.entries(rows)) {
			if (selected !== void 0 && !selected.has(key)) continue;
			const entry = this.entries.get(key);
			if (entry === void 0 || entry.refs === 0) continue;
			const { stateSchema } = entry.def;
			if (stateSchema === void 0 || row.ver !== entry.def.stateVersion) continue;
			let state;
			try {
				state = stateSchema.parse(row.val);
			} catch {
				continue;
			}
			decoded.push({
				entry,
				state,
				seq: row.seq
			});
		}
		return decoded;
	}
	/** Read one generation for `view`; see {@link getState}. A released generation is read without advancing. */
	readEntry(entry, view) {
		const registered = entry.refs > 0;
		const cell = registered ? this.cellFor(entry, view) : entry.cells.get(view);
		if (cell === void 0) return void 0;
		const meta = metaOf(entry.def, cell, registered);
		return cell.failure === void 0 ? {
			value: cell.state,
			meta
		} : {
			value: cell.state,
			meta,
			error: cell.failure.error
		};
	}
	/** Fold one generation from init over `events`, producing a cell watermarked at the last accepted event. */
	buildCell(def, header, inheritedEventCount, events) {
		let state = def.init(header, inheritedEventCount);
		let observedSeq = -1;
		for (const event of events) {
			try {
				state = def.apply(state, event);
			} catch (error) {
				return {
					state,
					observedSeq,
					failure: { error }
				};
			}
			observedSeq = event.seq;
		}
		return {
			state,
			observedSeq
		};
	}
	/** Read (or lazily build, folding the full in-memory log) one generation's cell. */
	cellFor(entry, view) {
		let cell = entry.cells.get(view);
		if (cell === void 0) {
			cell = this.buildCell(entry.def, view.header, view.inheritedEventCount, view.snapshotEvents());
			entry.cells.set(view, cell);
		} else this.advanceCell(entry.def, cell, view, cursorBefore(view.seq));
		return cell;
	}
	/** Advance one existing cell through a contiguous Session prefix; a stopped cell stays where it is. */
	advanceCell(def, cell, view, throughSeq) {
		if (cell.failure !== void 0 || cell.observedSeq >= throughSeq) return;
		for (let seq = cell.observedSeq + 1; seq <= throughSeq; seq++) {
			const event = view.eventAt(SessionSeq(seq));
			/* v8 ignore next 3 -- throughSeq never exceeds the committed log, whose seqs are contiguous by the Session invariant. */
			if (event === void 0 || event.seq !== seq) throw new HarnessError(`session state ${JSON.stringify(def.key)} cannot advance across missing seq ${String(seq)}`, SESSION_STATE_LOG_GAP);
			try {
				cell.state = def.apply(cell.state, event);
			} catch (error) {
				cell.failure = { error };
				return;
			}
			cell.observedSeq = SessionSeq(seq);
		}
	}
};
//#endregion
//#region lib/types/data.js
/**
* Session data: one Session's header, inherited cut, and event log, and the
* service that creates and opens it.
* @module @deepseek-ai/dsh-session-data
*/
/** `HarnessError` code with which a read open rejects a stored log that fails Session validation; `cause` is the validation error. */
const SESSION_DATA_CORRUPT = "SESSION_DATA_CORRUPT";
/** `HarnessError` code with which read-only Session data rejects `append`. */
const SESSION_DATA_READONLY = "SESSION_DATA_READONLY";
/**
* `HarnessError` code with which `register` refuses a persisted form that is
* invalid: `stateVersion` is not a non-negative integer, or `stateVersion` and
* `stateSchema` are not given together.
*/
const SESSION_STATE_INVALID_PERSISTED_FORM = "SESSION_STATE_INVALID_PERSISTED_FORM";
/** `HarnessError` code of a kernel read whose state key is not registered on the data's service. */
const SESSION_STATE_UNREGISTERED = "SESSION_STATE_UNREGISTERED";
/**
* `HarnessError` code of `create` and `open` called on a `sessionData` service
* instance that has expired, and of the core array data's `fork`, which does
* not create children through a service.
*/
const SESSION_DATA_SERVICE_UNAVAILABLE = "SESSION_DATA_SERVICE_UNAVAILABLE";
/**
* Compute the child of {@link ReadonlySessionData.fork} from the source data:
* validate the fork point, build the seeded child header and the child log
* (`buildForkSeed`), and the parent source whose shared prefix ends at
* `at + 1`, or at `source.persistedEventCount` when that is smaller. The child
* inherits `source.header.cwd` unless `options.meta.cwd` overrides it.
* @param source - fork source data.
* @param childId - identity of the new child Session.
* @param options - fork point and child header fields.
* @returns what the `sessionData` service creates the child from.
* @throws {@link SessionForkError} with code `INVALID_BOUNDARY` when `at` is not an event of `source`.
*/
function buildForkCreation(source, childId, options) {
	const { at, meta } = options;
	const events = source.snapshotEvents();
	if (at >= events.length) throw new SessionForkError(`fork boundary ${at} does not exist in session "${source.header.id}" (last seq: ${events.at(-1)?.seq ?? "none"})`, "INVALID_BOUNDARY");
	if (events[at]?.seq !== at) throw new SessionForkError(`fork boundary ${at} does not match a contiguous event seq in session "${source.header.id}"`, "INVALID_BOUNDARY");
	const endSeq = SessionLogOffset(Math.min(at + 1, source.persistedEventCount ?? at + 1));
	return {
		header: buildSessionHeader(childId, {
			...source.header.cwd === void 0 ? {} : { cwd: source.header.cwd },
			...meta,
			isSeeded: true
		}),
		options: {
			seed: buildForkSeed(events, at),
			inheritedEventCount: SessionLogOffset(at + 1),
			parentSource: {
				sessionId: source.header.id,
				endSeq
			}
		}
	};
}
/**
* Service (`ctx.sessionData`) that creates and opens {@link SessionData}. Data
* binds the service instance that created it for its whole lifetime. Once this
* instance expires, because its plugin unloads or restarts, it creates and opens
* nothing more: `create` and a provider's `open` refuse with
* {@link SESSION_DATA_SERVICE_UNAVAILABLE} before any storage access, so a fork
* of data bound to an expired instance is refused and nothing is stored, as if
* the Session's persistence had failed. A replacement service never adopts
* existing data.
* The service also holds the State Map: registered state definitions and, per
* data view, one cell per key. A prepended `session/event` listener advances
* every live registration to the committed event in registration order; a read
* advances the read keys to the log end. A transition that throws stops its key
* at the watermark before the failure for that data: the key keeps the accepted
* prefix as its state, reports the thrown value through its meta, and folds no
* later event; other keys are unaffected. The service warns once per failed key.
*/
var SessionDataService = class extends Service {
	states = new SessionStateRegistry();
	/** Set when the plugin unloads or restarts; an expired instance creates and opens nothing. */
	expired = false;
	constructor(ctx) {
		super(ctx, "sessionData");
		ctx.effect(() => () => {
			this.expired = true;
		}, "sessionData.lifetime()");
		ctx.on("session/event", (session, event) => {
			for (const { key, seq, error } of this.states.advance(session.readonlyView(), event)) this.ctx.logger.warn(`session "${session.id}" state ${JSON.stringify(key)} stopped at seq ${String(seq)}: ${String(error)}`);
		}, { prepend: true });
	}
	/**
	* Register one state definition on the calling context's fiber. Registrants
	* sharing a key share the first definition and are counted; a `stateVersion`
	* different from the live generation's throws synchronously. The final
	* release keeps the generation's cells readable without advancing them until
	* the key registers again, which starts a new generation from `init`.
	* @param registration - key, initial state, transition, and persisted form.
	* @returns the registration's effect disposer, awaitable to the handle after the registration handoff.
	* @throws `HarnessError` with code {@link SESSION_STATE_INVALID_PERSISTED_FORM}, synchronously, when the persisted
	*   form is invalid (`stateVersion` is not a non-negative integer, or `stateVersion` and `stateSchema` are not given
	*   together), and with code `SESSION_STATE_VERSION_CONFLICT` when the key is live at another `stateVersion`.
	*/
	register(registration) {
		const { key, stateVersion, stateSchema } = registration;
		if (stateVersion === void 0) {
			if (stateSchema !== void 0) throw new HarnessError(`session state ${JSON.stringify(key)} stateSchema requires a stateVersion`, SESSION_STATE_INVALID_PERSISTED_FORM);
		} else {
			if (!Number.isSafeInteger(stateVersion) || stateVersion < 0) throw new HarnessError(`session state ${JSON.stringify(key)} stateVersion must be a non-negative integer, got ${String(stateVersion)}`, SESSION_STATE_INVALID_PERSISTED_FORM);
			if (stateSchema === void 0) throw new HarnessError(`session state ${JSON.stringify(key)} stateVersion ${String(stateVersion)} requires a stateSchema`, SESSION_STATE_INVALID_PERSISTED_FORM);
		}
		const { entry, dispose } = this.states.retain(this.ctx, registration);
		const owner = this.ctx;
		const ready = this.handoff(entry, dispose);
		let observed = false;
		ready.catch((error) => {
			setImmediate(() => {
				if (observed) return;
				if (owner.fiber.state !== 1 && owner.fiber.state !== 2) return;
				owner.logger.error(error);
			});
		});
		return Object.assign(dispose, {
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
			[Symbol.toStringTag]: "Promise"
		});
	}
	/** Observe disposal during the asynchronous registration handoff before exposing a reader. */
	async handoff(entry, dispose) {
		await Promise.resolve();
		this.ctx.fiber.assertActive();
		return this.states.handleFor(entry, dispose);
	}
	/**
	* Read one registered state of `data` at its log end. A live key advances
	* first; a released key serves its existing cell without advancing.
	* @param data - the Session data, writable or view; cells are keyed by its view.
	* @param key - the registered state key.
	* @returns the state and its meta, or `undefined` when the key is not registered or a released generation has no cell for `data`.
	*/
	getState(data, key) {
		return this.states.getState(viewOf(data), key);
	}
	/**
	* Read every selected registered state of `data` as {@link getState} does.
	* @param data - the Session data, writable or view; cells are keyed by its view.
	* @param keys - optional key selection; omitted reads every registered key, released generations with a cell for `data` included.
	* @returns the states and meta per served key; `asOfSeq` is the log end.
	*/
	getStates(data, keys) {
		return this.states.getStates(viewOf(data), keys);
	}
	/**
	* Read the stored states of a Session from the persisted cache: decodes the
	* stored rows for `header`; runs no transition and opens no log. The record
	* of `header.id` is accepted only when its lifecycle identity matches the
	* header, and each row is decoded through the registered `stateVersion` and
	* `stateSchema`. The base implementation serves nothing.
	* @param _header - the Session's header, the only identity witness.
	* @param _keys - optional key selection; omitted decodes every registered persisted key.
	* @param _options - `acceptLowerFormatVersion: true` also accepts a record written under a lower
	*   Session format version than the header's; omitted, the record must carry the header's.
	* @returns the decoded states with `asOfSeq` at the lowest served row, or `undefined` when no key decodes.
	*/
	getStatesFromCache(_header, _keys, _options) {}
	async create(headerOrId, metaOrOptions, options) {
		this.assertLive(typeof headerOrId === "string" ? headerOrId : headerOrId.id);
		if (typeof headerOrId === "string") return await this.createData(buildSessionHeader(headerOrId, metaOrOptions), options ?? {});
		return await this.createData(headerOrId, metaOrOptions ?? {});
	}
	/**
	* Refuse when this instance has expired. `create` calls it first; a provider's
	* `open` calls it before opening a handle, so the refusal precedes every
	* storage access.
	* @param id - the Session the caller asked for, named in the error.
	* @throws `HarnessError` with code {@link SESSION_DATA_SERVICE_UNAVAILABLE} once the instance expired.
	*/
	assertLive(id) {
		if (!this.expired) return;
		throw new HarnessError(`session "${id}" data needs a live "sessionData" service; this one has unloaded`, SESSION_DATA_SERVICE_UNAVAILABLE);
	}
};
//#endregion
//#region lib/types/data-array.js
/**
* Array-backed Session data and its read-only forwarding view.
* @module @deepseek-ai/dsh-session-data/data-array
*/
/**
* Array-backed Session data holding all array behavior. The `writable` flag
* alone separates read-only instances (this class) from {@link ArraySessionData}.
* `flush` and `close` do nothing. The data binds the `sessionData` service it
* is constructed with, the service that creates it, for its whole lifetime: a
* service mounted later never adopts the data. State reads go to that service,
* which holds the data's State Map: after it unloads, its registrations are
* released and reads serve their last states with `registered: false`.
*/
var ReadonlyArraySessionData = class {
	header;
	inheritedEventCount;
	/** The `sessionData` service the data was constructed with. */
	#service;
	/** Accepted events; `append` grows them only on writable instances. */
	events;
	/** Cached immutable full snapshot, reused until the next append. */
	eventsSnapshot;
	view;
	/**
	* @param log - log from `checkSessionLog`; the data takes ownership of `log.events`.
	* @param service - the `sessionData` service the data binds: the service that creates it.
	*/
	constructor(log, service) {
		this.header = log.header;
		this.inheritedEventCount = log.inheritedEventCount;
		this.events = log.events;
		this.#service = service;
	}
	/**
	* The bound `sessionData` service. A private field behind a getter keeps the
	* service out of structural comparisons of data, which would otherwise walk
	* into its Cordis proxy.
	*/
	get service() {
		return this.#service;
	}
	get seq() {
		return SessionLogOffset(this.events.length);
	}
	get isEmpty() {
		return this.events.length === 0;
	}
	/**
	* Transitional synchronous random access for the projection registry only.
	* @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
	* Use a Projection state or {@link ReadonlySessionData.readEvents}.
	* See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
	*/
	eventAt(seq) {
		return this.events[seq];
	}
	/**
	* Transitional synchronous range read for the projection registry only.
	* @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
	* Use a Projection state or {@link ReadonlySessionData.readEvents}.
	* See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
	*/
	snapshotEvents(fromSeq = SessionLogOffset(0), toSeqExclusive = this.seq) {
		if (fromSeq === 0 && toSeqExclusive === this.events.length) {
			this.eventsSnapshot ??= Object.freeze([...this.events]);
			return this.eventsSnapshot;
		}
		return Object.freeze(this.events.slice(fromSeq, toSeqExclusive));
	}
	readEvents(fromSeq = SessionLogOffset(0), toSeqExclusive = this.seq) {
		return Promise.resolve(this.snapshotEvents(fromSeq, toSeqExclusive));
	}
	/**
	* Return this data's read-only view: a read-only instance itself, otherwise one cached forwarding view.
	* @returns the same object on every call.
	*/
	readonlyView() {
		if (!this.writable) return this;
		return this.view ??= new ReadonlySessionDataView(this);
	}
	getState(key) {
		return this.service.getState(this, key);
	}
	getStates(keys) {
		return this.service.getStates(this, keys);
	}
	fork(_childId, _options) {
		return Promise.reject(new HarnessError(`session "${this.header.id}" array data does not implement fork`, SESSION_DATA_SERVICE_UNAVAILABLE));
	}
	/** Whether this instance accepts `append`; writable subclasses override it to return true. */
	get writable() {
		return false;
	}
	/**
	* Add committed events to the in-memory log; see {@link SessionData.append}.
	* @param events - validated, deeply frozen events at the next sequence numbers.
	* @throws `HarnessError` with code {@link SESSION_DATA_READONLY} on a read-only instance.
	*/
	append(events) {
		if (!this.writable) throw new HarnessError(`session "${this.header.id}" data is read-only`, SESSION_DATA_READONLY);
		for (const event of events) this.events.push(event);
		this.eventsSnapshot = void 0;
	}
	/** Do nothing: array data owns no write handle; see {@link SessionData.flush}. */
	flush() {
		return Promise.resolve();
	}
	/** Do nothing: array data owns no write handle; see {@link SessionData.close}. */
	close() {
		return Promise.resolve();
	}
};
/** View that forwards every read to its source data. */
var ReadonlySessionDataView = class {
	source;
	constructor(source) {
		this.source = source;
	}
	get header() {
		return this.source.header;
	}
	get inheritedEventCount() {
		return this.source.inheritedEventCount;
	}
	get seq() {
		return this.source.seq;
	}
	get isEmpty() {
		return this.source.isEmpty;
	}
	readEvents(fromSeq, toSeqExclusive) {
		return this.source.readEvents(fromSeq, toSeqExclusive);
	}
	/**
	* Transitional synchronous random access for the projection registry only.
	* @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
	* Use a Projection state or {@link ReadonlySessionData.readEvents}.
	* See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
	*/
	eventAt(seq) {
		return this.source.eventAt(seq);
	}
	/**
	* Transitional synchronous range read for the projection registry only.
	* @deprecated Existing logic may remain unmigrated for now, but new calls are prohibited.
	* Use a Projection state or {@link ReadonlySessionData.readEvents}.
	* See the [Agent Note](../../../../.agents/notes/implemented/architecture/2026-09-09-deprecate-synchronous-session-event-reads.md).
	*/
	snapshotEvents(fromSeq, toSeqExclusive) {
		return this.source.snapshotEvents(fromSeq, toSeqExclusive);
	}
	getState(key) {
		return this.source.getState(key);
	}
	getStates(keys) {
		return this.source.getStates(keys);
	}
	fork(childId, options) {
		return this.source.fork(childId, options);
	}
};
/** Writable array-backed {@link SessionData} without a write handle: {@link ReadonlyArraySessionData} with its `writable` flag set. */
var ArraySessionData = class extends ReadonlyArraySessionData {
	get writable() {
		return true;
	}
};
/**
* Append the tagged inherited marker that constructing a fresh fork child would
* append, so storage can receive the complete child log before the Session exists.
* Does nothing for an unseeded header or when the event at the inherited cut is already that marker.
* @param log - log from `checkSessionLog`; `log.events` grows in place.
*/
function appendInheritedSeedMarker(log) {
	if (!needsInheritedSeedMarker(log.header, log.events, log.inheritedEventCount)) return;
	const marker = {
		type: "session/end-seed",
		seq: SessionSeq(log.events.length),
		time: Date.now(),
		data: { inherited: true }
	};
	log.events.push(deepFreeze(marker));
}
//#endregion
export { ArraySessionData, ReadonlyArraySessionData, SESSION_DATA_CORRUPT, SESSION_DATA_READONLY, SESSION_DATA_SERVICE_UNAVAILABLE, SESSION_STATE_INVALID_PERSISTED_FORM, SESSION_STATE_LOG_GAP, SESSION_STATE_UNREGISTERED, SESSION_STATE_VERSION_CONFLICT, SessionDataService, appendInheritedSeedMarker, buildForkCreation };
