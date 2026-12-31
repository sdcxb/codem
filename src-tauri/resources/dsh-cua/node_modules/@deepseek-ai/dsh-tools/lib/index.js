import { A as validateJsonSchemaValue, C as ToolOutputError, D as isJsonSchemaRecord, E as assertSupportedJsonSchema, M as ToolRegistryUnavailableError, O as isPlainJsonArray, S as ToolNotFoundError, T as assertObjectJsonSchema, _ as RUN_CODE_NAME, b as ToolCompositionError, c as assertToolDefinition, d as listToolCandidates, f as mergeToolCandidate, g as HostUnsupportedError, h as HostUnavailableError, j as ToolBatchExecutionError, k as isPlainJsonRecord, l as collectToolCandidates, m as resolveToolList, o as executeToolBatch, p as resolveToolCandidate, t as ToolExecutionPipeline, u as findToolCandidate, v as TOOL_ABORTED, w as JsonSchemaError, x as ToolContextUnavailableError, y as TOOL_ABORTED_BEFORE_DISPATCH } from "./shared-DQyaYz78.js";
import { Service } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { AnonymousEntries, NamedEntries, ScopedLayers, scopeChainOf, scopeOf } from "@deepseek-ai/dsh-scope";
import { HarnessError } from "@deepseek-ai/dsh-llm";
import { snapshotJsonValue } from "@deepseek-ai/dsh-util-values";
//#region lib/types/schema.js
/** Unified JSON-value schema DSL, inference, compilation, and tool definition helpers. @module dsh-tools/schema */
const ANNOTATION_KEYS = [
	"description",
	"title",
	"default",
	"examples"
];
/** Throw one author-schema violation through the shared schema error type. */
function authorError(message) {
	throw new JsonSchemaError([message]);
}
/** Copy own annotation fields for validation by the raw-schema boundary. */
function copyAnnotations(source, target) {
	if (Object.hasOwn(source, "description")) target.description = source.description;
	if (Object.hasOwn(source, "title")) target.title = source.title;
	if (Object.hasOwn(source, "default")) target.default = source.default;
	if (Object.hasOwn(source, "examples")) target.examples = source.examples;
}
/** Reject author-only keys outside one node's declared vocabulary. */
function assertAuthorKeys(source, path, allowed) {
	for (const key of Object.keys(source)) if (!allowed.includes(key)) authorError(`${path}.${key} is not supported by the value schema DSL`);
}
/** Install a compiled node without giving `__proto__` assignment semantics. */
function assignCompiledNode(destination, node) {
	switch (destination.kind) {
		case "root":
			destination.holder.value = node;
			break;
		case "property":
			Object.defineProperty(destination.target, destination.key, {
				value: node,
				enumerable: true,
				configurable: true,
				writable: true
			});
			break;
		case "item":
			destination.target.items = node;
			break;
		case "one-of":
			destination.target[destination.index] = node;
			break;
	}
}
/** Install a compiled property map at its root or containing object node. */
function assignCompiledPropertyMap(destination, compiled) {
	if (destination.kind === "root") destination.holder.value = compiled;
	else destination.target.properties = compiled.properties;
}
/** Execute an author-schema compilation task graph without recursive descent. */
function runSchemaCompiler(initial) {
	const seen = /* @__PURE__ */ new Set();
	const tasks = [initial];
	for (let task = tasks.pop(); task !== void 0; task = tasks.pop()) {
		if (task.kind === "leave") {
			seen.delete(task.input);
			continue;
		}
		if (task.kind === "property-map-tail") {
			if (task.required.length > 0) {
				task.compiled.required = task.required;
				if (task.destination.kind === "object") task.destination.target.required = task.required;
			}
			continue;
		}
		if (task.kind === "property") {
			if (!isJsonSchemaRecord(task.property)) authorError(`${task.path} must be a value schema object`);
			if (Object.hasOwn(task.property, "required") && task.property.required !== true) authorError(`${task.path}.required must be true when present`);
			if (Object.hasOwn(task.property, "required") && task.property.required === true) task.required.push(task.key);
			tasks.push({
				kind: "value",
				input: task.property,
				path: task.path,
				allowRequired: true,
				destination: {
					kind: "property",
					target: task.properties,
					key: task.key
				}
			});
			continue;
		}
		if (task.kind === "property-map") {
			if (!isJsonSchemaRecord(task.input)) authorError(`${task.path} must be an object of value schemas`);
			if (seen.has(task.input)) authorError(`${task.path} is circular`);
			seen.add(task.input);
			const compiled = { properties: {} };
			const required = [];
			assignCompiledPropertyMap(task.destination, compiled);
			tasks.push({
				kind: "leave",
				input: task.input
			});
			tasks.push({
				kind: "property-map-tail",
				compiled,
				required,
				destination: task.destination
			});
			const entries = Object.entries(task.input);
			for (let index = entries.length - 1; index >= 0; index--) {
				const entry = entries[index];
				/* v8 ignore next -- the loop is bounded by the captured entry count. */
				if (entry === void 0) continue;
				tasks.push({
					kind: "property",
					property: entry[1],
					path: `${task.path}.${entry[0]}`,
					key: entry[0],
					properties: compiled.properties,
					required
				});
			}
			continue;
		}
		const { input, path } = task;
		if (!isJsonSchemaRecord(input)) authorError(`${path} must be a value schema object`);
		if (seen.has(input)) authorError(`${path} is circular`);
		seen.add(input);
		const authorKeys = [...ANNOTATION_KEYS, ...task.allowRequired ? ["required"] : []];
		const node = {};
		assignCompiledNode(task.destination, node);
		tasks.push({
			kind: "leave",
			input
		});
		if (Object.hasOwn(input, "oneOf")) {
			assertAuthorKeys(input, path, [
				...authorKeys,
				"oneOf",
				"type"
			]);
			if (Object.hasOwn(input, "type")) authorError(`${path} cannot declare both type and oneOf`);
			if (!isPlainJsonArray(input.oneOf)) authorError(`${path}.oneOf must be an array of at least two value schemas`);
			const branches = [];
			node.oneOf = branches;
			copyAnnotations(input, node);
			for (let index = input.oneOf.length - 1; index >= 0; index--) tasks.push({
				kind: "value",
				input: input.oneOf[index],
				path: `${path}.oneOf[${index}]`,
				allowRequired: false,
				destination: {
					kind: "one-of",
					target: branches,
					index
				}
			});
			continue;
		}
		const inputType = Object.hasOwn(input, "type") ? input.type : void 0;
		switch (inputType) {
			case "json":
				assertAuthorKeys(input, path, [...authorKeys, "type"]);
				copyAnnotations(input, node);
				break;
			case "object":
				assertAuthorKeys(input, path, [
					...authorKeys,
					"type",
					"properties",
					"additionalProperties"
				]);
				if (!Object.hasOwn(input, "additionalProperties") || typeof input.additionalProperties !== "boolean") authorError(`${path}.additionalProperties must be explicitly true or false`);
				node.type = "object";
				copyAnnotations(input, node);
				node.additionalProperties = input.additionalProperties;
				if (Object.hasOwn(input, "properties")) tasks.push({
					kind: "property-map",
					input: input.properties,
					path: `${path}.properties`,
					destination: {
						kind: "object",
						target: node
					}
				});
				break;
			case "array":
				assertAuthorKeys(input, path, [
					...authorKeys,
					"type",
					"items"
				]);
				node.type = "array";
				copyAnnotations(input, node);
				if (Object.hasOwn(input, "items")) tasks.push({
					kind: "value",
					input: input.items,
					path: `${path}.items`,
					allowRequired: false,
					destination: {
						kind: "item",
						target: node
					}
				});
				break;
			case "string":
			case "number":
			case "integer":
			case "boolean":
			case "null":
				assertAuthorKeys(input, path, [
					...authorKeys,
					"type",
					"enum",
					"const"
				]);
				node.type = inputType;
				copyAnnotations(input, node);
				if (Object.hasOwn(input, "enum")) {
					if (!isPlainJsonArray(input.enum)) authorError(`${path}.enum must be a non-empty array of scalar values`);
					node.enum = Array.from(input.enum, (entry) => entry);
				}
				if (Object.hasOwn(input, "const")) node.const = input.const;
				break;
			default: authorError(`${path}.type must be string/number/integer/boolean/null/array/object/json, or use oneOf`);
		}
	}
}
/** Compile one implicit property map, collecting per-property requiredness. */
function compilePropertyMap(input, path) {
	const holder = {};
	runSchemaCompiler({
		kind: "property-map",
		input,
		path,
		destination: {
			kind: "root",
			holder
		}
	});
	/* v8 ignore next -- the root task assigns before scheduling any descendants. */
	return holder.value ?? authorError(`${path} did not compile`);
}
/** Compile one author node without applying any consumer root restriction. */
function compileValueSchema(input, path) {
	const holder = {};
	runSchemaCompiler({
		kind: "value",
		input,
		path,
		allowRequired: false,
		destination: {
			kind: "root",
			holder
		}
	});
	/* v8 ignore next -- the root task assigns before scheduling any descendants. */
	return holder.value ?? authorError(`${path} did not compile`);
}
/**
* Compile one author-facing value schema to the enforced raw JSON Schema
* subset. The author-only `json` node becomes an annotation-only schema.
* @param spec - schema for any JSON-value root.
* @returns The asserted raw schema projection.
*/
function valueSchemaSpecToJsonSchema(spec) {
	const schema = compileValueSchema(spec, "schema");
	assertSupportedJsonSchema(schema);
	return schema;
}
/**
* Compile the implicit open parameter object into raw JSON Schema.
* @param spec - per-property parameter definitions.
* @returns An object-rooted raw schema with no implicit-root openness override.
*/
function parameterSchemaSpecToJsonSchema(spec) {
	const compiled = compilePropertyMap(spec, "parameters");
	const schema = {
		type: "object",
		properties: compiled.properties,
		...compiled.required === void 0 ? {} : { required: compiled.required }
	};
	assertSupportedJsonSchema(schema);
	return schema;
}
/** Invalid model-generated arguments for a typed tool. */
var ToolArgsError = class extends HarnessError {
	/** Individual violations in schema-walk order. */
	violations;
	constructor(violations) {
		super(`invalid arguments: ${violations.join("; ")}`, "INVALID_ARGS");
		this.name = "ToolArgsError";
		this.violations = violations;
	}
};
/**
* Validate model-generated arguments against an implicit parameter schema.
* @param spec - declared parameter schema.
* @param args - candidate arguments, however malformed.
* @returns Path-qualified violations; empty means valid.
*/
function validateArgs(spec, args) {
	return validateJsonSchemaValue(parameterSchemaSpecToJsonSchema(spec), args, "");
}
/**
* Define a first-party tool with inferred arguments and strict execution
* validation. Replay-only presenters validate softly and fall back to generic
* rendering for obsolete logged arguments.
* @param options - typed definition and optional finalizer and presenters.
* @returns A registry-ready definition.
*/
function defineTool(options) {
	const userExecute = options.execute;
	const userFinalizeContent = options.finalizeContent;
	const userProjectContent = options.projectContent;
	const userRender = options.output.render;
	const userPresentationMeta = options.output.presentationMeta;
	const userPresentCall = options.presentCall;
	const userPresentResult = options.presentResult;
	const userIsConcurrencySafe = options.isConcurrencySafe;
	if (options.timeoutMs !== void 0 && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) throw new Error(`defineTool(${options.name}): timeoutMs must be a positive finite number`);
	const parameters = parameterSchemaSpecToJsonSchema(options.parameters);
	const outputSchema = valueSchemaSpecToJsonSchema(options.output.schema);
	const validate = (args) => validateJsonSchemaValue(parameters, args, "");
	const tool = {
		name: options.name,
		description: options.description,
		parameters,
		output: {
			schema: outputSchema,
			render(args, value) {
				return userRender(args, value);
			},
			...userPresentationMeta !== void 0 ? { presentationMeta(args, value) {
				return userPresentationMeta(args, value);
			} } : {}
		},
		...options.deferLoading === true ? { deferLoading: options.deferLoading } : {},
		...options.timeoutMs !== void 0 ? { timeoutMs: options.timeoutMs } : {},
		...options.guidance !== void 0 ? { guidance: options.guidance } : {},
		...options.host !== void 0 ? { host: options.host } : {},
		async execute(args, exec) {
			const violations = validate(args);
			if (violations.length > 0) throw new ToolArgsError(violations);
			return userExecute(args, exec);
		}
	};
	if (userProjectContent) tool.projectContent = (exec, result) => userProjectContent(exec, result);
	if (userFinalizeContent) tool.finalizeContent = (exec, result) => userFinalizeContent(exec, result);
	if (userPresentCall) tool.presentCall = (args) => {
		if (validate(args).length > 0) return void 0;
		return userPresentCall(args);
	};
	if (userPresentResult) tool.presentResult = (args, result) => {
		if (validate(args).length > 0) return void 0;
		return userPresentResult(args, result);
	};
	if (userIsConcurrencySafe) tool.isConcurrencySafe = (args) => {
		if (validate(args).length > 0) return false;
		return userIsConcurrencySafe(args);
	};
	return tool;
}
/**
* Omit execution and presentation callbacks from a tool definition.
* @param definition - visible capability or executor-owned transport.
* @param detachParameters - copy parameters for a caller-owned inspection result.
* @returns the model-facing schema fields.
*/
function projectToolSchema(definition, detachParameters) {
	const { name, description, parameters, deferLoading } = definition;
	const detached = detachParameters ? snapshotJsonValue(parameters) : parameters;
	if (detached === void 0) throw new Error(`tool "${name}" parameters must be lossless JSON before schema projection`);
	return {
		name,
		description,
		parameters: detached,
		...deferLoading === true ? { deferLoading } : {}
	};
}
//#endregion
//#region lib/types/index.js
/** Scoped tool contributions routed to the selected root registry, which answers lookups and dispatch. @module */
/** One scope's complete tool contribution. */
var ToolLayer = class {
	tools;
	includes = new AnonymousEntries();
	restrictions = new AnonymousEntries();
	constructor(scope) {
		this.tools = new NamedEntries((name) => /* @__PURE__ */ new Error(scope === void 0 ? `tool "${name}" is already registered (for a per-agent variant, register through that agent's \`agent.ctx\` instead)` : `tool "${name}" is already registered in this scope`));
	}
	/** Whether every contribution table in this layer is empty. */
	isEmpty() {
		return this.tools.isEmpty() && this.includes.isEmpty() && this.restrictions.isEmpty();
	}
	/** Whether every compiled restriction in this layer admits an inherited tool name. */
	admits(name) {
		for (const filter of this.restrictions.values()) if (filter.allow !== void 0 && !filter.allow.has(name) || filter.deny !== void 0 && filter.deny.has(name)) return false;
		return true;
	}
	/** Registrations, then included entries, as the viewing scope resolves them. */
	candidates(scope) {
		return collectToolCandidates(this.tools.values(), this.includes.values(), scope);
	}
	/** The registration or included entry with one name, as the viewing scope resolves it. */
	candidate(name, scope) {
		return findToolCandidate(this.tools.get(name), this.includes.values(), name, scope);
	}
	/** Every name this layer can offer: registrations plus each inclusion's unscoped entries. */
	names() {
		return [...this.tools.keys(), ...[...this.includes.values()].flatMap((source) => source.getAll().map((tool) => tool.name))];
	}
};
var GuardLayer = class {
	guards = new AnonymousEntries();
	isEmpty() {
		return this.guards.isEmpty();
	}
};
/**
* `ctx.tools`: routes scoped tool contributions to the root registry each
* scope selects, answers lookups and dispatch from that root, and applies
* scoped restrictions and guards. A root receives the registrations its
* scope sees when it is selected; a native root offers them as model
* entries, and a PTC root binds them in programs.
*/
var ToolsService = class extends Service {
	static inject = ["systemPrompt"];
	static Config = z.object({
		mode: z.never().description("Removed. Mount a native or PTC root tool registry instead."),
		maxParallelSubCalls: z.never().description("Moved to the PTC tool registry configuration.")
	});
	/** Emit `tools/change` from this service's own context, which outlives a caller that unloads. */
	notifyChange = () => {
		this.ctx.emit("tools/change");
	};
	layers = new ScopedLayers((scope) => new ToolLayer(scope), this.notifyChange);
	/** Root selections by scope key; ended scopes release theirs, while an unloaded selection stays recorded. */
	roots = /* @__PURE__ */ new WeakMap();
	/** The `roots` key of the unscoped selection, which serves every scope without its own. */
	unscoped = {};
	/** Host registries by scope key, keyed like `roots`. */
	hosts = /* @__PURE__ */ new WeakMap();
	guards = new ScopedLayers(() => new GuardLayer(), () => {});
	viewing = false;
	/** Whether `ctx.tools` is calling into a root, which must not read `ctx.tools`. */
	callingRoot = false;
	/** Roots that already include the registrations, which serve every scope that selects them. */
	includedRoots = /* @__PURE__ */ new WeakSet();
	/** Registered tools with guidance by section name; their registrations render the shared section. */
	guidanceTools = /* @__PURE__ */ new Map();
	/** The registrations each scope sees, which every selected root includes. */
	registrations = {
		get: (name, scope) => this.registered(name, scope),
		getAll: (scope) => listToolCandidates(this.visible(scope))
	};
	constructor(ctx) {
		super(ctx, "tools");
		ctx.systemPrompt.tools(({ scope, toolStep }) => {
			const declared = toolStep !== void 0 && toolStep.agent === scope ? toolStep.declarations : this.getAll(scope);
			return {
				schemas: declared.map((definition) => projectToolSchema(definition, false)),
				knownNames: [...new Set([...declared.map((definition) => definition.name), ...this.names(scope).known])]
			};
		});
	}
	/**
	* Register in the calling scope. The tool reaches the root the scope
	* selects and the roots its descendant scopes select: a native root offers
	* it as an entry, a PTC root binds it in programs. Nearer scopes shadow
	* farther ones; duplicates within one scope, a name an inclusion in the
	* scope already offers, and the reserved `run_code` name fail. A tool's
	* `guidance` registers its system prompt section in the same effect; the
	* section renders while the viewing scope's registrations resolve the tool.
	* @param tool - tool schema, execution, and optional finalization, presentation, or guidance.
	* @returns the exact disposer that unregisters the tool and its guidance.
	* @throws ToolCompositionError when the scope's inclusions already offer another definition with the name.
	*/
	register(tool) {
		assertToolDefinition(tool);
		this.read(() => {
			const offered = findToolCandidate(void 0, this.ownLayer()?.includes.values() ?? [], tool.name, void 0);
			if (offered !== void 0) resolveToolCandidate(tool.name, mergeToolCandidate(offered, tool));
		});
		const guidance = tool.guidance;
		if (guidance === void 0) return this.layers.effect(this.ctx, (layer) => layer.tools.insert(tool.name, tool), { label: "tools.register()" });
		const section = guidance.section ?? `tool:${tool.name}`;
		return this.ctx.effect(function* () {
			yield this.layers.effect(this.ctx, (layer) => layer.tools.insert(tool.name, tool), { label: "tools.register()" });
			const tools = this.guidanceTools.get(section) ?? [];
			this.guidanceTools.set(section, tools);
			tools.push(tool);
			yield () => {
				tools.splice(tools.indexOf(tool), 1);
				if (tools.length === 0) this.guidanceTools.delete(section);
			};
			yield this.ctx.systemPrompt.section({
				name: section,
				order: this.ctx.systemPrompt.getSectionOrder(guidance.order),
				interpolate: false,
				...guidance.retirement === void 0 ? {} : { retirement: guidance.retirement },
				text: (context) => this.guidanceText(tools, guidance, context)
			});
		}.bind(this), "tools.register()");
	}
	/**
	* Render a guidance section for the viewing scope.
	* @param tools - the tools that share the section.
	* @param guidance - guidance of the registration the system prompt renders.
	* @param context - the assembly context, whose scope views the tools.
	* @returns the section text, or empty text when the scope's registrations resolve none of the tools.
	* @throws ToolCompositionError when the deciding scope offers several definitions under one of the names.
	*/
	guidanceText(tools, guidance, context) {
		const available = new Set(tools.filter((tool) => this.registered(tool.name, context.scope) === tool).map((tool) => tool.name));
		if (available.size === 0) return "";
		return typeof guidance.text === "string" ? guidance.text : guidance.text([...available].sort());
	}
	/**
	* Include another registry's entries in the calling scope; they reach roots
	* as registrations do. Each query reads the source for the viewing scope.
	* Descendant scopes inherit the entries, so their restrictions apply; the
	* including scope's own restrictions do not.
	* @param registry - source that keeps ownership of its definitions.
	* @returns the exact disposer that removes this inclusion.
	* @throws ToolCompositionError when the scope already offers another definition under one of the source's names,
	* when the source itself offers several definitions under one of them, or when the source includes this service.
	*/
	include(registry) {
		this.read(() => {
			const layer = this.ownLayer();
			const sources = [...layer?.includes.values() ?? [], registry];
			for (const name of new Set(registry.getAll().map((definition) => definition.name))) resolveToolCandidate(name, findToolCandidate(layer?.tools.get(name), sources, name, void 0));
		});
		return this.layers.effect(this.ctx, (layer) => layer.includes.append(registry), { label: "tools.include()" });
	}
	/**
	* The calling scope's existing layer; the global layer for an unscoped context.
	* Conflicts are checked against every name a contribution can offer, before it
	* publishes, so a conflicting plugin fails at load. Later changes inside an
	* included registry fail the queries that reach them.
	*/
	ownLayer() {
		const scope = scopeOf(this.ctx);
		return scope === void 0 ? this.layers.global : this.layers.peek(scope);
	}
	/**
	* Run one read of contributions, rejecting a read that re-enters through an inclusion.
	* @param read - lookup over this service's layers and their inclusions.
	* @returns the lookup result.
	* @throws ToolCompositionError when an included registry reads this service again.
	*/
	read(read) {
		if (this.viewing) throw inclusionCycle();
		this.viewing = true;
		try {
			return read();
		} finally {
			this.viewing = false;
		}
	}
	/**
	* Restrict inherited tools for the calling scope. Restrictions intersect;
	* the scope's own registrations and inclusions stay visible. `allow` names
	* must be ones an inherited registration or inclusion can offer; an
	* inclusion contributes its unscoped entries, so a tool a provider adds to
	* Agents later can be allowed in advance. `deny` accepts any name, so a
	* scope can deny a tool before anything offers it.
	* @param filter - inherited-tool mask: `allow` (keep only) and/or `deny` (remove).
	* @returns the exact disposer that lifts this restriction.
	* @throws Error when the context is unscoped, the filter is empty, a name is `run_code`, or an `allow` name is not inherited.
	*/
	restrict(filter) {
		const scope = scopeOf(this.ctx);
		if (scope === void 0) throw new Error("tools.restrict() requires a scoped context (agent.ctx): a context-global restriction would mask every agent — deny the tool for the intended agent instead");
		const allow = filter.allow;
		const deny = filter.deny;
		if (allow === void 0 && deny === void 0) throw new Error("tools.restrict({}) is a no-op: pass `allow` and/or `deny` (an empty filter is almost always a materialized-empty-config bug)");
		const compiled = {
			...allow !== void 0 ? { allow: new Set(allow) } : {},
			...deny !== void 0 ? { deny: new Set(deny) } : {}
		};
		if ([...allow ?? [], ...deny ?? []].includes("run_code")) throw new Error(`tools.restrict() cannot name reserved PTC program entry "${RUN_CODE_NAME}"; restrict the tools programs call instead`);
		const known = this.names(scope).restrictable;
		const unknown = (allow ?? []).filter((name) => !known.has(name));
		if (unknown.length > 0) throw new Error(`tools.restrict() names unknown inherited tool${unknown.length > 1 ? "s" : ""} ${unknown.map((n) => `"${n}"`).join(", ")}; known inherited tools: ${[...known].sort().join(", ") || "(none)"}`);
		return this.layers.effect(this.ctx, (layer) => layer.restrictions.append(compiled), { label: "tools.restrict()" });
	}
	/**
	* Resolve the deciding candidates a scope sees. Restrictions across the scope
	* chain intersect over inherited tools; the viewing scope's own contributions
	* remain exempt. The nearest place offering a name decides it.
	* @param scope - the viewing scope, or undefined for the unscoped view.
	* @returns visible candidates by name.
	*/
	visible(scope) {
		return this.read(() => {
			const layers = this.layers.chainLayers(scope);
			const own = this.layers.peek(scope);
			const inherited = this.layers.global.candidates(scope);
			for (const layer of layers) {
				if (layer === own) continue;
				for (const [name, candidate] of layer.candidates(scope)) inherited.set(name, candidate);
			}
			const visible = /* @__PURE__ */ new Map();
			for (const [name, candidate] of inherited) if (layers.every((layer) => layer.admits(name))) visible.set(name, candidate);
			for (const [name, candidate] of own?.candidates(scope) ?? []) visible.set(name, candidate);
			return visible;
		});
	}
	/**
	* Collect the names a scope's contributions can offer before restrictions,
	* including every entry its inclusions offer to any Agent.
	* @param scope - the viewing scope, or undefined for the unscoped view.
	* @returns known and restrictable names.
	*/
	names(scope) {
		return this.read(() => {
			const layers = this.layers.chainLayers(scope);
			const own = this.layers.peek(scope);
			const inheritedLayers = [this.layers.global, ...layers.filter((layer) => layer !== own)];
			const restrictable = new Set(inheritedLayers.flatMap((layer) => layer.names()));
			return {
				restrictable,
				known: new Set([...restrictable, ...own?.names() ?? []])
			};
		});
	}
	/**
	* Resolve one registration as a scope sees it: nearer contributions shadow
	* farther ones, and a restricted inherited tool reads as absent.
	* @param name - the tool name as registered or included.
	* @param scope - the viewing scope (the agent); omitted selects the unscoped view.
	* @returns the registration the scope resolves, or undefined when none is visible.
	* @throws ToolCompositionError when the deciding scope offers several definitions.
	*/
	registered(name, scope) {
		return resolveToolCandidate(name, this.read(() => {
			const layers = this.layers.chainLayers(scope);
			const own = this.layers.peek(scope);
			const owned = own?.candidate(name, scope);
			if (owned !== void 0) return owned;
			if (!layers.every((layer) => layer.admits(name))) return void 0;
			for (const layer of layers.toReversed()) {
				if (layer === own) continue;
				const inherited = layer.candidate(name, scope);
				if (inherited !== void 0) return inherited;
			}
			return this.layers.global.candidate(name, scope);
		}));
	}
	/**
	* Resolve one entry of the root a scope selects: a native root resolves the
	* scope's registrations, a PTC root only its program entry.
	* @param name - entry name.
	* @param scope - the viewing scope (the agent); omitted reads the root the unscoped context selects.
	* @returns the root's entry, or undefined when the root has none with that name.
	* @throws ToolRegistryUnavailableError when the scope's selected root is missing or unloaded.
	* @throws ToolCompositionError when the deciding scope offers several definitions, or when the root
	* or an included registry reads `ctx.tools`.
	*/
	get(name, scope) {
		return this.callRoot(() => this.selectRoot(scope).get(name, scope));
	}
	/**
	* List the entries of the root a scope selects, which its model steps
	* declare: a native root lists the scope's registrations after shadowing and
	* restrictions, a PTC root only its program entry.
	* @param scope - the viewing scope (the agent); omitted reads the root the unscoped context selects.
	* @returns the root's entries.
	* @throws ToolRegistryUnavailableError when the scope's selected root is missing or unloaded.
	* @throws ToolCompositionError when a visible name has several definitions in its deciding scope, or
	* when the root or an included registry reads `ctx.tools`.
	*/
	getAll(scope) {
		return this.callRoot(() => resolveToolList(this.selectRoot(scope).getAll(scope)));
	}
	/**
	* Run one call into a root registry. A root receives the registrations from
	* `setRoot()`, so a root that reads `ctx.tools` during the call would read
	* itself; that read fails instead of recursing. A read that arrives while the
	* registrations are being read comes from an included registry and fails as
	* an inclusion cycle.
	* @param call - lookup or inclusion on a root registry.
	* @returns the call's result.
	* @throws ToolCompositionError when the root or an included registry reads `ctx.tools` during the call.
	*/
	callRoot(call) {
		if (this.viewing) throw inclusionCycle();
		if (this.callingRoot) throw new ToolCompositionError("a root tool registry must not include or read ctx.tools; ctx.tools.setRoot() gives the root the registrations each scope sees");
		this.callingRoot = true;
		try {
			return call();
		} finally {
			this.callingRoot = false;
		}
	}
	/**
	* Select the root registry for the calling scope; an unscoped call selects
	* the root for every scope without its own. Agents use the nearest selected root. The
	* root includes the registrations each viewing scope sees, and keeps them
	* after unloading so accepted batches settle their calls; selecting the
	* same registry again does not include them twice. A root must not include
	* or read `ctx.tools`: such a read fails with `ToolCompositionError` when
	* the root is selected or, for a root that reads it later, in the lookup or
	* batch that reaches it. Register tools through `ctx.tools`: a tool
	* registered directly in a root skips the scope's conflict check, so another
	* definition registered under its name through `ctx.tools` is accepted and
	* the next `ctx.tools.getAll()` throws. Selecting or unloading a root emits
	* `tools/change`; every observer runs, and an observer that throws fails the
	* selection, which restores the scope's earlier selection, or none, and
	* emits `tools/change` again.
	* @param registry - initialized root owned by the contributing plugin.
	* @returns the effect disposer. Unloading leaves the selection unavailable until it is replaced.
	* @throws Error when the calling scope already has a live root.
	* @throws ToolCompositionError when the root's own entries conflict with the registrations, or when the root reads `ctx.tools`.
	* @throws an `AggregateError` whose `errors` holds the observer failures when a `tools/change` observer fails the selection.
	*/
	setRoot(registry) {
		const scope = scopeOf(this.ctx);
		const key = scope ?? this.unscoped;
		const existing = this.roots.get(key);
		if (existing?.registry !== void 0) throw new Error("Only one root tool registry may be installed in each scope");
		const record = { registry };
		const select = (selection) => {
			if (selection === void 0) this.roots.delete(key);
			else this.roots.set(key, selection);
		};
		return this.ctx.effect(function* () {
			const undo = this.callRoot(() => {
				const removeInclusion = this.includedRoots.has(registry) ? void 0 : registry.include(this.registrations);
				try {
					resolveToolList(registry.getAll(scope));
				} catch (error) {
					removeInclusion?.();
					throw error;
				}
				return removeInclusion;
			});
			select(record);
			let committed = false;
			yield () => {
				if (committed) record.registry = void 0;
				else {
					select(existing);
					undo?.();
				}
				this.notifyChange();
			};
			this.notifyChange();
			committed = true;
			this.includedRoots.add(registry);
		}.bind(this), "tools.setRoot()");
	}
	/**
	* Resolve the nearest root selected along the scope chain, ending with the unscoped selection.
	* @param scope - Agent or preset scope; omitted reads only the unscoped selection.
	* @returns the selected root; throws when it is missing or unloaded.
	*/
	selectBaseRoot(scope) {
		const record = [...scopeChainOf(scope), this.unscoped].map((key) => this.roots.get(key)).find((found) => found !== void 0);
		if (record?.registry === void 0) throw new ToolRegistryUnavailableError();
		return record.registry;
	}
	/**
	* The registry that answers a scope's lookups: the nearest host
	* registry, which reads the scope's root, else the root itself.
	* @param scope - Agent or preset scope; omitted reads only the unscoped selections.
	* @throws ToolRegistryUnavailableError when the scope's root is missing or unloaded.
	*/
	selectRoot(scope) {
		const root = this.selectBaseRoot(scope);
		return [...scopeChainOf(scope), this.unscoped].map((key) => this.hosts.get(key)).find((found) => found !== void 0) ?? root;
	}
	/**
	* Select the execution host registry for the calling scope and the scopes
	* below it without their own. `ctx.tools` includes the root each viewing
	* scope selects in it, resolved at every query, so it stays above any root
	* the scope selects, including one that loads later or reloads; lookups,
	* declarations, and calls then go through it. It offers the root's entries
	* on execution hosts, such as copies with `resolveHost` whose
	* `origin` names the root's definition, and must not read `ctx.tools`.
	* Selecting or removing it emits `tools/change`.
	* @param registry - the execution host registry; its `include()` receives, once, a view of the root each scope selects.
	* @returns the effect disposer that removes the registry and its inclusion.
	* @throws Error when the calling scope already has a host registry.
	* @throws ToolCompositionError when the registry reads `ctx.tools` or offers conflicting entries for the calling scope's root.
	*/
	setHosts(registry) {
		const scope = scopeOf(this.ctx);
		const key = scope ?? this.unscoped;
		if (this.hosts.has(key)) throw new Error("Only one tool host registry may be set in each scope");
		return this.ctx.effect(function* () {
			const removeInclusion = this.callRoot(() => registry.include({
				get: (name, viewer) => this.selectBaseRoot(viewer).get(name, viewer),
				getAll: (viewer) => this.selectBaseRoot(viewer).getAll(viewer)
			}));
			this.hosts.set(key, registry);
			yield () => {
				this.hosts.delete(key);
				removeInclusion();
				this.notifyChange();
			};
			if ([...scopeChainOf(scope), this.unscoped].map((found) => this.roots.get(found)).find((found) => found !== void 0)?.registry !== void 0) this.callRoot(() => resolveToolList(registry.getAll(scope)));
			this.notifyChange();
		}.bind(this), "tools.setHosts()");
	}
	/**
	* Execute a complete batch of calls to the entries of the root the Agent
	* selects, or the unscoped context's root for a standalone call. Each call runs the entry the root
	* resolves for the Agent; with a model step, only the exact entry the step
	* declared, and any other call fails as `UNKNOWN_TOOL`. A call naming a
	* tool the Agent can reach only from the root's entries, such as a program
	* binding, fails as `UNKNOWN_TOOL` before `tools/pre-execute`, approval,
	* guards, and execution wrappers, and its message names the entries the
	* Agent can call directly. An accepted batch settles through the root it
	* started with even if that root unloads. With log, root call/result events are committed to
	* the Agent's Session; without log, they are omitted. One outcome is
	* returned per input call in input order, including skipped calls on abort,
	* and the batch never settles while started work is still running.
	* Internal failures reject with ToolBatchExecutionError after draining,
	* preserving committed outcomes and context; callers must stop dependent
	* work and repair missing log results.
	* @param input - original calls, cancellation, optional concurrency override, Agent, model step, and logging step.
	* @returns settled results, deferred context, and whether a success concludes the turn.
	* @throws ToolRegistryUnavailableError when the Agent's selected root is missing or unloaded.
	*/
	async execute(input) {
		const root = this.selectRoot(input.agent);
		return executeToolBatch(input, new ToolExecutionPipeline(this.ctx, {
			get: (name, scope, toolStep) => {
				const entry = this.callRoot(() => root.get(name, scope));
				return entry !== void 0 && (toolStep?.declares(entry) ?? true) ? entry : void 0;
			},
			reject: (exec) => {
				if (this.callRoot(() => root.get(exec.name, exec.agent)) !== void 0) return void 0;
				if (this.registered(exec.name, exec.agent) === void 0) return void 0;
				const callable = exec.toolStep === void 0 ? this.callRoot(() => root.getAll(exec.agent)) : exec.toolStep.declarations.filter((entry) => this.callRoot(() => root.get(entry.name, exec.agent)) === entry);
				return new ToolNotFoundError(exec.name, [...new Set(callable.map((entry) => entry.name))]);
			}
		}));
	}
	/**
	* Register a monotonic denial in the calling scope.
	* @param guard - evaluated after extensible pre-execute policy by the shared pipeline.
	* @returns the effect disposer that removes this guard.
	*/
	guard(guard) {
		return this.guards.effect(this.ctx, (layer) => layer.guards.append(guard), { label: "tools.guard()" });
	}
	/**
	* Check global and inherited guards after pre-execute policy and approval resolve.
	* @param exec - invocation whose guards are checked before dispatch.
	* @returns the first denial with its optional structured identity, or undefined when no guard denies.
	*/
	checkGuards(exec) {
		for (const layer of [this.guards.global, ...this.guards.chainLayers(exec.agent)]) for (const guard of layer.guards.values()) {
			const denial = guard(exec);
			if (denial !== void 0) return typeof denial === "string" ? { reason: denial } : denial;
		}
	}
};
/** The failure of a read that re-enters `ctx.tools` through an included registry. */
function inclusionCycle() {
	return new ToolCompositionError("tool registry inclusion cycle reaches ctx.tools");
}
//#endregion
export { HostUnavailableError, HostUnsupportedError, JsonSchemaError, RUN_CODE_NAME, TOOL_ABORTED, TOOL_ABORTED_BEFORE_DISPATCH, ToolArgsError, ToolBatchExecutionError, ToolCompositionError, ToolContextUnavailableError, ToolNotFoundError, ToolOutputError, ToolRegistryUnavailableError, ToolsService as ToolRuntime, ToolsService, ToolsService as default, assertObjectJsonSchema, assertSupportedJsonSchema, defineTool, isJsonSchemaRecord, isPlainJsonArray, isPlainJsonRecord, parameterSchemaSpecToJsonSchema, projectToolSchema, validateArgs, validateJsonSchemaValue, valueSchemaSpecToJsonSchema };
