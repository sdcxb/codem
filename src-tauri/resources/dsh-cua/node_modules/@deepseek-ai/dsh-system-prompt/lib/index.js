import { Service } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";
import { AnonymousEntries, NamedEntries, ScopedLayers, scopeTarget } from "@deepseek-ai/dsh-scope";
import { createMessage } from "@deepseek-ai/dsh-llm";
import { z as z$1 } from "zod";
//#region lib/types/admission.js
/** System admissions built from captured contributions and committed state. */
function parts() {
	return {
		content: [],
		sections: []
	};
}
/** Each contribution occupies one trimmed text block; adapters own separators. */
function appendText(target, text) {
	const index = target.content.length;
	target.content.push({
		type: "text",
		text: text.trim()
	});
	return index;
}
function appendSection(target, section, notice) {
	const noticeIndex = notice !== void 0 && notice.length > 0 ? [appendText(target, notice)] : void 0;
	target.sections.push({
		name: section.name,
		order: section.order,
		state: "active",
		contentIndex: appendText(target, section.text),
		...noticeIndex === void 0 ? {} : { noticeIndex }
	});
}
function appendRetirement(target, section) {
	target.sections.push({
		name: section.name,
		state: "retired",
		noticeIndex: [appendText(target, section.notice)]
	});
}
function supersession(complete, hasInstructions) {
	if (!hasInstructions) return "From this point onward, none of the earlier system-prompt sections apply.";
	if (complete) return "From this point onward, the following complete system prompt replaces all earlier system-prompt sections.";
	return "From this point onward, the following system-prompt sections replace all earlier system-prompt sections.";
}
/**
* Reject contributions that cannot be attributed to one named source.
* @param sections - normalized contributions from one assembly.
*/
function assertDistinctSections(sections) {
	const names = /* @__PURE__ */ new Set();
	for (const section of sections) {
		if (section.name.length === 0) throw new Error("assembled prompt section name must be nonempty");
		if (names.has(section.name)) throw new Error(`duplicate assembled prompt section "${section.name}"`);
		names.add(section.name);
	}
}
/**
* Compare captured source values with the committed state.
* @param state - committed sections at the time of comparison.
* @param sections - normalized, distinctly named contributions from one assembly.
* @returns append deltas or one rebuilt head; none once the same contributions are committed.
*/
function assembleSystemAdmission(state, sections) {
	const previous = new Map(state.sections.map((section) => [section.name, section]));
	const eligibleSections = sections.filter((section) => section.kind !== "retired" || previous.has(section.name));
	const complete = sections.some((section) => section.complete);
	if (state.needsRebuild) return {
		kind: "rebuild",
		message: rebuildSystemPrompt(previous, eligibleSections, complete)
	};
	if (complete !== state.complete) return {
		kind: "append",
		messages: [replaceSystemPrompt(state, sections, eligibleSections)]
	};
	const updates = [];
	for (const section of eligibleSections) {
		const committed = previous.get(section.name);
		if (section.kind === "retired") {
			updates.push(section);
			continue;
		}
		if (committed === void 0) {
			if (complete || section.text.length > 0) updates.push(section);
			continue;
		}
		if (committed.text !== section.text || committed.order !== section.order) updates.push(section);
	}
	if (updates.length === 0) return {
		kind: "append",
		messages: []
	};
	if (complete) return {
		kind: "append",
		messages: [replaceSystemPrompt(state, sections, updates)]
	};
	const result = parts();
	for (const section of updates) {
		if (section.kind === "retired") {
			appendRetirement(result, section);
			continue;
		}
		const committed = previous.get(section.name);
		if (committed === void 0 || committed.text === section.text) {
			appendSection(result, section);
			continue;
		}
		let notice = section.replacement;
		if (notice === void 0) notice = section.text.length === 0 ? `The earlier instructions from ${section.name} no longer apply.` : `The following replaces the earlier instructions from ${section.name}.`;
		appendSection(result, section, notice);
	}
	return {
		kind: "append",
		messages: [createMessage({
			role: "system",
			content: result.content,
			source: {
				kind: "system-prompt",
				sections: result.sections
			}
		})]
	};
}
/**
* A whole-prompt replacement uses the full presentation for its supersession notice.
* The selected contributions supply its attributed blocks; uncommitted retirements are already excluded.
*/
function replaceSystemPrompt(state, presentation, contributions) {
	const result = parts();
	const complete = presentation.some((section) => section.complete);
	if (state.sections.length > 0) appendText(result, supersession(complete, presentation.some((section) => section.kind === "active" && section.text.length > 0)));
	for (const section of contributions) {
		if (section.kind === "retired") {
			appendRetirement(result, section);
			continue;
		}
		if (complete || section.text.length > 0) appendSection(result, section);
	}
	return createMessage({
		role: "system",
		content: result.content,
		source: {
			kind: "system-prompt",
			sections: result.sections,
			reset: true,
			...complete ? { complete: true } : {}
		}
	});
}
/** Rebuild only effective instructions; prior notices disappear with the old system nodes. */
function rebuildSystemPrompt(previous, eligibleSections, complete) {
	const result = parts();
	for (const section of eligibleSections) {
		if (section.kind === "retired") continue;
		if (complete || section.text.length > 0 || previous.has(section.name)) appendSection(result, section);
	}
	return createMessage({
		role: "system",
		content: result.content,
		source: {
			kind: "system-prompt",
			sections: result.sections,
			reset: true,
			...complete ? { complete: true } : {}
		}
	});
}
//#endregion
//#region lib/types/projection.js
/** Committed system sections and pending compaction recovery folded from the Session log. */
const stateSchema = z$1.object({
	sections: z$1.array(z$1.object({
		name: z$1.string(),
		order: z$1.number(),
		text: z$1.string()
	})),
	complete: z$1.boolean(),
	needsRebuild: z$1.boolean()
});
function emptyState() {
	return {
		sections: [],
		complete: false,
		needsRebuild: false
	};
}
function textAt(message, index) {
	return message.content[index].text;
}
function apply(state, event) {
	if (event.type === "compaction/summary") return state.needsRebuild ? state : {
		...state,
		needsRebuild: true
	};
	if (event.type !== "system/message") return state;
	const message = event.data.message;
	const source = message.source;
	if (source.sections === void 0) return {
		sections: [],
		complete: false,
		needsRebuild: true
	};
	if (!source.reset && source.sections.length === 0) return state;
	const sections = new Map((source.reset ? [] : state.sections).map((section) => [section.name, section]));
	for (const section of source.sections) if (section.state === "retired") sections.delete(section.name);
	else sections.set(section.name, {
		name: section.name,
		order: section.order,
		text: textAt(message, section.contentIndex)
	});
	return {
		sections: [...sections.values()],
		complete: source.complete === true,
		needsRebuild: source.reset ? false : state.needsRebuild
	};
}
/** Host-only effective sections, owned by the system-prompt service. */
const sectionAdmissionsDefinition = {
	key: "systemSections",
	stateVersion: 4,
	stateSchema,
	init: emptyState,
	apply
};
//#endregion
//#region lib/types/index.js
/**
* Registry for ordered system sections, dynamic context, tool schemas, and prompt variables.
*
* @module @deepseek-ai/dsh-system-prompt
*/
const SECTION_ORDERS = {
	HARNESS_IDENTITY: -1e3,
	DEPLOYMENT_PERSONA_PREFIX: 0,
	PLAN_POLICY: 500,
	TEAM_POLICY: 600,
	PTC_ONLY: 800,
	FILE_REFERENCE: 900,
	TOOL_BASH: 1e3,
	TOOL_PWSH: 1010,
	TOOL_READ: 1100,
	TOOL_WRITE: 1200,
	TOOL_EDIT: 1300,
	TOOL_APPLY_PATCH: 1350,
	TOOL_GLOB: 1400,
	TOOL_GREP: 1500,
	TOOL_JOBS: 1600,
	TOOL_PTY: 1700,
	TOOL_PTY_PANEL: 1710,
	TOOL_WEB_SEARCH: 2e3,
	TOOL_WEB_FETCH: 2100,
	TOOL_LSP: 2200,
	TOOL_SESSION_QUERY: 2300,
	TOOL_GOAL: 2400,
	TOOL_SCHEDULE: 2500,
	TOOL_WORKFLOW: 2600,
	TOOL_RALPH: 2700,
	TOOL_SUBAGENT: 2800,
	TOOL_REPORT: 2900,
	TOOL_COMPUTER_USE: 3e3,
	MCP_SERVERS: 3100,
	TOOLS_SDK: 5e3,
	DELIVERABLE_FILE_REFERENCES: 9e3,
	STRUCTURED_OUTPUT: 9900,
	HARNESS_SOURCE: 1e4,
	WEB_SURFACE: 10100,
	DEPLOYMENT_PERSONA_SUFFIX: 10200
};
const CONTEXT_ORDERS = {
	WORKING_DIRECTORY: 100,
	SANDBOX_POLICY: 110,
	APPROVAL_POLICY: 115,
	SUBAGENT_DELEGATION: 120,
	HARNESS_SOURCE: 200,
	WEB_SURFACE: 210,
	PLUGIN_CLIS: 220
};
/** Persona prefix name for deployment defaults and ordinary scoped section overrides. */
const PERSONA_PREFIX_SECTION = "deployment:persona-prefix";
/** Persona suffix name for deployment defaults and independent scoped section overrides. */
const PERSONA_SUFFIX_SECTION = "deployment:persona-suffix";
/** Valid variable names: how they are written between the braces. */
const VARIABLE_NAME = /^[a-z][a-z0-9_]*$/;
/** A complete `{{...}}` reference group at the scan position (validated after). */
const GROUP_AT = /^\{\{([^{}]*)\}\}/;
/** Reserved {@link Config.toolOrder} marker for unlisted tools. */
const TOOL_ORDER_REST = "<unlisted-tools>";
/**
* Validate duplicate names and the required {@link TOOL_ORDER_REST} marker.
* Registered names are checked later because plugins have not loaded yet.
*/
function validateToolOrder(toolOrder) {
	if (toolOrder === void 0) return void 0;
	const seen = /* @__PURE__ */ new Set();
	for (const name of toolOrder) {
		if (seen.has(name)) throw new Error(`toolOrder lists "${name}" more than once`);
		seen.add(name);
	}
	if (!seen.has("<unlisted-tools>")) throw new Error(`toolOrder must contain the "${TOOL_ORDER_REST}" rest entry (where unlisted tools are inserted)`);
	return toolOrder;
}
/**
* Apply configured tool order, inserting unlisted tools lexicographically at
* {@link TOOL_ORDER_REST}. Unknown configured names fail; known but restricted
* names may be absent.
*/
function orderTools(tools, toolOrder, knownNames) {
	if (tools.find((tool) => tool.name === "<unlisted-tools>") !== void 0) throw new Error(`tool provider returned reserved tool name "${TOOL_ORDER_REST}" (reserved for toolOrder's rest entry)`);
	if (toolOrder === void 0) return tools.sort(compareToolNames);
	const unknown = toolOrder.filter((name) => name !== "<unlisted-tools>" && !knownNames.has(name));
	if (unknown.length > 0) throw new Error(`toolOrder lists unregistered tool${unknown.length > 1 ? "s" : ""} ${unknown.map((name) => `"${name}"`).join(", ")}; known tools: ${[...knownNames].sort().join(", ") || "(none)"}`);
	const listed = new Set(toolOrder);
	const rest = tools.filter((tool) => !listed.has(tool.name)).sort(compareToolNames);
	return toolOrder.flatMap((name) => name === "<unlisted-tools>" ? rest : tools.filter((tool) => tool.name === name));
}
/** Code-unit name comparison — locale-independent, so the order is identical on every machine. */
function compareNames(a, b) {
	return a < b ? -1 : a > b ? 1 : 0;
}
/** Order prompt sections by their explicit placement, then deterministically by name. */
function comparePromptSections(a, b) {
	return a.order - b.order || compareNames(a.name, b.name);
}
/** Order tool schemas lexicographically by name. */
function compareToolNames(a, b) {
	return compareNames(a.name, b.name);
}
/**
* Interpolate strict `{{variable}}` references, trim each section, drop empty
* text, and join the rest with blank lines. Sections with `interpolate: false` retain literal
* text except for surrounding whitespace. Malformed, unknown, or undefined
* references in other sections throw; a lone `{{` without any later `}}` is
* literal prose, and substituted values are not scanned again.
* @param assembly - the assembly whose sections and variables to render.
* @returns the rendered prompt, or `''` when all sections are empty.
*/
function renderPrompt(assembly) {
	return assembly.sections.filter((section) => !section.retire).map((section) => section.interpolate === false ? section.text : interpolate(section, assembly.variables, "section")).map((text) => text.trim()).filter((text) => text.length > 0).join("\n\n");
}
/**
* Render the complete dynamic context snapshot, preserving literal contributions.
* @param assembly - the assembly whose contexts and variables to render.
* @returns the current full snapshot, or `''` when no context is active.
*/
function renderContextSnapshot(assembly) {
	return joinContextSections(renderContextSections(assembly));
}
/**
* The model-facing snapshot text for an already-rendered section list.
*
* A caller that also needs the sections renders them once and joins here, so a
* request does not interpolate every context twice.
* @param sections - sections from {@link renderContextSections}.
* @returns the current full snapshot, or `''` when no context is active.
*/
function joinContextSections(sections) {
	const body = sections.map((section) => section.text).join("\n\n");
	if (body.length === 0) return "";
	return `Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\n${body}`;
}
/**
* The same snapshot, kept as the named contributions it was assembled from.
*
* {@link renderContextSnapshot} joins these for the model; a consumer that
* presents the snapshot uses them to attribute each part to the subsystem that
* contributed it, without re-splitting the joined prose. Contributions with
* `interpolate: false` preserve literal text instead of resolving prompt variables.
* @param assembly - the assembly whose contexts and variables to render.
* @returns one entry per contributing context that rendered to non-empty text.
*/
function renderContextSections(assembly) {
	return assembly.contexts.map((context) => ({
		name: context.name,
		text: context.interpolate === false ? context.text : interpolate(context, assembly.variables, "context")
	})).filter((section) => section.text.length > 0);
}
/** Interpolate one section or context and attribute diagnostics to its owning input. */
function interpolate(input, variables, kind) {
	const text = input.text;
	let result = "";
	let last = 0;
	for (let open = text.indexOf("{{"); open >= 0; open = text.indexOf("{{", last)) {
		const group = GROUP_AT.exec(text.slice(open));
		if (group === null) {
			if (text.indexOf("}}", open + 2) >= 0) throw new Error(`malformed prompt variable reference at "${text.slice(open, open + 16)}…" in ${kind} "${input.name}" (references are complete simple {{name}} groups)`);
			result += text.slice(last, open + 2);
			last = open + 2;
			continue;
		}
		const name = group[0].slice(2, -2);
		if (!VARIABLE_NAME.test(name)) throw new Error(`malformed prompt variable reference "{{${name}}}" in ${kind} "${input.name}" (variable names match ${String(VARIABLE_NAME)})`);
		if (!Object.hasOwn(variables, name)) {
			const known = Object.keys(variables);
			throw new Error(`unknown prompt variable "{{${name}}}" in ${kind} "${input.name}"; registered variables: ${known.length > 0 ? known.join(", ") : "(none)"}`);
		}
		const value = variables[name];
		if (value === void 0) throw new Error(`prompt variable "{{${name}}}" has no value for this assembly (${kind} "${input.name}")`);
		result += text.slice(last, open) + value;
		last = open + group[0].length;
	}
	return result + text.slice(last);
}
/** Resolve one registered runtime fact without assembling sections or tools. */
function resolveContext(entry, context) {
	return {
		name: entry.name,
		text: typeof entry.text === "function" ? entry.text(context) : entry.text,
		...entry.interpolate !== void 0 ? { interpolate: entry.interpolate } : {}
	};
}
/** All prompt registrations owned by one global or scoped layer. */
var PromptLayer = class {
	/** Same-name registrations in insertion order; disposal removes the exact entry. */
	sections = /* @__PURE__ */ new Map();
	contexts;
	runtimeContextSuppressors = new AnonymousEntries();
	toolProviders = new AnonymousEntries();
	variables;
	/**
	* Create one prompt layer with diagnostics specific to its ownership scope.
	* @param scope - the scoped owner, or `undefined` for global registrations.
	*/
	constructor(scope) {
		this.contexts = new NamedEntries((name) => /* @__PURE__ */ new Error(scope === void 0 ? `prompt context "${name}" is already registered (for a per-agent override, register through that agent's \`agent.ctx\` instead)` : `prompt context "${name}" is already registered in this scope`));
		this.variables = new NamedEntries((name) => /* @__PURE__ */ new Error(scope === void 0 ? `prompt variable "${name}" is already registered (for a per-agent value, register through that agent's \`agent.ctx\` instead)` : `prompt variable "${name}" is already registered in this scope`));
	}
	/** @returns whether this layer owns no prompt registrations. */
	isEmpty() {
		return this.sections.size === 0 && this.contexts.isEmpty() && this.runtimeContextSuppressors.isEmpty() && this.toolProviders.isEmpty() && this.variables.isEmpty();
	}
};
/** Registry service for the prompt inputs assembled before each model step. */
var SystemPrompt = class extends Service {
	static inject = ["sessionProjections"];
	static Config = z.object({
		includeHarnessIdentity: z.boolean().default(true),
		includeRuntimeContext: z.boolean().default(true),
		personaPrefix: z.string().default("").volatile(),
		personaSuffix: z.string().default("").volatile(),
		toolOrder: z.array(z.string()).default(void 0)
	});
	layers = new ScopedLayers((scope) => new PromptLayer(scope), () => {
		this.ctx.emit("system-prompt/change");
	});
	toolOrder;
	/** Orders disposals without retaining dead registrations in the shared registry. */
	retirementOrder = { next: 0 };
	/** Visible owners captured per Session, including disposed definitions awaiting admission. */
	sessionSources = /* @__PURE__ */ new WeakMap();
	/** Initialized before dependent plugins activate. */
	admission;
	constructor(ctx, config) {
		super(ctx, "systemPrompt");
		this.toolOrder = validateToolOrder(config.toolOrder);
		if (config.includeHarnessIdentity ?? true) this.section({
			name: "harness:identity",
			order: this.getSectionOrder("HARNESS_IDENTITY"),
			text: "You are an AI agent powered by DeepSeek Harness."
		});
		this.section({
			name: PERSONA_PREFIX_SECTION,
			order: this.getSectionOrder("DEPLOYMENT_PERSONA_PREFIX"),
			text: () => config.personaPrefix.get()
		});
		this.section({
			name: PERSONA_SUFFIX_SECTION,
			order: this.getSectionOrder("DEPLOYMENT_PERSONA_SUFFIX"),
			text: () => config.personaSuffix.get()
		});
		if (!(config.includeRuntimeContext ?? true)) this.suppressRuntimeContext();
	}
	async [Service.init]() {
		this.admission = await this.ctx.sessionProjections.register(sectionAdmissionsDefinition);
	}
	/**
	* Register a section; the nearest scope wins, then the latest registration
	* within that scope. Disposal reveals the next live definition. Retirement
	* is admitted only after no registration remains in the visible scope chain.
	* @param section - definition, canonical order and optional transition notices.
	* @returns the exact Cordis disposer; retirement is observed at later assembly.
	*/
	section(section) {
		if (!Number.isFinite(section.order)) throw new TypeError(`prompt section "${section.name}" order must be a finite number`);
		if (section.retirement?.trim().length === 0) throw new TypeError(`retirement for prompt section "${section.name}" requires nonempty literal text`);
		const registration = { definition: section };
		const retirementOrder = this.retirementOrder;
		return this.layers.effect(this.ctx, (layer) => {
			const registrations = layer.sections.get(section.name) ?? [];
			layer.sections.set(section.name, registrations);
			registrations.push(registration);
			return () => {
				registration.disposedAt = retirementOrder.next++;
				registrations.splice(registrations.indexOf(registration), 1);
				if (registrations.length === 0) layer.sections.delete(section.name);
			};
		}, { label: "systemPrompt.section()" });
	}
	/**
	* Resolve the centrally owned placement of a repository prompt section.
	* @param name - stable section placement name.
	* @returns the section's numeric sort order.
	*/
	getSectionOrder(name) {
		return SECTION_ORDERS[name];
	}
	/**
	* Resolve the centrally owned placement of a repository runtime context.
	* @param name - stable context placement name.
	* @returns the context's numeric sort order.
	*/
	getContextOrder(name) {
		return CONTEXT_ORDERS[name];
	}
	/**
	* Register ordered dynamic context in the calling context's scope. Scoped
	* entries shadow global entries with the same name.
	* @param context - the context contribution to register.
	* @returns the exact Cordis effect disposer.
	*/
	context(context) {
		if (!Number.isFinite(context.order)) throw new TypeError(`prompt context "${context.name}" order must be a finite number`);
		return this.layers.effect(this.ctx, (layer) => layer.contexts.insert(context.name, context), { label: "systemPrompt.context()" });
	}
	/**
	* Suppress optional dynamic runtime-context contributions in the calling
	* context's scope without changing the services that own or enforce those
	* facts. Multiple suppressors remain independently disposable.
	* @returns the exact Cordis effect disposer.
	*/
	suppressRuntimeContext() {
		return this.layers.effect(this.ctx, (layer) => layer.runtimeContextSuppressors.append(true), { label: "systemPrompt.suppressRuntimeContext()" });
	}
	/**
	* Register a tool-schema provider in the calling context's scope. Global and
	* matching scoped providers both contribute; returning the reserved
	* {@link TOOL_ORDER_REST} name makes assembly fail.
	* @param provider - evaluated for each assembly with its context.
	* @returns the exact Cordis effect disposer.
	*/
	tools(provider) {
		return this.layers.effect(this.ctx, (layer) => layer.toolProviders.append(provider), { label: "systemPrompt.tools()" });
	}
	/**
	* Register a prompt variable in the calling context's scope. Scoped values
	* shadow globals; invalid or duplicate names throw. A provider may return
	* `undefined`, but rendering a section that references that value then fails.
	* @param name - the `[a-z][a-z0-9_]*` reference name.
	* @param provider - evaluated for each assembly.
	* @returns the exact Cordis effect disposer.
	*/
	variable(name, provider) {
		if (!VARIABLE_NAME.test(name)) throw new Error(`invalid prompt variable name "${name}" (must match ${String(VARIABLE_NAME)})`);
		return this.layers.effect(this.ctx, (layer) => layer.variables.insert(name, provider), { label: "systemPrompt.variable()" });
	}
	/**
	* Refresh accepted registered runtime facts for request admission. Contexts
	* added only by the assembly waterfall retain their accepted values. Current
	* suppression removes optional contexts, and missing required registrations
	* are restored in registry order. Sections, tools, and interpolation variables
	* retain the accepted assembly; their providers and waterfall do not rerun.
	* @param assembly - accepted assembly for this scope and step.
	* @param context - the same scope and current plugin-defined assembly fields.
	* @returns the accepted assembly with current runtime-context provider text.
	*/
	refreshContext(assembly, context = {}) {
		const providers = this.layers.merge(context.scope, (layer) => layer.contexts);
		const suppressed = !this.layers.global.runtimeContextSuppressors.isEmpty() || this.layers.chainLayers(context.scope).some((layer) => !layer.runtimeContextSuppressors.isEmpty());
		const required = new Map([...providers].filter(([, entry]) => entry.required === true));
		const contexts = [];
		for (const accepted of assembly.contexts) {
			const provider = providers.get(accepted.name);
			required.delete(accepted.name);
			if (suppressed && provider?.required !== true) continue;
			contexts.push(provider === void 0 ? accepted : resolveContext(provider, context));
		}
		for (const provider of required.values()) {
			const index = contexts.findIndex((entry) => {
				const next = providers.get(entry.name);
				return next !== void 0 && next.order > provider.order;
			});
			contexts.splice(index < 0 ? contexts.length : index, 0, resolveContext(provider, context));
		}
		return {
			...assembly,
			contexts
		};
	}
	/**
	* Assemble global and scoped providers, detach tool parameters, apply
	* canonical ordering, then run the presentation waterfall. Scoped variables
	* shadow globals; section IDs have one effective owner. The waterfall's text is authoritative except
	* that an effective complete section is restored afterwards as the sole
	* prompt section; tool declarations stay provider-owned. Section text and
	* lifecycle are fixed here; `systemUpdates()` compares them with committed state later.
	* @param context - the optional scope, model step, and plugin-defined assembly fields.
	* @returns the post-waterfall presentation and the system updates for the supplied Session.
	*/
	async assemble(context = {}) {
		const scope = context.scope;
		const session = context.session;
		const committed = session === void 0 ? void 0 : this.admission.stateOf(session);
		const retained = context.session === void 0 ? /* @__PURE__ */ new Map() : this.sessionSources.get(context.session) ?? /* @__PURE__ */ new Map();
		if (context.session !== void 0) this.sessionSources.set(context.session, retained);
		const scopeLayers = this.layers.chainLayers(scope);
		const visibleLayers = [this.layers.global, ...scopeLayers];
		const sectionByName = /* @__PURE__ */ new Map();
		const visibleRegistrations = /* @__PURE__ */ new Map();
		for (const layer of visibleLayers) for (const [name, registrations] of layer.sections) {
			const inherited = visibleRegistrations.get(name) ?? [];
			visibleRegistrations.set(name, inherited.concat(registrations));
			for (const registration of registrations) sectionByName.set(name, registration.definition);
		}
		for (const [name, registrations] of visibleRegistrations) retained.set(name, registrations);
		const admittedNames = new Set(committed?.sections.map((section) => section.name));
		for (const [name, registrations] of retained) {
			let retiredDefinition;
			let lastDisposal = -1;
			for (const registration of registrations) {
				const disposedAt = registration.disposedAt;
				if (disposedAt === void 0) {
					retiredDefinition = void 0;
					break;
				}
				if (disposedAt > lastDisposal) {
					retiredDefinition = registration.definition;
					lastDisposal = disposedAt;
				}
			}
			if (retiredDefinition === void 0) continue;
			if (!admittedNames.has(name)) {
				retained.delete(name);
				continue;
			}
			sectionByName.set(name, {
				name,
				order: retiredDefinition.order,
				text: retiredDefinition.retirement ?? `The earlier instructions from ${name} no longer apply.`,
				interpolate: false,
				retire: true
			});
		}
		const runtimeContextSuppressed = visibleLayers.some((layer) => !layer.runtimeContextSuppressors.isEmpty());
		const variables = {};
		for (const layer of visibleLayers) for (const [name, provider] of layer.variables.entries()) variables[name] = provider(context);
		const contextByName = this.layers.merge(scope, (layer) => layer.contexts);
		const providers = visibleLayers.flatMap((layer) => [...layer.toolProviders.values()]);
		const collected = [];
		const knownNames = /* @__PURE__ */ new Set();
		for (const provider of providers) {
			const result = provider(context);
			const schemas = result.schemas.map(({ name, description, parameters, deferLoading }) => ({
				name,
				description,
				parameters: structuredClone(parameters),
				...deferLoading === true ? { deferLoading } : {}
			}));
			collected.push(...schemas);
			const acceptedKnownNames = result.knownNames ?? schemas.map((tool) => tool.name);
			for (const name of acceptedKnownNames) knownNames.add(name);
		}
		const sectionDefinitions = [...sectionByName.values()].sort(comparePromptSections);
		const completeSections = sectionDefinitions.filter((section) => section.complete === true);
		if (completeSections.length > 1) throw new Error(`multiple complete prompt sections are active: ${completeSections.map((section) => JSON.stringify(section.name)).join(", ")}`);
		const sections = [];
		let completeSection;
		for (const section of sectionDefinitions) {
			const text = typeof section.text === "function" ? section.text(context) : section.text;
			const assembled = {
				name: section.name,
				order: section.order,
				text
			};
			if (section.interpolate !== void 0) assembled.interpolate = section.interpolate;
			if (section.replacement !== void 0) assembled.replacement = section.replacement;
			if (section.retire !== void 0) assembled.retire = section.retire;
			if (section.complete !== void 0) assembled.complete = section.complete;
			if (section.complete === true) completeSection = { ...assembled };
			sections.push(assembled);
		}
		const tools = orderTools(collected, this.toolOrder, knownNames);
		const assembly = {
			sections,
			contexts: [...contextByName.values()].filter((entry) => !runtimeContextSuppressed || entry.required === true).sort((a, b) => a.order - b.order).map((entry) => resolveContext(entry, context)),
			variables
		};
		const transformed = await this.ctx.waterfall(scopeTarget(this, scope), "system-prompt/assemble", assembly, context, () => Promise.resolve(assembly));
		const presentation = {
			...transformed,
			sections: [...transformed.sections].sort(comparePromptSections)
		};
		if (completeSection !== void 0) presentation.sections = [completeSection];
		if (runtimeContextSuppressed) {
			const requiredNames = new Set([...contextByName.values()].filter((entry) => entry.required === true).map((entry) => entry.name));
			presentation.contexts = transformed.contexts.filter((entry) => requiredNames.has(entry.name));
		}
		if (session === void 0) return {
			...presentation,
			tools,
			systemUpdates: () => []
		};
		const renderedSections = presentation.sections.map((section) => {
			const text = section.interpolate === false ? section.text : interpolate(section, presentation.variables, "section");
			if (section.retire) return {
				kind: "retired",
				name: section.name,
				order: section.order,
				notice: text.trim(),
				complete: section.complete === true
			};
			return {
				kind: "active",
				name: section.name,
				order: section.order,
				text: text.trim(),
				replacement: section.replacement?.trim(),
				complete: section.complete === true
			};
		});
		assertDistinctSections(renderedSections);
		return {
			...presentation,
			tools,
			systemUpdates: (retry) => this.systemUpdates(session, renderedSections, retry)
		};
	}
	/** Writes that bring a Session's committed sections to one assembly's captured sections. */
	systemUpdates(session, sections, retry) {
		const state = this.admission.stateOf(session);
		if (retry && !state.needsRebuild) return [];
		const admission = assembleSystemAdmission(state, sections);
		if (admission.kind === "append") return (admission.messages.length === 0 && session.surface.nodes.length === 0 ? [createMessage({
			role: "system",
			content: [],
			source: {
				kind: "system-prompt",
				sections: []
			}
		})] : admission.messages).map((message) => ({
			message,
			intent: { surfaceOp: "append" }
		}));
		const [head, ...additions] = session.surface.systemNodes;
		const updates = [];
		for (const { seq, isEmpty } of additions) {
			if (isEmpty) continue;
			const message = createMessage({
				role: "system",
				content: [],
				source: {
					kind: "system-prompt",
					sections: []
				}
			});
			updates.push({
				message,
				intent: {
					surfaceOp: {
						op: "replace",
						startSeq: seq,
						endSeq: seq
					},
					sourceEventSeqs: [seq]
				}
			});
		}
		updates.push({
			message: admission.message,
			intent: head === void 0 ? { surfaceOp: "append" } : {
				surfaceOp: {
					op: "replace",
					startSeq: head.seq,
					endSeq: head.seq
				},
				sourceEventSeqs: [head.seq]
			}
		});
		return updates;
	}
};
//#endregion
export { PERSONA_PREFIX_SECTION, PERSONA_SUFFIX_SECTION, SystemPrompt, SystemPrompt as default, TOOL_ORDER_REST, joinContextSections, renderContextSections, renderContextSnapshot, renderPrompt };
