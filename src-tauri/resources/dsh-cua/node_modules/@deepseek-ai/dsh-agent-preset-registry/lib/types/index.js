var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
import { Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { bindScopeParent, createScope, scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope';
import { stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include';
import { entryListProblem } from "./definition.js";
import { agentPresetProjectionDefinition, agentPresetSelectableProjectionDefinition } from "./session.js";
import { auditRows, leakedServices, mountPreset, serviceForMount } from "./mount.js";
import { activeCompositionModules, definitionComposition, mountedCompositionRows } from "./composition-inventory.js";
export { agentPresetProjectionDefinition } from "./session.js";
export { entryListProblem } from "./definition.js";
export { auditRows, leakedServices } from "./mount.js";
/** Registry of YAML-declared presets and the revisions live Agents retain. */
let AgentPresetRegistry = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _remoteExportList_decorators;
    let _readDocument_decorators;
    let _remoteComposedPreset_decorators;
    let _select_decorators;
    return class AgentPresetRegistry extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _remoteExportList_decorators = [Remote('list')];
            _readDocument_decorators = [Remote('read')];
            _remoteComposedPreset_decorators = [Remote('composed')];
            _select_decorators = [Remote('select')];
            __esDecorate(this, null, _remoteExportList_decorators, { kind: "method", name: "remoteExportList", static: false, private: false, access: { has: obj => "remoteExportList" in obj, get: obj => obj.remoteExportList }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _readDocument_decorators, { kind: "method", name: "readDocument", static: false, private: false, access: { has: obj => "readDocument" in obj, get: obj => obj.readDocument }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _remoteComposedPreset_decorators, { kind: "method", name: "remoteComposedPreset", static: false, private: false, access: { has: obj => "remoteComposedPreset" in obj, get: obj => obj.remoteComposedPreset }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _select_decorators, { kind: "method", name: "select", static: false, private: false, access: { has: obj => "select" in obj, get: obj => obj.select }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        config = __runInitializers(this, _instanceExtraInitializers);
        static inject = ['loader', 'sessionProjections', 'agents'];
        static Config = z.object({
            default: z.string(),
            selectedDefault: z.string().volatile(),
        });
        agentPresetProjectionHandle;
        selectableProjectionHandle;
        owner;
        definitions = new Map();
        generations = new Map();
        bindings = new WeakMap();
        switches = new Map();
        constructor(ctx, config) {
            super(ctx, 'agentPresets');
            this.config = config;
            this.owner = ctx;
        }
        async [Service.init]() {
            const ctx = this.owner;
            this.agentPresetProjectionHandle = await ctx.sessionProjections.register(agentPresetProjectionDefinition);
            this.selectableProjectionHandle = await ctx.sessionProjections.register(agentPresetSelectableProjectionDefinition);
            ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)); });
            ctx.on('session/event', (session, event) => {
                if (event.type === 'agent-preset/selected')
                    ctx.emit('agent-preset/selected', session.id, event.data.agentPreset);
            });
            // `running` is entered before the driver appends `turn/start`, so the record precedes the turn it covers.
            ctx.on('agent/status', ({ agent, status }) => { if (status === 'running')
                this.recordComposition(agent); });
        }
        /**
         * Record the preset an Agent is composed under when its Session's log names none, so
         * the turn about to start runs under a logged composition. The agent event dispatch
         * contains a failed append; the driver's own `turn/start` append then reports the Session.
         * @param agent - Agent entering `running`.
         */
        recordComposition(agent) {
            const composed = this.composedPreset(agent.ctx);
            if (composed === undefined || this.agentPresetProjectionHandle.stateOf(agent.session) !== null)
                return;
            agent.session.append('agent-preset/selected', { agentPreset: composed });
        }
        /** Default preset for a subsequently created session; undefined when the deployment configures none. */
        get defaultId() { return this.config.selectedDefault.get() ?? this.config.default; }
        /** The requested preset, or the default for a caller that names none. */
        requested(id) {
            const wanted = id ?? this.defaultId;
            if (wanted === undefined) {
                throw new RemoteError('agent-preset/no-default', 'No default agent preset is configured. Specify a preset or configure `default`.', {
                    available: [...this.definitions.keys()],
                });
            }
            return wanted;
        }
        /**
         * Read the preset recorded for a Session, including selections no longer in the roster.
         * @param session - Session whose committed preset selection is read.
         * @returns the recorded preset, or null when none was selected.
         */
        presetForSession(session) {
            return this.agentPresetProjectionHandle.stateOf(session);
        }
        /** Register and eagerly load a definition; activation failure remains visible in the roster.
         * @param definition Parsed configuration supplied by the declaring plugin.
         * @returns Definition disposer after activation or its diagnostic settles; the declaring plugin owns it.
         */
        async register(definition) {
            const context = this.ctx;
            if (!definition.id.trim())
                throw new Error('Preset id must not be empty');
            if (this.definitions.has(definition.id))
                throw new Error(`Duplicate agent preset: ${definition.id}`);
            const record = { config: definition, context, ready: Promise.resolve() };
            this.definitions.set(definition.id, record);
            let disposed = false;
            const unregister = async () => {
                if (disposed)
                    return;
                disposed = true;
                this.definitions.delete(definition.id);
                await record.ready;
                if (record.generation !== undefined) {
                    record.generation.retired = true;
                    await this.collect(record.generation);
                }
            };
            record.ready = this.activate(record);
            await record.ready;
            return unregister;
        }
        async activate(record) {
            const key = {};
            const scope = createScope(this.owner, key);
            try {
                const problem = entryListProblem(record.config.plugins);
                if (problem !== undefined)
                    throw new Error(problem);
                const context = scope.ctx.extend({ baseUrl: record.context.baseUrl });
                const mount = await mountPreset(context, record.config.id, record.config.plugins);
                const generation = { scope, key, mount, users: 0, retired: false };
                context.effect(() => {
                    this.generations.set(key, generation);
                    return () => { this.generations.delete(key); };
                }, 'agent-preset.mount');
                record.generation = generation;
            }
            catch (error) {
                record.broken = error.message;
                this.owner.logger.warn(`agent preset ${record.config.id}: ${record.broken}`);
                await scope.dispose();
            }
        }
        /**
         * Current activation diagnostic of a definition.
         *
         * A mount failure is final. A mounted tree is re-audited on every read: a
         * row waiting for a Host service activates by itself once that provider
         * finishes, so the audit waits for the Host Loader tree to settle before
         * reporting the row as unusable. Callers therefore must not run inside a
         * Host row's own activation, which the settlement would wait on.
         * @param record - the definition to audit.
         * @returns one line per unusable row, or undefined when the definition is usable.
         */
        async diagnostic(record) {
            await record.ready;
            if (record.generation === undefined)
                return record.broken;
            const tree = record.generation.mount.tree;
            let audit = await auditRows(tree);
            if (audit.pending.length > 0) {
                await this.owner.loader.await();
                audit = await auditRows(tree);
            }
            const lines = [...audit.failed, ...audit.pending];
            return lines.length === 0 ? undefined : lines.join('\n');
        }
        async collect(generation) {
            if (!generation.retired || generation.users !== 0)
                return;
            this.generations.delete(generation.key);
            await generation.scope.dispose();
        }
        generationFor(ctx) {
            const key = scopeOf(ctx);
            const parent = key === undefined ? undefined : scopeParentOf(key);
            return parent === undefined ? undefined : this.generations.get(parent);
        }
        /** Inspect retained revisions, or the exact revision an Agent joined.
         * @param ctx - optional Agent context; omission includes all retained revisions.
         * @returns detached module references and isolation diagnostics; no match returns an empty list.
         */
        inspectCompositions(ctx) {
            const joined = ctx === undefined ? undefined : this.generationFor(ctx);
            const generations = ctx === undefined ? [...this.generations.values()] : joined === undefined ? [] : [joined];
            return generations.map(({ mount }) => ({
                id: mount.presetId,
                modules: activeCompositionModules(mount.tree),
                leakedServices: leakedServices(this.owner, mount.fiber),
            }));
        }
        /** Read every declared preset, including activation failures.
         * @returns Display metadata and loading diagnostics.
         */
        async list() {
            const rows = await Promise.all([...this.definitions.values()].map(async (record) => {
                const broken = await this.diagnostic(record);
                return {
                    id: record.config.id,
                    ...(record.config.name === undefined ? {} : { name: record.config.name }),
                    ...(record.config.description === undefined ? {} : { description: record.config.description }),
                    ...(record.config.order === undefined ? {} : { order: record.config.order }),
                    ...(broken === undefined ? {} : { broken }),
                };
            }));
            return rows.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.id.localeCompare(b.id));
        }
        /** Read the selection roster.
         * @returns Current presets, each marked when it is the default.
         */
        async remoteExportList() {
            const defaultId = this.defaultId;
            return { presets: (await this.list()).map(row => ({ ...row, isDefault: row.id === defaultId })) };
        }
        /** Resolve an identity without starting an Agent.
         * @param id Explicit preset or the current default.
         * @returns Current metadata, including failure when activation failed.
         * @throws RemoteError `agent-preset/no-default` when `id` is omitted and no default is configured.
         */
        async resolve(id) {
            const wanted = this.requested(id);
            const record = this.definitions.get(wanted);
            if (record === undefined)
                throw new RemoteError('agent-preset/not-found', `Unknown agent preset: ${wanted}`, { agentPreset: wanted, available: [...this.definitions.keys()] });
            const broken = await this.diagnostic(record);
            return { id: wanted, ...(broken === undefined ? {} : { broken }) };
        }
        /** Read one declaration's child plugin list as YAML, for viewing only.
         * @param agentPreset Preset identity.
         * @returns The declared composition beside its published metadata.
         */
        readDocument(agentPreset) {
            const record = this.definitions.get(agentPreset);
            if (record === undefined) {
                return Promise.reject(new RemoteError('agent-preset/not-found', `Unknown agent preset: ${agentPreset}`, { agentPreset, available: [...this.definitions.keys()] }));
            }
            const { id, name, description, plugins } = record.config;
            // The Loader's own dialect, so `!!js` conditions read as declared rather than as expression objects.
            const content = stringifyEntryYaml(plugins, { lineWidth: -1 });
            return Promise.resolve({
                agentPreset: id, content, ...(name === undefined ? {} : { name }), ...(description === undefined ? {} : { description }),
            });
        }
        async retain(id) {
            const wanted = this.requested(id);
            while (true) {
                const record = this.definitions.get(wanted);
                if (record === undefined)
                    throw new RemoteError('agent-preset/not-found', `Unknown agent preset: ${wanted}`, { agentPreset: wanted, available: [...this.definitions.keys()] });
                const broken = await this.diagnostic(record);
                if (this.definitions.get(wanted) !== record)
                    continue;
                const generation = record.generation;
                if (broken !== undefined || generation === undefined) {
                    const reason = broken;
                    throw new RemoteError('agent-preset/invalid', reason, { agentPreset: wanted, reason });
                }
                generation.users++;
                return generation;
            }
        }
        async bind(ctx, generation) {
            const key = scopeOf(ctx);
            if (key === undefined)
                throw new Error('Agent preset binding requires a scoped context');
            const binding = this.bindings.get(key);
            if (binding?.generation === generation)
                return;
            if (binding !== undefined) {
                binding.parent.rebind(generation.key);
                const old = binding.generation;
                generation.users++;
                binding.generation = generation;
                old.users--;
                await this.collect(old);
            }
            else
                this.join(ctx, key, generation);
        }
        join(ctx, key, generation) {
            const binding = { parent: bindScopeParent(key, generation.key), generation };
            generation.users++;
            this.bindings.set(key, binding);
            ctx.effect(() => async () => {
                this.bindings.delete(key);
                binding.generation.users--;
                await this.collect(binding.generation);
            }, 'agent-preset.binding');
        }
        /** Bind an unpublished Agent to the current preset revision.
         * @param ctx Agent context from its setup callback.
         * @param id Requested preset, or the default.
         * @returns Bound preset identity.
         */
        async mount(ctx, id) {
            const generation = await this.retain(id);
            try {
                await this.bind(ctx, generation);
                return { id: generation.mount.presetId };
            }
            finally {
                generation.users--;
                await this.collect(generation);
            }
        }
        /** Join a child to the exact revision retained by its parent.
         * @param ctx Child Agent context.
         * @param parent Parent Agent context.
         * @returns Inherited preset id, or undefined in a preset-free composition.
         */
        composeFrom(ctx, parent) {
            const generation = this.generationFor(parent);
            if (generation === undefined) {
                if (parent.get('agentPresets')?.composedPreset(parent) !== undefined) {
                    throw new Error('Parent preset revision is unavailable');
                }
                return undefined;
            }
            // A child has no existing binding, so this path has no asynchronous cleanup.
            const key = scopeOf(ctx);
            if (key === undefined)
                throw new Error('Child preset binding requires a scope');
            if (this.bindings.has(key))
                throw new Error('Child already joined a preset');
            this.join(ctx, key, generation);
            return generation.mount.presetId;
        }
        /** Read the preset a live Agent uses.
         * @param ctx Agent context.
         * @returns Its preset id, if bound.
         */
        composedPreset(ctx) { return this.generationFor(ctx)?.mount.presetId; }
        /** Read the preset a Session's live Agent is composed under, which its log may not record yet.
         * @param agent Target Agent.
         * @returns Its preset id, or null when no preset composes it.
         */
        remoteComposedPreset(agent) {
            return Promise.resolve(this.composedPreset(agent.ctx) ?? null);
        }
        /** Read a service supplied inside an Agent's isolated preset group.
         * @param agent Agent whose composition is queried.
         * @param name Cordis service name.
         * @returns The service, or undefined.
         */
        serviceFor(agent, name) {
            const mount = this.generationFor(agent.ctx)?.mount;
            return mount === undefined ? undefined : serviceForMount(this.owner, mount, name);
        }
        /** Rebind an Agent whose preset can still change; the caller owns that check.
         * @param ctx Agent context.
         * @param id Requested preset.
         * @returns The bound identity.
         */
        async recompose(ctx, id) {
            const preset = await this.mount(ctx, id);
            try {
                this.owner.emit('tools/change');
            }
            catch (error) {
                this.owner.logger.warn(`Preset tools observer: ${String(error)}`);
            }
            return preset;
        }
        /** Select a preset while no turn is running and none has started under the
         * Session's recorded preset. A Session that records no preset stays
         * selectable whatever turns its log holds. A Session whose log records the
         * preset and whose Agent runs its current revision keeps its composition;
         * nothing is logged or announced.
         * @param agent Target Agent.
         * @param agentPreset Requested identity.
         * @returns Committed preset identity.
         * @throws RemoteError `agent-preset/locked` once the Session's preset is fixed.
         */
        async select(agent, agentPreset) {
            const turn = (this.switches.get(agent.id) ?? Promise.resolve()).then(async () => {
                const boundary = this.owner.agents.turnBoundaryOf(agent.session);
                if (boundary.openTurnStartSeq !== null || this.selectableProjectionHandle.stateOf(agent.session) === 'started') {
                    throw new RemoteError('agent-preset/locked', 'This session has already started', { sessionId: agent.id, agentPreset });
                }
                const current = this.definitions.get(agentPreset)?.generation;
                if (current !== undefined && this.generationFor(agent.ctx) === current
                    && this.agentPresetProjectionHandle.stateOf(agent.session) === agentPreset)
                    return agentPreset;
                const preset = await this.recompose(agent.ctx, agentPreset);
                agent.session.append('agent-preset/selected', { agentPreset: preset.id });
                return preset.id;
            });
            const guard = turn.catch(() => undefined);
            this.switches.set(agent.id, guard);
            try {
                return await turn;
            }
            finally {
                if (this.switches.get(agent.id) === guard)
                    this.switches.delete(agent.id);
            }
        }
        /** Read current registrations for cold transcript presentation.
         * @param id Preset identity or the default.
         * @returns A revision lease; dispose it after the scoped read completes.
         */
        async acquireScope(id) {
            const generation = await this.retain(id);
            let disposed = false;
            return { key: generation.key, [Symbol.asyncDispose]: async () => {
                    if (disposed)
                        return;
                    disposed = true;
                    generation.users--;
                    await this.collect(generation);
                } };
        }
        /** Read plugin rows without creating an Agent.
         * @returns Current declaration metadata and activation states.
         */
        compositionInventory() {
            return Promise.all([...this.definitions.values()].map(async (record) => {
                const { id, name, description } = record.config;
                const broken = await this.diagnostic(record);
                const read = definitionComposition(record.config.plugins, () => { throw new Error('Inactive definition'); });
                return { id, ...(name === undefined ? {} : { name }), ...(description === undefined ? {} : { description }),
                    isDefault: id === this.defaultId,
                    ...(broken === undefined ? {} : { broken }),
                    rows: record.generation === undefined ? ('rows' in read ? read.rows : []) : mountedCompositionRows(record.generation.mount.tree) };
            }));
        }
    };
})();
export { AgentPresetRegistry };
export default AgentPresetRegistry;
//# sourceMappingURL=index.js.map