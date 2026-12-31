import { AnonymousEntries, NamedEntries, scopeTarget } from "@deepseek-ai/dsh-scope";
import { HarnessError, createToolResultMessage } from "@deepseek-ai/dsh-llm";
import { assertNever, deepFreeze, isJsonValue, snapshotJsonValue } from "@deepseek-ai/dsh-util-values";
import { errorMessage } from "@deepseek-ai/dsh-error";
//#region lib/types/registry.js
/** Composable tool registries and the batches `ctx.tools.execute()` runs. @module */
/** A drained batch failed internally; only the included results are committed. */
var ToolBatchExecutionError = class extends Error {
	partial;
	constructor(cause, partial) {
		super("Tool batch execution failed", { cause });
		this.partial = partial;
		this.name = "ToolBatchExecutionError";
	}
};
/** The selected root registry is missing or unloaded; another registry must not take its calls. */
var ToolRegistryUnavailableError = class extends HarnessError {
	constructor() {
		super("The selected tool registry is unavailable. Load a native or PTC tool registry in this composition before running the agent.", "TOOL_REGISTRY_UNAVAILABLE");
		this.name = "ToolRegistryUnavailableError";
	}
};
//#endregion
//#region lib/types/json-schema.js
/**
* Enforced JSON Schema subset shared by tool outputs, generated PTC mode
* types, subagents, and workflows. The subset accepts any JSON root, an
* annotation-only schema for unconstrained JSON, one scalar `type`, object
* `properties`/`required`/boolean `additionalProperties`, array `items`,
* type-correct scalar `enum`/`const`, and exact-one `oneOf`.
*
* Unsupported or misplaced keywords reject rather than being accepted without
* enforcement. Consumers that require an object root apply
* {@link assertObjectJsonSchema} before accepting input.
* @module dsh-tools/json-schema
*/
/**
* Thrown when a raw schema falls outside the enforced subset. `violations`
* lists every offending path instead of stopping at the first author error.
*/
var JsonSchemaError = class extends HarnessError {
	/** Individual schema violations in walk order. */
	violations;
	constructor(violations) {
		super(`unsupported JSON schema: ${violations.join("; ")}`, "UNSUPPORTED_SCHEMA");
		this.name = "JsonSchemaError";
		this.violations = violations;
	}
};
const CONSTRAINT_KEYWORDS = new Set([
	"type",
	"oneOf",
	"properties",
	"required",
	"additionalProperties",
	"items",
	"enum",
	"const"
]);
const ANNOTATION_KEYWORDS = new Set([
	"description",
	"title",
	"default",
	"examples"
]);
const SCHEMA_TYPES = [
	"object",
	"array",
	"string",
	"number",
	"integer",
	"boolean",
	"null"
];
/** Whether a realm-owned intrinsic prototype is backed by its native constructor. */
function hasIntrinsicConstructor(prototype, name) {
	const constructor = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value;
	if (typeof constructor !== "function") return false;
	try {
		return constructor.name === name && constructor.prototype === prototype && Function.prototype.toString.call(constructor) === `function ${name}() { [native code] }`;
	} catch {
		return false;
	}
}
/** Whether a candidate is one realm's intrinsic `Object.prototype`. */
function isIntrinsicObjectPrototype(value) {
	return Object.getPrototypeOf(value) === null && hasIntrinsicConstructor(value, "Object");
}
/**
* Test for a realm-agnostic plain JSON record without accepting arrays or
* exotic objects.
* @param value - candidate record from any JavaScript realm.
* @returns Whether the value has a plain-object prototype chain.
*/
function isPlainJsonRecord(value) {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	try {
		const prototype = Object.getPrototypeOf(value);
		return prototype === null || typeof prototype === "object" && isIntrinsicObjectPrototype(prototype);
	} catch {
		return false;
	}
}
/** Whether an array uses one realm's intrinsic `Array.prototype`. */
function hasPlainArrayPrototype(value) {
	const prototype = Object.getPrototypeOf(value);
	if (!Array.isArray(prototype) || !hasIntrinsicConstructor(prototype, "Array")) return false;
	const objectPrototype = Object.getPrototypeOf(prototype);
	return typeof objectPrototype === "object" && objectPrototype !== null && isIntrinsicObjectPrototype(objectPrototype);
}
/** Return whether a record contains only own enumerable string keys. */
function hasOnlyEnumerableStringKeys(value) {
	try {
		return Reflect.ownKeys(value).every((key) => typeof key === "string" && Object.prototype.propertyIsEnumerable.call(value, key));
	} catch {
		return false;
	}
}
/**
* Test for an ordinary schema record whose keys survive JSON projection.
* @param value - candidate record from any JavaScript realm.
* @returns Whether the record has an intrinsic prototype and only own enumerable string keys.
*/
function isJsonSchemaRecord(value) {
	return isPlainJsonRecord(value) && hasOnlyEnumerableStringKeys(value);
}
/**
* Test for a dense ordinary array with no JSON-invisible decorations.
* @param value - candidate array from any JavaScript realm.
* @returns Whether the array is intrinsic, dense, and undecorated.
*/
function isPlainJsonArray(value) {
	if (!Array.isArray(value)) return false;
	try {
		if (!hasPlainArrayPrototype(value) || Reflect.ownKeys(value).length !== value.length + 1) return false;
		for (let index = 0; index < value.length; index++) if (!Object.hasOwn(value, index)) return false;
		return true;
	} catch {
		return false;
	}
}
/** Lossless finite JSON number, excluding negative zero. */
function isJsonNumber(value) {
	return typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0);
}
/** Whether a scalar is valid for one declared schema type. */
function scalarMatches(type, value) {
	switch (type) {
		case "string": return typeof value === "string";
		case "number": return isJsonNumber(value);
		case "integer": return isJsonNumber(value) && Number.isInteger(value);
		case "boolean": return typeof value === "boolean";
		case "null": return value === null;
		/* v8 ignore next -- JsonSchemaScalarType is closed; this retains compile-time exhaustiveness. */
		default: return assertNever(type, "JsonSchemaType");
	}
}
/** Keywords that are invalid beside `oneOf`. */
const ONE_OF_SIBLING_KEYWORDS = [
	"properties",
	"required",
	"additionalProperties",
	"items",
	"enum",
	"const"
];
/** Validate object-only fields after its property schemas have been visited. */
function checkObjectSchemaTail(node, path, properties, violations) {
	const hasRequired = Object.hasOwn(node, "required");
	const required = hasRequired ? node.required : void 0;
	if (hasRequired) if (!isPlainJsonArray(required) || required.some((entry) => typeof entry !== "string")) violations.push(`${path}.required must be an array of strings`);
	else {
		const declared = isJsonSchemaRecord(properties) ? properties : {};
		for (const key of required) if (!Object.hasOwn(declared, key)) violations.push(`${path}.required names "${key}" which is not in properties`);
	}
	if (Object.hasOwn(node, "additionalProperties") && typeof node.additionalProperties !== "boolean") violations.push(`${path}.additionalProperties must be a boolean`);
}
/** Collect every violation for one raw schema tree without using the JavaScript call stack. */
function checkSchemaNode(root, rootPath, violations, seen) {
	const tasks = [{
		kind: "enter",
		node: root,
		path: rootPath
	}];
	for (let task = tasks.pop(); task !== void 0; task = tasks.pop()) {
		if (task.kind === "leave") {
			seen.delete(task.node);
			continue;
		}
		if (task.kind === "one-of-tail") {
			for (const key of ONE_OF_SIBLING_KEYWORDS) if (Object.hasOwn(task.node, key)) violations.push(`${task.path}.${key} is not supported beside oneOf`);
			continue;
		}
		if (task.kind === "object-tail") {
			checkObjectSchemaTail(task.node, task.path, task.properties, violations);
			continue;
		}
		const { node, path } = task;
		if (!isJsonSchemaRecord(node)) {
			violations.push(`${path} must be a schema object`);
			continue;
		}
		if (seen.has(node)) {
			violations.push(`${path} is circular`);
			continue;
		}
		seen.add(node);
		tasks.push({
			kind: "leave",
			node
		});
		for (const key of Object.keys(node)) {
			if (CONSTRAINT_KEYWORDS.has(key)) continue;
			if (ANNOTATION_KEYWORDS.has(key)) {
				try {
					if (!isJsonValue(node[key])) violations.push(`${path}.${key} annotation must be lossless JSON data`);
				} catch {
					violations.push(`${path}.${key} annotation must be lossless JSON data`);
				}
				continue;
			}
			violations.push(`${path}.${key} is not a supported keyword (subset: type/oneOf/properties/required/additionalProperties/items/enum/const + annotations)`);
		}
		if (Object.hasOwn(node, "description") && typeof node.description !== "string") violations.push(`${path}.description must be a string`);
		if (Object.hasOwn(node, "title") && typeof node.title !== "string") violations.push(`${path}.title must be a string`);
		const hasType = Object.hasOwn(node, "type");
		const hasOneOf = Object.hasOwn(node, "oneOf");
		if (hasType && hasOneOf) {
			violations.push(`${path} cannot declare both type and oneOf`);
			continue;
		}
		if (!hasType && !hasOneOf) {
			for (const key of ONE_OF_SIBLING_KEYWORDS) if (Object.hasOwn(node, key)) violations.push(`${path}.${key} requires type or oneOf`);
			continue;
		}
		if (hasOneOf) {
			const oneOf = node.oneOf;
			tasks.push({
				kind: "one-of-tail",
				node,
				path
			});
			if (!isPlainJsonArray(oneOf) || oneOf.length < 2) violations.push(`${path}.oneOf must be an array of at least two schemas`);
			else for (let index = oneOf.length - 1; index >= 0; index--) tasks.push({
				kind: "enter",
				node: oneOf[index],
				path: `${path}.oneOf[${index}]`
			});
			continue;
		}
		const type = node.type;
		if (typeof type !== "string" || !SCHEMA_TYPES.includes(type)) {
			violations.push(Array.isArray(type) ? `${path}.type must be a single type string (type arrays are not supported)` : `${path}.type must be one of ${SCHEMA_TYPES.join("/")}`);
			continue;
		}
		const schemaType = type;
		for (const [key, types] of Object.entries({
			properties: ["object"],
			required: ["object"],
			additionalProperties: ["object"],
			items: ["array"],
			enum: [
				"string",
				"number",
				"integer",
				"boolean",
				"null"
			],
			const: [
				"string",
				"number",
				"integer",
				"boolean",
				"null"
			]
		})) if (Object.hasOwn(node, key) && !types.includes(schemaType)) violations.push(`${path}.${key} is not supported on type "${schemaType}"`);
		switch (schemaType) {
			case "object": {
				const properties = Object.hasOwn(node, "properties") ? node.properties : void 0;
				tasks.push({
					kind: "object-tail",
					node,
					path,
					properties
				});
				if (Object.hasOwn(node, "properties")) if (!isJsonSchemaRecord(properties)) violations.push(`${path}.properties must be an object of schemas`);
				else {
					const entries = Object.entries(properties);
					for (let index = entries.length - 1; index >= 0; index--) {
						const entry = entries[index];
						/* v8 ignore next -- the loop is bounded by the captured entry count. */
						if (entry === void 0) continue;
						tasks.push({
							kind: "enter",
							node: entry[1],
							path: `${path}.properties.${entry[0]}`
						});
					}
				}
				break;
			}
			case "array":
				if (Object.hasOwn(node, "items")) tasks.push({
					kind: "enter",
					node: node.items,
					path: `${path}.items`
				});
				break;
			case "string":
			case "number":
			case "integer":
			case "boolean":
			case "null": {
				const hasEnum = Object.hasOwn(node, "enum");
				const allowed = hasEnum ? node.enum : void 0;
				const enumValid = isPlainJsonArray(allowed) && allowed.length > 0 && allowed.every((entry) => scalarMatches(schemaType, entry));
				if (hasEnum && !enumValid) violations.push(`${path}.enum must be a non-empty array of ${schemaType} values`);
				const hasConst = Object.hasOwn(node, "const");
				const declaredConst = hasConst ? node.const : void 0;
				const constValid = scalarMatches(schemaType, declaredConst);
				if (hasConst) {
					if (!constValid) violations.push(`${path}.const must be a ${schemaType} value`);
					else if (enumValid && !allowed.includes(declaredConst)) violations.push(`${path}.const must be one of ${path}.enum when both are declared`);
				}
				break;
			}
			/* v8 ignore next -- schemaType was narrowed from the closed SCHEMA_TYPES table above. */
			default: assertNever(schemaType, "JsonSchemaType");
		}
	}
}
/**
* Assert that an arbitrary raw schema uses only the enforced subset.
* Annotation-only schemas are accepted as the standard unconstrained-JSON
* form; callers that require an object root use {@link assertObjectJsonSchema}.
* @param schema - untrusted raw JSON Schema.
* @returns Assertion that the schema belongs to the supported subset.
*/
function assertSupportedJsonSchema(schema) {
	const violations = [];
	checkSchemaNode(schema, "schema", violations, /* @__PURE__ */ new Set());
	if (violations.length > 0) throw new JsonSchemaError(violations);
}
/**
* Assert the enforced subset plus the object-root constraint retained by
* subagent and workflow structured outputs.
* @param schema - untrusted caller-supplied schema.
* @returns Assertion that the schema belongs to the supported subset and has an object root.
*/
function assertObjectJsonSchema(schema) {
	const violations = [];
	checkSchemaNode(schema, "schema", violations, /* @__PURE__ */ new Set());
	if (violations.length === 0 && (!isJsonSchemaRecord(schema) || !Object.hasOwn(schema, "type") || schema.type !== "object")) violations.push("schema.type must be \"object\" (structured output is object-rooted)");
	if (violations.length > 0) throw new JsonSchemaError(violations);
}
/** Safely test the lossless JSON boundary when a getter may throw. */
function safelyIsJsonValue(value) {
	try {
		return isJsonValue(value);
	} catch {
		return false;
	}
}
/** Root-aware diagnostic path for the parameter validator's empty sentinel. */
function diagnosticPath(path) {
	return path === "" ? "arguments" : path;
}
/** Append one object property without a leading dot at an implicit root. */
function propertyPath(path, key) {
	return path === "" ? key : `${path}.${key}`;
}
/** The generic exception-containment diagnostic owned by one valid schema node. */
function losslessValueViolation(path) {
	return [`"${diagnosticPath(path)}" must be a lossless JSON value`];
}
/** Append diagnostics without spreading a potentially wide child result as call arguments. */
function appendViolations(target, source) {
	for (const violation of source) target.push(violation);
}
/** Initialize one validation frame with empty aggregation state. */
function valueFrame(node, value, path) {
	return {
		node,
		value,
		path,
		catches: false,
		phase: "start",
		children: [],
		childIndex: 0,
		violations: [],
		tailViolations: [],
		matches: 0
	};
}
/** Validate one scalar node after its primitive type check. */
function checkScalarValue(node, value, path) {
	const allowed = Object.hasOwn(node, "enum") ? node.enum : void 0;
	if (allowed !== void 0 && !allowed.includes(value)) return [`"${diagnosticPath(path)}" must be one of ${JSON.stringify(allowed)}`];
	if (Object.hasOwn(node, "const") && value !== node.const) return [`"${diagnosticPath(path)}" must be ${JSON.stringify(node.const)}`];
	return [];
}
/** Validate one trusted schema/value pair with explicit frames rather than recursive calls. */
function checkValue(schema, value, path) {
	const frames = [valueFrame(schema, value, path)];
	let rootResult;
	const receive = (result) => {
		const parent = frames.at(-1);
		if (parent === void 0) {
			rootResult = result;
			return;
		}
		if (parent.kind === "oneOf") {
			if (result.length === 0) parent.matches++;
		} else appendViolations(parent.violations, result);
	};
	const finish = (result) => {
		frames.pop();
		receive(result);
	};
	while (frames.length > 0) {
		const frame = frames.at(-1);
		/* v8 ignore next -- the loop condition guarantees a current frame. */
		if (frame === void 0) break;
		try {
			if (frame.phase === "children") {
				if (frame.childIndex < frame.children.length) {
					const child = frame.children[frame.childIndex];
					/* v8 ignore next -- childIndex is bounded by children.length. */
					if (child === void 0) throw new Error("missing schema-value child frame");
					frame.childIndex++;
					frames.push(valueFrame(child.node, child.value, child.path));
					continue;
				}
				if (frame.kind === "oneOf") {
					finish(frame.matches === 1 ? [] : [`"${diagnosticPath(frame.path)}" must match exactly one oneOf branch (matched ${frame.matches})`]);
					continue;
				}
				appendViolations(frame.violations, frame.tailViolations);
				if (frame.violations.length > 0) finish(frame.violations);
				else if (frame.kind === "object") finish(safelyIsJsonValue(frame.value) ? [] : [`"${diagnosticPath(frame.path)}" must be a lossless JSON object`]);
				else finish(safelyIsJsonValue(frame.value) ? [] : [`"${diagnosticPath(frame.path)}" must be a dense lossless JSON array`]);
				continue;
			}
			const nodeType = Object.hasOwn(frame.node, "type") ? frame.node.type : void 0;
			frame.catches = !(nodeType !== void 0 && !SCHEMA_TYPES.includes(nodeType));
			const oneOf = Object.hasOwn(frame.node, "oneOf") ? frame.node.oneOf : void 0;
			if (oneOf !== void 0) {
				frame.kind = "oneOf";
				frame.children = Array.from(oneOf, (branch) => ({
					node: branch,
					value: frame.value,
					path: frame.path
				}));
				frame.childIndex = 0;
				frame.matches = 0;
				frame.phase = "children";
				continue;
			}
			if (nodeType === void 0) {
				finish(safelyIsJsonValue(frame.value) ? [] : losslessValueViolation(frame.path));
				continue;
			}
			switch (nodeType) {
				case "object": {
					if (!isPlainJsonRecord(frame.value)) {
						finish([`"${diagnosticPath(frame.path)}" must be an object`]);
						break;
					}
					const properties = Object.hasOwn(frame.node, "properties") ? frame.node.properties ?? {} : {};
					const violations = [];
					const required = Object.hasOwn(frame.node, "required") ? frame.node.required ?? [] : [];
					for (const key of required) if (!Object.hasOwn(frame.value, key) || frame.value[key] === void 0) violations.push(`missing required property "${propertyPath(frame.path, key)}"`);
					const children = [];
					for (const [key, child] of Object.entries(properties)) {
						if (!Object.hasOwn(frame.value, key) || frame.value[key] === void 0) continue;
						children.push({
							node: child,
							value: frame.value[key],
							path: propertyPath(frame.path, key)
						});
					}
					const tailViolations = [];
					if (Object.hasOwn(frame.node, "additionalProperties") && frame.node.additionalProperties === false) {
						for (const key of Object.keys(frame.value)) if (!Object.hasOwn(properties, key)) tailViolations.push(`"${propertyPath(frame.path, key)}" is not a declared property (additionalProperties: false)`);
					}
					frame.kind = "object";
					frame.children = children;
					frame.childIndex = 0;
					frame.violations = violations;
					frame.tailViolations = tailViolations;
					frame.phase = "children";
					break;
				}
				case "array": {
					if (!Array.isArray(frame.value)) {
						finish([`"${diagnosticPath(frame.path)}" must be an array`]);
						break;
					}
					const items = Object.hasOwn(frame.node, "items") ? frame.node.items : void 0;
					const children = items === void 0 ? [] : frame.value.flatMap((entry, index) => [{
						node: items,
						value: entry,
						path: `${frame.path}[${index}]`
					}]);
					frame.kind = "array";
					frame.children = children;
					frame.childIndex = 0;
					frame.violations = [];
					frame.phase = "children";
					break;
				}
				case "string":
					finish(typeof frame.value === "string" ? checkScalarValue(frame.node, frame.value, frame.path) : [`"${diagnosticPath(frame.path)}" must be a string`]);
					break;
				case "number":
					finish(typeof frame.value !== "number" ? [`"${diagnosticPath(frame.path)}" must be a number`] : !isJsonNumber(frame.value) ? [`"${diagnosticPath(frame.path)}" must be a finite JSON number`] : checkScalarValue(frame.node, frame.value, frame.path));
					break;
				case "integer":
					finish(!isJsonNumber(frame.value) || !Number.isInteger(frame.value) ? [`"${diagnosticPath(frame.path)}" must be an integer`] : checkScalarValue(frame.node, frame.value, frame.path));
					break;
				case "boolean":
					finish(typeof frame.value === "boolean" ? checkScalarValue(frame.node, frame.value, frame.path) : [`"${diagnosticPath(frame.path)}" must be a boolean`]);
					break;
				case "null":
					finish(frame.value === null ? checkScalarValue(frame.node, frame.value, frame.path) : [`"${diagnosticPath(frame.path)}" must be null`]);
					break;
				default: finish(assertNever(nodeType, "JsonSchemaType"));
			}
		} catch (error) {
			let failed = frames.pop();
			while (failed !== void 0 && !failed.catches) failed = frames.pop();
			if (failed === void 0) throw error;
			receive(losslessValueViolation(failed.path));
		}
	}
	/* v8 ignore next -- every root frame finishes or throws. */
	return rootResult ?? losslessValueViolation(path);
}
/**
* Validate a candidate value against an asserted raw schema. The function is
* total for arbitrary values and returns path-qualified violations.
* @param schema - a schema accepted by {@link assertSupportedJsonSchema}.
* @param value - the candidate JSON value.
* @param path - root label used in diagnostics.
* @returns All violations in walk order; empty means valid.
*/
function validateJsonSchemaValue(schema, value, path = "value") {
	return checkValue(schema, value, path);
}
//#endregion
//#region lib/types/error-codes.js
/**
* Error identities the registry records on failed tool results. The values are
* persisted contract; the entry does not re-export them, and consumers compare
* the recorded strings.
* @module
*/
/** Error name the registry records when approval does not grant a call. */
const APPROVAL_ERROR_NAME = "ApprovalError";
/** Approval code for a call the user rejected. */
const APPROVAL_REJECTED = "APPROVAL_REJECTED";
/** Approval code for an approval request cancelled without a caller cancellation. */
const APPROVAL_CANCELLED = "APPROVAL_CANCELLED";
/** Approval code for a call that needs approval when no approval service, Agent, or channel can answer it. */
const APPROVAL_UNAVAILABLE = "APPROVAL_UNAVAILABLE";
/** Code of `ToolContextUnavailableError`. */
const TOOL_CONTEXT_UNAVAILABLE = "TOOL_CONTEXT_UNAVAILABLE";
/** Code of `HostUnsupportedError`. */
const HOST_UNSUPPORTED = "HOST_UNSUPPORTED";
/** Code of `HostUnavailableError`. */
const HOST_UNAVAILABLE = "HOST_UNAVAILABLE";
//#endregion
//#region lib/types/contracts.js
/** Tool definitions and invocation data shared by tool registries. @module */
/** Reserved model-facing program transport name. */
const RUN_CODE_NAME = "run_code";
/**
* A tool name resolves to more than one candidate in the scope that decides it,
* or a registry inclusion reaches the registry that is being queried.
*/
var ToolCompositionError = class extends HarnessError {
	/**
	* @param message - names the ambiguous tool or the inclusion cycle.
	*/
	constructor(message) {
		super(message, "INVALID_TOOL_COMPOSITION");
		this.name = "ToolCompositionError";
	}
};
/** A call targets a non-local host that its tool does not support. */
var HostUnsupportedError = class extends HarnessError {
	toolName;
	host;
	/**
	* @param toolName - called tool.
	* @param host - host the call targets.
	*/
	constructor(toolName, host) {
		super(`tool "${toolName}" runs only on the local host, but this call targets host "${host}"; switch back to the local host or use a tool that supports execution hosts`, HOST_UNSUPPORTED);
		this.toolName = toolName;
		this.host = host;
		this.name = "HostUnsupportedError";
	}
};
/** A call targets a non-local host, but no execution host registry is loaded to run it. */
var HostUnavailableError = class extends HarnessError {
	host;
	/** @param host - host the call targets. */
	constructor(host) {
		super(`host "${host}" is unavailable: no execution host registry is loaded`, HOST_UNAVAILABLE);
		this.host = host;
		this.name = "HostUnavailableError";
	}
};
/** Canonical error code for cancellation after a tool body was invoked. */
const TOOL_ABORTED = "ABORTED";
/** Canonical error code for cancellation before a tool body was invoked. */
const TOOL_ABORTED_BEFORE_DISPATCH = "ABORTED_BEFORE_DISPATCH";
/**
* Thrown (internally) when a call names no definition its caller may execute.
* Extends {@link HarnessError} (`code: 'UNKNOWN_TOOL'`) so an unknown-tool
* failure is as routable as a tool-thrown one — retry/sandbox/replay code can
* distinguish it from a tool body's own error.
*/
var ToolNotFoundError = class extends HarnessError {
	/**
	* @param toolName - the name the caller asked for.
	* @param callable - the entries the caller can call directly, which the message
	*   lists; given when the name is a tool the caller can reach only from those
	*   entries, such as a program binding, and omitted otherwise. An empty list
	*   adds nothing to the message.
	*/
	constructor(toolName, callable = []) {
		super(callable.length === 0 ? `unknown tool "${toolName}"` : `unknown tool "${toolName}"; tools you can call directly: ${callable.join(", ")}`, "UNKNOWN_TOOL");
		this.name = "ToolNotFoundError";
	}
};
/**
* Thrown by a tool body when its composition or call lacks context the tool
* requires, such as a calling Agent, an injected service, or an open turn.
* The failure is not an argument the model can correct; `message` names the
* missing context.
*/
var ToolContextUnavailableError = class extends HarnessError {
	/**
	* @param message - names the tool and the missing context.
	* @param options - standard `cause` chaining.
	*/
	constructor(message, options) {
		super(message, TOOL_CONTEXT_UNAVAILABLE, options);
		this.name = "ToolContextUnavailableError";
	}
};
/** Thrown when a tool body or post-policy value violates its declared output. */
var ToolOutputError = class extends HarnessError {
	/** Schema/value violations in validation order. */
	violations;
	constructor(toolName, violations) {
		super(`tool "${toolName}" returned invalid output: ${violations.join("; ")}`, "INVALID_TOOL_OUTPUT");
		this.name = "ToolOutputError";
		this.violations = violations;
	}
};
//#endregion
//#region lib/types/entries.js
/** Flat registrations and live inclusions shared by registry implementations. @module */
/** Several different definitions that one place offers under one name. */
var AmbiguousCandidate = class {
	definitions;
	/** @param definitions - the conflicting definitions in the order the place offers them. */
	constructor(definitions) {
		this.definitions = definitions;
	}
};
/**
* Add one definition to a place's candidate for its name; the same definition
* reached twice stays one candidate, and different definitions conflict.
* @param existing - the candidate collected so far, if any.
* @param definition - a definition the place offers under the same name.
* @returns the merged candidate.
*/
function mergeToolCandidate(existing, definition) {
	if (existing === void 0 || existing === definition) return definition;
	const definitions = existing instanceof AmbiguousCandidate ? existing.definitions : [existing];
	return definitions.includes(definition) ? existing : new AmbiguousCandidate([...definitions, definition]);
}
/**
* Validate one definition before a registry retains it.
* @param definition - definition supplied to `register()`.
* @throws TypeError when the output declaration or timeout is invalid.
* @throws Error when the definition uses the reserved `run_code` name.
*/
function assertToolDefinition(definition) {
	const name = definition.name;
	const output = definition.output;
	if (output === void 0 || typeof output !== "object" || typeof output.render !== "function" || output.presentationMeta !== void 0 && typeof output.presentationMeta !== "function") throw new TypeError(`tool "${name}" must declare output { schema, render, presentationMeta? }`);
	assertSupportedJsonSchema(output.schema);
	const timeoutMs = definition.timeoutMs;
	if (timeoutMs !== void 0 && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) throw new TypeError(`tool "${name}" timeoutMs must be a positive finite number`);
	if (name === "run_code") throw new Error(`tool name "${RUN_CODE_NAME}" is reserved for the PTC program entry and cannot be registered or shadowed`);
}
/**
* Collect one place's candidates: its own registrations, then the entries of
* each included registry for the viewing scope. The same definition reached
* twice stays one candidate; different definitions under one name conflict.
* @param own - definitions this place offers itself; a repeated name merges like an included one.
* @param sources - registries included in this place.
* @param scope - viewing scope passed to every included registry.
* @returns candidates by name in first-seen order.
*/
function collectToolCandidates(own, sources, scope) {
	const candidates = /* @__PURE__ */ new Map();
	const add = (definition) => {
		candidates.set(definition.name, mergeToolCandidate(candidates.get(definition.name), definition));
	};
	for (const definition of own) add(definition);
	for (const source of sources) for (const definition of source.getAll(scope)) add(definition);
	return candidates;
}
/**
* Find one name among a place's registration and its included registries.
* @param own - the place's own registration with the name, if any.
* @param sources - registries included in the place.
* @param name - tool name to find.
* @param scope - viewing scope passed to every included registry.
* @returns the definition, the conflicting definitions when several differ, or undefined.
*/
function findToolCandidate(own, sources, name, scope) {
	let found = own;
	for (const source of sources) {
		const definition = source.get(name, scope);
		if (definition !== void 0) found = mergeToolCandidate(found, definition);
	}
	return found;
}
/**
* Resolve one deciding candidate.
* @param name - tool name being resolved.
* @param candidate - the deciding place's candidate, if any.
* @returns the definition, or undefined when no place offers the name.
* @throws ToolCompositionError when the deciding place offers several definitions.
*/
function resolveToolCandidate(name, candidate) {
	if (candidate instanceof AmbiguousCandidate) throw ambiguousTool(name, candidate);
	return candidate;
}
/**
* Resolve every visible candidate.
* @param candidates - deciding candidates by name.
* @returns definitions in candidate order.
* @throws ToolCompositionError when any visible name is ambiguous.
*/
function resolveToolCandidates(candidates) {
	const definitions = [];
	for (const [name, candidate] of candidates) {
		if (candidate instanceof AmbiguousCandidate) throw ambiguousTool(name, candidate);
		definitions.push(candidate);
	}
	return definitions;
}
/**
* List every definition of the candidates, keeping each conflict's definitions
* so a registry that includes this list decides the name in its own place.
* @param candidates - candidates by name.
* @returns definitions in candidate order.
*/
function listToolCandidates(candidates) {
	return [...candidates.values()].flatMap((candidate) => candidate instanceof AmbiguousCandidate ? candidate.definitions : [candidate]);
}
/**
* Resolve a registry listing to one definition per name.
* @param definitions - a registry's `getAll()` result.
* @returns definitions in first-seen order.
* @throws ToolCompositionError when the listing offers several definitions under one name.
*/
function resolveToolList(definitions) {
	return resolveToolCandidates(collectToolCandidates(definitions, [], void 0));
}
/**
* Build the failure for a name with several definitions in the place that
* decides it. The message quotes the first line of each definition's
* description so a developer can find the plugins that register them.
*/
function ambiguousTool(name, candidate) {
	return new ToolCompositionError(`tool "${name}" has several definitions in the scope that decides it (described as ${candidate.definitions.map((definition) => JSON.stringify(summaryLine(definition.description))).join(", ")}); register or include one definition per name`);
}
/** The first line of a description, shortened for a diagnostic. */
function summaryLine(description) {
	const line = description.split("\n", 1).join("");
	return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
/**
* Registrations and inclusions of a registry that has no scopes. Queries pass
* the viewing scope to included registries, so a scoped source such as
* `ctx.tools` still resolves per Agent.
*/
var ToolEntries = class {
	owner;
	own = new NamedEntries((name) => /* @__PURE__ */ new Error(`tool "${name}" is already registered in ${this.owner}`));
	sources = new AnonymousEntries();
	resolving = false;
	/** @param owner - registry label used in duplicate and cycle diagnostics. */
	constructor(owner) {
		this.owner = owner;
	}
	/**
	* Add one definition.
	* @param tool - validated definition with a name unique among this registry's registrations.
	* @returns the idempotent disposer for this registration.
	* @throws Error when the name is already registered here or reserved.
	* @throws ToolCompositionError when an inclusion already offers another definition with the name.
	*/
	register(tool) {
		assertToolDefinition(tool);
		return this.composed(this.own.insert(tool.name, tool), () => [tool.name]);
	}
	/**
	* Include another registry's entries.
	* @param registry - live source.
	* @returns the idempotent disposer for this inclusion.
	* @throws ToolCompositionError when this registry then offers two definitions under one of the source's names or
	* the source cycles.
	*/
	include(registry) {
		return this.composed(this.sources.append(registry), () => registry.getAll().map((definition) => definition.name));
	}
	/** Resolve the names one contribution offers in the unscoped view, undoing it before rethrowing. */
	composed(undo, names) {
		try {
			this.resolve(() => {
				for (const name of new Set(names())) resolveToolCandidate(name, findToolCandidate(this.own.get(name), this.sources.values(), name, void 0));
			});
		} catch (error) {
			undo();
			throw error;
		}
		return undo;
	}
	/**
	* Resolve one name.
	* @param name - tool name.
	* @param scope - viewing scope passed to included registries.
	* @returns the definition, or undefined.
	* @throws ToolCompositionError on conflicting candidates or an inclusion cycle.
	*/
	get(name, scope) {
		return resolveToolCandidate(name, this.resolve(() => findToolCandidate(this.own.get(name), this.sources.values(), name, scope)));
	}
	/**
	* List every definition. A name with several definitions lists each of them;
	* `get()` and {@link resolveAll} report the conflict.
	* @param scope - viewing scope passed to included registries.
	* @returns definitions in registration order, then inclusion order.
	* @throws ToolCompositionError on an inclusion cycle.
	*/
	getAll(scope) {
		return listToolCandidates(this.candidates(scope));
	}
	/**
	* List one definition per name.
	* @param scope - viewing scope passed to included registries.
	* @returns definitions in registration order, then inclusion order.
	* @throws ToolCompositionError on conflicting candidates or an inclusion cycle.
	*/
	resolveAll(scope) {
		return resolveToolCandidates(this.candidates(scope));
	}
	candidates(scope) {
		return this.resolve(() => collectToolCandidates([...this.own.values()], this.sources.values(), scope));
	}
	resolve(read) {
		if (this.resolving) throw new ToolCompositionError(`tool registry inclusion cycle reaches ${this.owner}`);
		this.resolving = true;
		try {
			return read();
		} finally {
			this.resolving = false;
		}
	}
};
//#endregion
//#region lib/types/batch.js
/**
* Schedules one assistant step's tool calls. Exclusive calls form barriers;
* parallel calls use a bounded rolling pool and are reclassified before start.
* Dispatch may overlap, while policy, results, and result context remain
* model-ordered. Abort or an internal scheduler failure stops replenishment
* and drains started calls.
*
* Abort records synthetic error results for skipped calls so replay stays
* valid. A terminal scheduler failure rejects after draining; the owning step
* records conservative recovery results before closing.
* @module dsh-tools/batch
*/
/** Concurrency-safe calls of one batch that run at once when the batch sets no `maxParallelToolCalls`. */
const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10;
/**
* Execute raw calls with ordered policy and results around overlapping tool bodies.
* Abort drains started calls and synthesizes results for skipped calls. Internal
* failures drain before rejecting with the already committed results and context.
* Concurrency-safe calls run at most `input.maxParallelToolCalls` at once, or
* {@link DEFAULT_MAX_PARALLEL_TOOL_CALLS} without an override.
* @param input - raw calls, optional concurrency override, and optional Session owner.
* @param pipeline - invocation stages that resolve each call's definition.
* @returns model-ordered outcomes after every started body has settled.
* @throws RangeError when the explicit concurrency override is not a positive integer.
*/
async function executeToolBatch(input, pipeline) {
	const { calls: toolCalls, signal, agent, toolStep, maxParallelToolCalls } = input;
	if (maxParallelToolCalls !== void 0 && (!Number.isInteger(maxParallelToolCalls) || maxParallelToolCalls < 1)) throw new RangeError("maxParallelToolCalls must be a positive integer");
	const settlement = new BatchSettlement(input);
	try {
		const planned = toolCalls.map((block) => ({
			block,
			exec: {
				callId: block.id,
				name: block.name,
				arguments: parseArguments(block.arguments),
				...agent === void 0 ? {} : { agent },
				...toolStep === void 0 ? {} : { toolStep },
				signal
			}
		}));
		let next = 0;
		let concluded = false;
		while (next < planned.length) {
			const first = planned[next];
			const mode = pipeline.executionMode(first.exec).kind;
			const group = mode === "parallel" ? planned.slice(next) : [first];
			const outcome = await runGroup(pipeline, settlement, maxParallelToolCalls ?? 10, group, mode, signal);
			next += outcome.consumed;
			concluded ||= outcome.concluded;
			if (outcome.aborted) {
				for (const call of planned.slice(next)) settlement.skip(call.block);
				return settlement.result(concluded);
			}
		}
		return settlement.result(concluded);
	} catch (error) {
		throw new ToolBatchExecutionError(error, settlement.result());
	}
}
/** Parse model arguments, preserving invalid JSON as text and mapping empty input to `{}`. */
function parseArguments(raw) {
	try {
		return raw ? JSON.parse(raw) : {};
	} catch (_error) {
		return raw;
	}
}
/**
* Run one exclusive barrier or parallel pool. Later calls are reclassified
* before start; an exclusive reclassification waits for the current pool to
* drain and remains for the caller's next barrier. Results and contexts commit
* in model order. Abort stops starts, drains and commits started calls, accepts
* their contexts into the owning batch, records results for skipped calls, and
* returns an aborted outcome. Scheduler failure drains dispatches and rejects
* for the owning step to record recovery results.
*/
async function runGroup(pipeline, settlement, maxParallelToolCalls, group, mode, signal) {
	const slots = group.map(() => void 0);
	const callSeqs = group.map(() => void 0);
	let nextToStart = 0;
	let committed = 0;
	let started = 0;
	let aborted = signal.aborted;
	let concluded = false;
	let schedulerFailure;
	const throwSchedulerFailure = () => {
		if (schedulerFailure !== void 0) throw schedulerFailure.error;
	};
	const commitReady = async () => {
		while (committed < group.length) {
			const slot = slots[committed];
			if (slot === void 0) break;
			const call = group[committed];
			const result = await pipeline.complete(slot.exec, slot);
			settlement.commit(call.block, result, callSeqs[committed]);
			concluded ||= result.concludesTurn === true;
			committed++;
		}
	};
	const inFlight = /* @__PURE__ */ new Map();
	const startCall = async (index) => {
		const call = group[index];
		callSeqs[index] = settlement.start(call.block);
		started++;
		const prepared = await pipeline.prepare(call.exec);
		throwSchedulerFailure();
		switch (prepared.kind) {
			case "dispatch": {
				const promise = pipeline.dispatch(prepared.exec).then((outcome) => {
					slots[index] = {
						...outcome,
						exec: prepared.exec
					};
					return index;
				}, (error) => {
					schedulerFailure ??= { error };
					return index;
				});
				inFlight.set(index, promise);
				break;
			}
			case "post-result":
			case "final-result":
				slots[index] = prepared;
				break;
			/* v8 ignore next -- closed-union exhaustiveness guard */
			default: assertNever(prepared, "tool-call scheduler prepare result");
		}
	};
	const fillPool = async () => {
		while (!aborted && nextToStart < group.length && inFlight.size < maxParallelToolCalls) {
			const nextCall = group[nextToStart];
			if (nextToStart > 0 && mode === "parallel" && pipeline.executionMode(nextCall.exec).kind !== "parallel") break;
			await startCall(nextToStart);
			nextToStart++;
			throwSchedulerFailure();
			await commitReady();
			throwSchedulerFailure();
			if (signal.aborted) aborted = true;
		}
	};
	try {
		await fillPool();
		while (inFlight.size > 0) {
			const settledIndex = await Promise.race(inFlight.values());
			inFlight.delete(settledIndex);
			throwSchedulerFailure();
			await commitReady();
			throwSchedulerFailure();
			if (signal.aborted) aborted = true;
			await fillPool();
		}
	} catch (error) {
		schedulerFailure ??= { error };
		await Promise.allSettled(inFlight.values());
		throw schedulerFailure.error;
	}
	if (aborted) {
		for (const call of group.slice(started)) settlement.skip(call.block);
		return {
			consumed: group.length,
			aborted: true,
			concluded
		};
	}
	/* v8 ignore next -- unreachable: a non-aborted group commits every started call */
	if (committed !== started) throw new Error("tool-call scheduler: uncommitted settled calls");
	return {
		consumed: started,
		aborted: false,
		concluded
	};
}
/** Collect committed results and optionally append their durable Session events. */
var BatchSettlement = class {
	input;
	results = [];
	contexts = [];
	constructor(input) {
		this.input = input;
	}
	start(block) {
		if (this.input.log === void 0) return void 0;
		const { agent, log: { turn, step } } = this.input;
		return agent.session.append("tool/call", {
			turn,
			step,
			callId: block.id,
			name: block.name,
			arguments: block.arguments
		}).seq;
	}
	commit(block, result, callSeq) {
		if (this.input.log !== void 0) {
			const { agent, log: { turn, step } } = this.input;
			agent.session.append("tool/result", {
				turn,
				step,
				message: createToolResultMessage({
					callId: block.id,
					content: result.content,
					isError: result.isError
				}),
				...result.error?.info ? { error: result.error.info } : {},
				...result.meta !== void 0 ? { meta: result.meta } : {}
			}, {
				surfaceOp: "append",
				sourceEventSeqs: [callSeq]
			});
		}
		this.results.push({
			callId: block.id,
			result
		});
		this.contexts.push(...result.additionalContexts ?? []);
	}
	skip(block) {
		this.commit(block, {
			content: [{
				type: "text",
				text: "Error: tool call aborted before dispatch"
			}],
			isError: true,
			error: {
				message: "tool call aborted before dispatch",
				info: {
					name: "AbortError",
					code: TOOL_ABORTED_BEFORE_DISPATCH
				}
			}
		}, this.start(block));
	}
	result(concluded = this.results.some(({ result }) => result.concludesTurn === true)) {
		return {
			results: this.results,
			additionalContexts: this.contexts,
			concluded
		};
	}
};
//#endregion
//#region lib/types/step.js
/**
* The root entries one model step declares to its model. Calls from that step
* execute only the exact declared entries; a PTC registry also pins the
* program bindings it declared for the step. Additions and replacements made
* while the model responds take effect in the next step; a declared tool that
* is removed or withdrawn for the Agent fails the step's unstarted calls as
* `UNKNOWN_TOOL`.
*/
var ToolStep = class ToolStep {
	agent;
	entries;
	constructor(agent, declarations) {
		this.agent = agent;
		this.entries = new Map(declarations.map((definition) => [definition.name, definition]));
	}
	/**
	* Capture the entries a registry offers an Agent now; `ctx.tools` answers from the Agent's selected root.
	* @param tools - registry whose entries the step declares.
	* @param agent - Agent whose model step this is.
	* @returns the captured step.
	* @throws ToolRegistryUnavailableError when `ctx.tools` has no available root for the Agent.
	* @throws ToolCompositionError when the registry offers several definitions under one name.
	*/
	static capture(tools, agent) {
		return new ToolStep(agent, resolveToolList(tools.getAll(agent)));
	}
	/** Declared root entries in declaration order. */
	get declarations() {
		return [...this.entries.values()];
	}
	/**
	* Test whether this step declared one exact entry.
	* @param definition - entry resolved by a registry.
	* @returns whether the step declared this definition under its name.
	*/
	declares(definition) {
		return this.entries.get(definition.name) === definition;
	}
};
//#endregion
//#region lib/types/native-registry.js
/**
* Registry whose entries are its registrations plus the entries of the
* registries it includes. Each entry is a model-callable tool; as a root, it
* offers every registration its scope sees.
*/
var NativeToolRegistry = class {
	entries;
	/** @param label - registry name used in duplicate and cycle diagnostics. */
	constructor(label = "a native tool registry") {
		this.entries = new ToolEntries(label);
	}
	register(tool) {
		return this.entries.register(tool);
	}
	include(registry) {
		return this.entries.include(registry);
	}
	get(name, scope) {
		return this.entries.get(name, scope);
	}
	getAll(scope) {
		return this.entries.getAll(scope);
	}
};
//#endregion
//#region lib/types/agent-tools.js
/**
* Registry whose tools each Agent sees only after the provider adds them for
* that Agent. Include it once in the provider's scope with
* `ctx.tools.include()`: Agents then inherit their added tools, so their
* restrictions still apply. The unscoped view lists every registered tool, so
* restrictions and tool order can name a tool before an Agent sees it, and
* catalogs list it. A call without an Agent resolves that view and reaches
* the tool, so a tool that needs an Agent checks `exec.agent`.
*/
var AgentToolRegistry = class extends NativeToolRegistry {
	added = /* @__PURE__ */ new WeakMap();
	constructor() {
		super("an Agent tool registry");
	}
	get(name, scope) {
		if (scope !== void 0 && this.added.get(scope)?.has(name) !== true) return void 0;
		return super.get(name, scope);
	}
	getAll(scope) {
		const all = super.getAll(scope);
		if (scope === void 0) return all;
		const names = this.added.get(scope);
		return names === void 0 ? [] : all.filter((tool) => names.has(tool.name));
	}
	/**
	* Replace the registered tools one Agent sees. Other Agents, including the
	* Agent's descendants, keep their own sets; disposing the Agent drops its set.
	* @param agent - exact Agent whose set changes.
	* @param names - registered tool names to show; an empty list hides every tool.
	* @throws Error when a name is not registered here.
	*/
	set(agent, names) {
		const registered = new Set(super.getAll(agent).map((tool) => tool.name));
		const unknown = names.filter((name) => !registered.has(name));
		if (unknown.length > 0) throw new Error(`cannot add unregistered tool${unknown.length > 1 ? "s" : ""} ${unknown.map((name) => `"${name}"`).join(", ")} to an Agent`);
		this.added.set(agent, new Set(names));
	}
};
//#endregion
//#region lib/types/pipeline.js
/**
* Shared invocation stages for batch and program schedulers. Schedulers order
* prepare and complete calls while dispatch may overlap. Use executeToolBatch
* for complete calls, including a single-call batch.
*/
var ToolExecutionPipeline = class {
	ctx;
	source;
	tools;
	/**
	* @param ctx - registry context owning policy events and approval lookup.
	* @param source - registry lookup and refusals for every call this pipeline runs.
	*/
	constructor(ctx, source) {
		this.ctx = ctx;
		this.source = source;
		this.tools = ctx.tools;
	}
	resolveExecution(exec) {
		return this.source.get(exec.name, exec.agent, exec.toolStep);
	}
	/**
	* Run one source lookup or refusal for a call being prepared or dispatched.
	* A composition failure, such as two definitions that appear under the
	* call's name during a step, is logged once with its message, and the call
	* fails with a message the model can act on.
	* @param call - name, call id, and Agent of the call the lookup serves.
	* @param lookup - source lookup or refusal.
	* @returns the lookup result.
	* @throws ToolCompositionError with the model-facing message when the lookup meets a composition failure.
	*/
	lookup(call, lookup) {
		try {
			return lookup();
		} catch (error) {
			if (!(error instanceof ToolCompositionError)) throw error;
			const caller = call.agent === void 0 ? "" : ` from Agent ${call.agent.id}`;
			this.ctx.logger.warn(`tool "${call.name}" (call ${call.callId}${caller}) cannot run: ${error.message}`);
			throw new ToolCompositionError(`tool "${call.name}" cannot run because it is misconfigured in this environment; do not retry it; use another tool or tell the user`);
		}
	}
	/**
	* The definition prepare captured for one call, while the source still offers exactly it; checked as dispatch starts.
	* @throws ToolNotFoundError when prepare captured none or the source now resolves another definition or none.
	* @throws ToolCompositionError when the lookup meets a composition failure.
	*/
	capturedDefinition(exec) {
		const definition = this.dispatchedDefinition(exec);
		if (this.lookup(exec, () => this.resolveExecution(exec)) !== definition) throw new ToolNotFoundError(exec.name);
		return definition;
	}
	/**
	* The definition whose output contract a dispatched call's result follows. A
	* call that started keeps it even if its source withdraws the tool meanwhile.
	* @throws ToolNotFoundError when prepare captured no definition.
	*/
	dispatchedDefinition(exec) {
		const definition = exec.definition;
		if (definition === void 0) throw new ToolNotFoundError(exec.name);
		return definition;
	}
	/** Context deferred by a running tool body, keyed by its scheduler-owned execution. */
	deferredContexts = /* @__PURE__ */ new WeakMap();
	/** Executions whose tool body declared the current turn complete. */
	concludingExecutions = /* @__PURE__ */ new WeakSet();
	/** Original caller cancellation, kept outside the wrapper-mutable execution object. */
	cancellationStates = /* @__PURE__ */ new WeakMap();
	/** Definition-owned final content transform snapshotted before policy begins. */
	contentFinalizers = /* @__PURE__ */ new WeakMap();
	/** Execution-prepared content installed before post-execute policy. */
	contentProjectors = /* @__PURE__ */ new WeakMap();
	/**
	* Classify a pending call through the caller's visible tool definition. Only
	* an exact `true` is parallel; unknown, hidden, undeclared, invalid, or
	* throwing classifiers are exclusive, and so is a call whose lookup throws,
	* which preparation then fails alone.
	* @param exec - call name, parsed arguments, and optional agent scope.
	* @returns the fail-closed scheduling mode.
	*/
	executionMode(exec) {
		try {
			const tool = this.resolveExecution(exec);
			if (!tool?.isConcurrencySafe) return { kind: "exclusive" };
			return tool.isConcurrencySafe(exec.arguments) === true ? { kind: "parallel" } : { kind: "exclusive" };
		} catch {
			return { kind: "exclusive" };
		}
	}
	createExecution(exec) {
		const deferredContexts = [];
		const token = createExecutionToken();
		const callId = exec.callId;
		const rootCallId = exec.rootCallId ?? callId;
		const name = exec.name;
		const agent = exec.agent;
		const parent = exec.parent;
		const signal = exec.signal;
		let visible;
		let refusal;
		try {
			const call = {
				name,
				callId,
				...agent !== void 0 ? { agent } : {}
			};
			visible = this.lookup(call, () => this.source.get(name, agent, exec.toolStep));
			const rejection = this.lookup(call, () => this.source.reject?.(exec));
			if (rejection !== void 0) refusal = { error: rejection };
		} catch (error) {
			refusal = { error };
		}
		if (refusal !== void 0) visible = void 0;
		let capturedFinalizer = visible?.finalizeContent?.bind(visible);
		const capturedProjector = visible?.projectContent?.bind(visible);
		let args;
		try {
			const detached = snapshotJsonValue(exec.arguments);
			if (detached === void 0) throw new TypeError("tool execution arguments must be losslessly JSON-serializable");
			args = { value: deepFreeze(detached) };
		} catch (error) {
			args = { error };
		}
		let host;
		if (visible !== void 0 && "value" in args) try {
			host = this.resolveCallHost({
				callId,
				rootCallId,
				name,
				signal,
				arguments: args.value,
				...agent !== void 0 ? { agent } : {},
				...exec.toolStep !== void 0 ? { toolStep: exec.toolStep } : {},
				...parent !== void 0 ? { parent } : {}
			}, visible);
		} catch (error) {
			refusal = { error };
			visible = void 0;
			capturedFinalizer = void 0;
		}
		const concludingExecutions = this.concludingExecutions;
		const base = {
			token,
			callId,
			rootCallId,
			name,
			signal,
			...agent !== void 0 ? { agent } : {},
			...exec.toolStep !== void 0 ? { toolStep: exec.toolStep } : {},
			...visible !== void 0 ? { definition: visible } : {},
			...parent !== void 0 ? { parent } : {},
			...exec.schema !== void 0 ? { schema: exec.schema } : {},
			...host !== void 0 ? { host } : {},
			deferContext(context) {
				deferredContexts.push(context);
			},
			concludeTurn() {
				concludingExecutions.add(this);
			}
		};
		if ("error" in args) {
			const execution = {
				...base,
				arguments: void 0
			};
			this.contentFinalizers.set(execution, capturedFinalizer);
			return {
				kind: "final-result",
				exec: execution,
				result: toolErrorResult(args.error)
			};
		}
		const execution = {
			...base,
			arguments: args.value
		};
		this.deferredContexts.set(execution, deferredContexts);
		this.contentFinalizers.set(execution, capturedFinalizer);
		this.cancellationStates.set(execution, {
			callerSignal: signal,
			bodyInvoked: false
		});
		if (refusal !== void 0) return {
			kind: "final-result",
			exec: execution,
			result: signal.aborted ? toolAbortedBeforeDispatchResult() : toolErrorResult(refusal.error)
		};
		this.contentProjectors.set(execution, capturedProjector);
		return {
			kind: "ready",
			exec: execution
		};
	}
	/**
	* The target one call runs on: none for an `'explicit'` or `'independent'`
	* tool; otherwise a program call inherits the target its enclosing execution
	* was prepared with, and a root call asks its definition. The definition must
	* support it.
	* @param exec - the call with its snapshotted arguments.
	* @param definition - the definition the call resolved.
	* @returns the target, or undefined for the local host.
	* @throws HostUnsupportedError when the definition does not support the host.
	*/
	resolveCallHost(exec, definition) {
		if (definition.host === "explicit" || definition.host === "independent") return void 0;
		const host = exec.parent === void 0 ? definition.resolveHost?.(exec.arguments, exec) : exec.parent.host;
		if (host !== void 0 && definition.host !== "bound") throw new HostUnsupportedError(definition.name, host.id);
		return host;
	}
	/**
	* Snapshot input, assign its correlation token, settle a call the source
	* refuses, and run ordered pre-execute policy and guards for the others.
	* A refused call reaches no policy, approval, guard, or execution wrapper.
	* Cancellation skips a body that has not started and takes precedence over
	* a refusal.
	* @param input - the caller-supplied execution input.
	* @returns the prepared execution plus the next scheduler stage.
	*/
	async prepare(input) {
		const created = this.createExecution(input);
		if (created.kind !== "ready") return created;
		const exec = created.exec;
		if (this.callerCancelled(exec)) return {
			kind: "final-result",
			exec,
			result: toolAbortedBeforeDispatchResult()
		};
		try {
			const carrier = scopeTarget(this.tools, exec.agent);
			const gate = await this.ctx.waterfall(carrier, "tools/pre-execute", exec, () => Promise.resolve({ kind: "allow" }));
			const askResolution = gate.kind === "ask" ? await this.serviceAsk(exec, gate) : {
				decision: gate,
				approvalCancelled: false
			};
			const { decision } = askResolution;
			if (this.callerCancelled(exec) && askResolution.approvalCancelled) return {
				kind: "post-result",
				exec,
				result: toolAbortedBeforeDispatchResult()
			};
			if (decision.kind === "cancel") return {
				kind: "post-result",
				exec,
				result: toolAbortedBeforeDispatchResult()
			};
			const denial = decision.kind === "allow" ? this.tools.checkGuards(exec) : decision;
			if (denial !== void 0) {
				const { reason: denialReason, info: denialInfo } = denial;
				return {
					kind: "post-result",
					exec,
					result: this.materializeFinalResult({
						content: [{
							type: "text",
							text: `Error: ${denialReason}`
						}],
						isError: true,
						error: {
							message: denialReason,
							...denialInfo === void 0 ? {} : { info: denialInfo }
						}
					})
				};
			}
			if (this.callerCancelled(exec)) return {
				kind: "post-result",
				exec,
				result: toolAbortedBeforeDispatchResult()
			};
			return {
				kind: "dispatch",
				exec
			};
		} catch (error) {
			return {
				kind: "final-result",
				exec,
				result: toolErrorResult(error)
			};
		}
	}
	/** Whether the original caller signal is currently aborted. */
	callerCancelled(exec) {
		const state = this.cancellationStates.get(exec);
		/* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
		if (state === void 0) throw new Error("tool registry scheduler invariant violated: missing cancellation state");
		return state.callerSignal.aborted;
	}
	/** Canonical cancellation outcome selected by whether the tool body started. */
	cancellationResult(exec, prior) {
		const state = this.cancellationStates.get(exec);
		/* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
		if (state === void 0) throw new Error("tool registry scheduler invariant violated: missing cancellation state");
		return state.bodyInvoked ? toolAbortedResult(prior) : toolAbortedBeforeDispatchResult(prior);
	}
	/**
	* Dispatch the registered body with the original caller signal fused back
	* into any around-wrapper replacement. Cancellation never abandons the body:
	* a started promise reaches quiescence before its outcome becomes `ABORTED`.
	* After cancellation, a thrown signal reason or an `Error` named
	* `AbortError` without `HarnessError` identity keeps its message, or the
	* canonical abort message for a messageless reason object, and gains the
	* `ABORTED` identity, whichever operation inside the body aborted; a
	* thrown `HarnessError` and any other failure stay unchanged.
	*/
	async dispatchToolBody(exec) {
		const state = this.cancellationStates.get(exec);
		/* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
		if (state === void 0) throw new Error("tool registry scheduler invariant violated: missing cancellation state");
		const wrapperSignal = exec.signal;
		const fused = fuseToolSignals(state.callerSignal, wrapperSignal);
		const signal = fused.signal;
		if (isAborted(signal)) {
			fused.dispose();
			return toolAbortedBeforeDispatchResult();
		}
		exec.signal = signal;
		try {
			const tool = this.capturedDefinition(exec);
			state.bodyInvoked = true;
			const returned = await tool.execute(exec.arguments, exec);
			const result = this.createSuccessResult(exec, tool, returned);
			return isAborted(signal) ? toolAbortedResult(result) : result;
		} catch (error) {
			return isAborted(signal) && isUnclassifiedCancellation(error, signal) ? cancellationErrorResult(error, true) : toolErrorResult(error);
		} finally {
			fused.dispose();
			exec.signal = wrapperSignal;
		}
	}
	/**
	* Run around-dispatch and the tool body. Tool and unknown-tool failures still
	* receive post-execute; pipeline failures are already final. Started bodies
	* drain on cancellation before a successful outcome becomes `ABORTED`. After
	* caller cancellation, a wrapper that throws the caller signal's reason or an
	* `Error` named `AbortError` without `HarnessError` identity keeps its message,
	* or the canonical abort message for a messageless reason object, and gains
	* `ABORTED`, or `ABORTED_BEFORE_DISPATCH` when the body never started; a
	* wrapper's `HarnessError` and other failures stay unchanged.
	* @param exec - the execution returned by this pipeline's prepare stage.
	* @returns whether the result still needs post-execute.
	*/
	async dispatch(exec) {
		try {
			const mutableExec = exec;
			const carrier = scopeTarget(this.tools, exec.agent);
			const result = await this.ctx.waterfall(carrier, "tools/execute", mutableExec, () => this.dispatchToolBody(mutableExec));
			const normalized = this.normalizeDispatchResult(exec, result);
			const deferredContexts = this.deferredContexts.get(exec);
			/* v8 ignore next -- dispatch only receives executions minted by this registry's prepare stage */
			if (deferredContexts === void 0) throw new Error("tool registry scheduler invariant violated: unprepared execution");
			const resultWithDeferredContexts = deferredContexts.length === 0 ? normalized : this.markCanonical(exec, {
				...normalized,
				additionalContexts: [...deferredContexts, ...normalized.additionalContexts ?? []]
			});
			return {
				kind: "post-result",
				result: this.callerCancelled(exec) && !resultWithDeferredContexts.isError ? this.cancellationResult(exec, resultWithDeferredContexts) : resultWithDeferredContexts
			};
		} catch (error) {
			return {
				kind: "final-result",
				result: this.wrapperFailureResult(exec, error)
			};
		}
	}
	/** Classify a failure thrown around dispatch; see {@link dispatch}. */
	wrapperFailureResult(exec, error) {
		const state = this.cancellationStates.get(exec);
		/* v8 ignore next -- only registry-minted executions reach the staged scheduler methods */
		if (state === void 0) throw new Error("tool registry scheduler invariant violated: missing cancellation state");
		if (!isAborted(state.callerSignal) || !isUnclassifiedCancellation(error, state.callerSignal)) return toolErrorResult(error);
		return cancellationErrorResult(error, state.bodyInvoked);
	}
	/**
	* Run post-execute when required, apply definition-owned content finalization,
	* and publish the lossless, frozen result. Policy and finalization failures
	* become error results. Cancellation replaces a successful outcome before
	* final materialization; tool-owned errors remain intact.
	* @param exec - the execution returned by this pipeline's prepare stage.
	* @param outcome - the preparation or dispatch result awaiting completion.
	* @returns the same materialized result delivered to final observers.
	*/
	async complete(exec, outcome) {
		switch (outcome.kind) {
			case "final-result": return this.finish(exec, outcome.result);
			case "post-result": break;
			/* v8 ignore next -- closed-union exhaustiveness guard */
			default: return assertNever(outcome, "scheduled tool outcome");
		}
		const { result } = outcome;
		try {
			const project = this.contentProjectors.get(exec);
			this.contentProjectors.delete(exec);
			const content = project?.(exec, result);
			const projected = content === void 0 ? result : this.markCanonical(exec, this.materializeFinalResult({
				...result,
				content
			}));
			const postResult = await this.postExecute(exec, projected);
			return this.finish(exec, this.callerCancelled(exec) && !postResult.isError ? this.cancellationResult(exec, postResult) : postResult);
		} catch (error) {
			return this.finish(exec, toolErrorResult(error));
		}
	}
	/**
	* Materialize the candidate, apply definition-owned content finalization,
	* then materialize and notify the authoritative result.
	* @param exec - the prepared execution.
	* @param result - final result.
	* @returns the materialized final result.
	* @internal
	*/
	finish(exec, result) {
		let materializedResult;
		try {
			materializedResult = this.materializeFinalResult(result);
		} catch (error) {
			materializedResult = this.materializeFinalResult(toolErrorResult(error));
		}
		let finalResult;
		try {
			finalResult = this.materializeFinalResult(this.applyFinalContent(exec, materializedResult));
		} catch (error) {
			finalResult = this.materializeFinalResult(toolErrorResult(error));
		}
		this.notifyResult(exec, finalResult);
		return finalResult;
	}
	/** Apply the snapshotted tool-owned content transform without exposing other result fields. */
	applyFinalContent(exec, result) {
		const finalizeContent = this.contentFinalizers.get(exec);
		if (finalizeContent === void 0) return result;
		const content = finalizeContent(exec, result);
		return content === void 0 ? result : {
			...result,
			content
		};
	}
	/** Notify observers without exposing a mutation or error channel into the outcome. */
	notifyResult(exec, result) {
		Object.freeze(exec);
		const { name: toolName, callId } = exec;
		const reportFailure = (error) => {
			this.ctx.logger.warn(`tool "${toolName}" (${callId}): tools/result observer failed: ${errorMessage(error)}`);
		};
		const callbacks = this.ctx.events.dispatch("emit", [
			scopeTarget(this.tools, exec.agent),
			"tools/result",
			exec,
			result
		]);
		for (const callback of callbacks) try {
			const returned = callback(exec, result);
			Promise.resolve(returned).catch(reportFailure);
		} catch (error) {
			reportFailure(error);
		}
	}
	/**
	* Resolve an `ask` decision to allow/deny through the approval seam. The
	* seam is consumed opportunistically with `ctx.get('approval')` — a
	* deployment that composes no ApprovalService keeps the historical degrade
	* to deny, and an unmount mid-session degrades the same way on the next ask.
	* An agent-less execution also degrades: without an agent there is no
	* session to audit to and no UI to route to. Otherwise the outcome maps
	* one-to-one — `allowed-once` proceeds; the three non-grants deny with
	* distinct reasons so the model can tell a human "no" from an absent
	* approval channel. Every denial carries `ApprovalError` with
	* `APPROVAL_REJECTED`, `APPROVAL_CANCELLED`, or `APPROVAL_UNAVAILABLE`.
	*/
	async serviceAsk(exec, ask) {
		const approval = this.ctx.get("approval");
		if (approval === void 0) return {
			decision: approvalDenial(ask.reason ?? `tool "${exec.name}" requires approval (not yet supported)`, APPROVAL_UNAVAILABLE),
			approvalCancelled: false
		};
		if (exec.agent === void 0) return {
			decision: approvalDenial(`tool "${exec.name}" requires approval, but the call has no agent to route it through`, APPROVAL_UNAVAILABLE),
			approvalCancelled: false
		};
		const outcome = await approval.request({
			agent: exec.agent,
			toolName: exec.name,
			callId: exec.callId,
			...ask.reason !== void 0 ? { reason: ask.reason } : {},
			...ask.displayReason !== void 0 ? { displayReason: ask.displayReason } : {},
			signal: exec.signal
		});
		switch (outcome) {
			case "allowed-once": return {
				decision: { kind: "allow" },
				approvalCancelled: false
			};
			case "rejected": return {
				decision: approvalDenial(`the user rejected tool "${exec.name}"`, APPROVAL_REJECTED),
				approvalCancelled: false
			};
			case "cancelled": return {
				decision: approvalDenial(`approval for tool "${exec.name}" was cancelled`, APPROVAL_CANCELLED),
				approvalCancelled: true
			};
			case "unavailable": return {
				decision: approvalDenial(`tool "${exec.name}" requires approval, but no approval channel is available`, APPROVAL_UNAVAILABLE),
				approvalCancelled: false
			};
			default: return assertNever(outcome, "ApprovalOutcome");
		}
	}
	/**
	* Run the `tools/post-execute` waterfall over a dispatched `result` and apply
	* its {@link PostToolDecision}: `accept` keeps the call successful (replacing
	* `content` when given), `block` turns it into an `isError` whose content is
	* the corrective `feedback`. Either decision may attach `additionalContexts`,
	* which are ferried on the returned result for the loop's active-batch FIFO.
	* Context deferred by the tool body survives an accepted result but is
	* discarded when the outer call is blocked; a block exposes only context the
	* blocking decision explicitly supplied.
	* Runs inside `execute`'s outer try/catch (a throwing listener → isError).
	*/
	async postExecute(exec, result) {
		const decision = await this.ctx.waterfall(scopeTarget(this.tools, exec.agent), "tools/post-execute", exec, result, () => Promise.resolve({ kind: "accept" }));
		const decisionContexts = decision.additionalContexts ?? [];
		if (decision.kind === "block") {
			const message = failureMessageFromContent(decision.feedback);
			return this.markCanonical(exec, {
				content: decision.feedback,
				isError: true,
				error: {
					message,
					...decision.info === void 0 ? {} : { info: decision.info }
				},
				...decisionContexts.length > 0 ? { additionalContexts: decisionContexts } : {}
			});
		}
		if (Object.hasOwn(decision, "content") && Object.hasOwn(decision, "value")) throw new TypeError("tools/post-execute accept decision cannot replace both value and content");
		const additionalContexts = [...result.additionalContexts ?? [], ...decisionContexts];
		if (Object.hasOwn(decision, "value")) {
			if (result.isError) throw new TypeError("tools/post-execute cannot replace the value of a failed result");
			const replaced = this.createSuccessResult(exec, this.dispatchedDefinition(exec), decision.value);
			return this.markCanonical(exec, {
				...replaced,
				...additionalContexts.length > 0 ? { additionalContexts } : {}
			});
		}
		return this.markCanonical(exec, {
			...result,
			...decision.content !== void 0 ? { content: decision.content } : {},
			...additionalContexts.length > 0 ? { additionalContexts } : {}
		});
	}
	/** Registry-normalized results and the exact dispatch that validated each value. */
	canonicalResults = /* @__PURE__ */ new WeakMap();
	/** Mark one registry-normalized result as canonical only for its owning dispatch. */
	markCanonical(exec, result) {
		this.canonicalResults.set(result, exec.token);
		return result;
	}
	/** Snapshot, validate, render, and optionally project one successful body value. */
	createSuccessResult(exec, tool, candidate) {
		const detached = snapshotToolValue(tool.name, candidate);
		const violations = validateJsonSchemaValue(tool.output.schema, detached, "value");
		if (violations.length > 0) throw new ToolOutputError(tool.name, violations);
		const value = deepFreeze(detached);
		let rendered;
		try {
			rendered = tool.output.render(exec.arguments, value);
		} catch (error) {
			throw projectionError(tool.name, "render", error);
		}
		const content = snapshotProjection(tool.name, "render", rendered);
		let meta;
		if (tool.output.presentationMeta !== void 0) {
			let projected;
			try {
				projected = tool.output.presentationMeta(exec.arguments, value);
			} catch (error) {
				throw projectionError(tool.name, "presentationMeta", error);
			}
			meta = snapshotProjection(tool.name, "presentationMeta", projected);
		}
		const concludesTurn = this.concludingExecutions.has(exec);
		return this.markCanonical(exec, this.materializeFinalResult({
			isError: false,
			value,
			content,
			...meta !== void 0 ? { meta } : {},
			...concludesTurn ? { concludesTurn: true } : {}
		}));
	}
	/** Normalize an around-dispatch wrapper's authored result through the owning output contract. */
	normalizeDispatchResult(exec, result) {
		if (this.canonicalResults.get(result) === exec.token) return result;
		if (result.isError) return this.markCanonical(exec, {
			isError: true,
			error: result.error,
			content: result.content,
			...result.meta !== void 0 ? { meta: result.meta } : {},
			...result.additionalContexts !== void 0 ? { additionalContexts: result.additionalContexts } : {}
		});
		const normalized = this.createSuccessResult(exec, this.dispatchedDefinition(exec), result.value);
		return this.markCanonical(exec, {
			...normalized,
			...result.additionalContexts !== void 0 ? { additionalContexts: result.additionalContexts } : {}
		});
	}
	/** Materialize the authoritative commit outcome once, immediately before `tools/result`. */
	materializeFinalResult(result) {
		const presentation = {
			content: result.content,
			...result.meta !== void 0 ? { meta: result.meta } : {},
			...result.additionalContexts !== void 0 ? { additionalContexts: result.additionalContexts } : {}
		};
		if (result.isError) return materializePresentation({
			isError: true,
			error: result.error,
			...presentation
		});
		return deepFreeze({
			...materializePresentation({
				isError: false,
				...presentation,
				...result.concludesTurn === true ? { concludesTurn: true } : {}
			}),
			value: result.value
		});
	}
};
/** Convert one projector exception into the canonical invalid-output failure. */
function projectionError(toolName, projector, error) {
	return new ToolOutputError(toolName, [`output.${projector} failed: ${errorMessage(error)}`]);
}
/** Snapshot one projector result before later durable-result materialization. */
function snapshotProjection(toolName, projector, candidate) {
	try {
		const detached = snapshotJsonValue(candidate);
		if (detached === void 0) throw new ToolOutputError(toolName, [`output.${projector} returned non-lossless JSON`]);
		return detached;
	} catch (error) {
		if (error instanceof ToolOutputError) throw error;
		throw projectionError(toolName, projector, error);
	}
}
/** Snapshot one body or policy value into the canonical invalid-output failure class. */
function snapshotToolValue(toolName, candidate) {
	try {
		const detached = snapshotJsonValue(candidate);
		if (detached === void 0) throw new ToolOutputError(toolName, ["value is not lossless JSON"]);
		return detached;
	} catch (error) {
		if (error instanceof ToolOutputError) throw error;
		throw new ToolOutputError(toolName, [`value snapshot failed: ${errorMessage(error)}`]);
	}
}
/** Derive one failure message from policy feedback without changing its rendered blocks. */
function failureMessageFromContent(content) {
	const text = content.map((block) => block.type === "text" ? block.text : `[${block.type} content]`).join("\n");
	return text.length > 0 ? text : "tool result blocked by post-execute policy";
}
/** Snapshot and freeze one durable tool-result projection or reject lossy data. */
function materializePresentation(candidate) {
	const detached = snapshotJsonValue(candidate);
	if (detached === void 0) throw new TypeError("tool result must be losslessly JSON-serializable");
	return deepFreeze(detached);
}
/** Structured `{ name, code }` for a thrown HarnessError, else undefined. */
function errorInfo(error) {
	try {
		return error instanceof HarnessError ? {
			name: error.name,
			code: error.code
		} : void 0;
	} catch {
		return;
	}
}
/** Materialize a non-granting approval outcome as a denial with routable `ApprovalError` identity. */
function approvalDenial(reason, code) {
	return {
		kind: "deny",
		reason,
		info: {
			name: APPROVAL_ERROR_NAME,
			code
		}
	};
}
/** Whether a value thrown after cancellation is that cancellation and carries no identity of its own. */
function isUnclassifiedCancellation(error, signal) {
	if (errorInfo(error) !== void 0) return false;
	try {
		return error === signal.reason || error instanceof Error && error.name === "AbortError";
	} catch {
		return false;
	}
}
/**
* Result for a recognized cancellation: the thrown message, or the canonical
* abort message when the thrown value is an object without a string `message`,
* such as an `AgentCancelCause` signal reason.
*/
function cancellationErrorResult(error, bodyInvoked) {
	if (isMessagelessObject(error)) return bodyInvoked ? toolAbortedResult() : toolAbortedBeforeDispatchResult();
	return toolErrorResult(error, {
		name: "AbortError",
		code: bodyInvoked ? TOOL_ABORTED : TOOL_ABORTED_BEFORE_DISPATCH
	});
}
/** Whether a thrown value is a non-Error object without a string `message`; its own `toString` is not consulted. */
function isMessagelessObject(error) {
	try {
		return typeof error === "object" && error !== null && !(error instanceof Error) && !("message" in error && typeof error.message === "string");
	} catch {
		return false;
	}
}
/** Mint a same-process correlation token whose identity is its value. */
function createExecutionToken() {
	return Symbol("dsh.tool.execution");
}
function toolErrorResult(error, info = errorInfo(error)) {
	const message = errorMessage(error);
	return {
		content: [{
			type: "text",
			text: `Error: ${message}`
		}],
		isError: true,
		error: {
			message,
			...info ? { info } : {}
		}
	};
}
/** Read live abort state across an await without treating it as synchronously immutable. */
function isAborted(signal) {
	return signal.aborted;
}
/**
* Fuse caller and wrapper cancellation without nesting `AbortSignal.any`.
* Keeping the relay dispatch-scoped also removes listeners when work settles.
*/
function fuseToolSignals(caller, wrapper) {
	if (caller === wrapper) return {
		signal: caller,
		dispose() {}
	};
	const controller = new AbortController();
	let listening = false;
	const dispose = () => {
		if (!listening) return;
		listening = false;
		caller.removeEventListener("abort", abortFromCaller);
		wrapper.removeEventListener("abort", abortFromWrapper);
	};
	const abortFrom = (source) => {
		const reason = source.reason;
		controller.abort(reason);
		dispose();
	};
	const abortFromCaller = () => {
		abortFrom(caller);
	};
	const abortFromWrapper = () => {
		abortFrom(wrapper);
	};
	if (wrapper.aborted) abortFromWrapper();
	else if (caller.aborted) abortFromCaller();
	else {
		listening = true;
		caller.addEventListener("abort", abortFromCaller, { once: true });
		wrapper.addEventListener("abort", abortFromWrapper, { once: true });
	}
	return {
		signal: controller.signal,
		dispose
	};
}
/** Canonical result when cancellation supersedes success after body invocation. */
function toolAbortedResult(prior) {
	const additionalContexts = prior?.additionalContexts ?? [];
	return {
		content: [{
			type: "text",
			text: "Error: tool call aborted"
		}],
		isError: true,
		error: {
			message: "tool call aborted",
			info: {
				name: "AbortError",
				code: TOOL_ABORTED
			}
		},
		...additionalContexts.length > 0 ? { additionalContexts } : {}
	};
}
/** Canonical result when cancellation prevents tool body invocation. */
function toolAbortedBeforeDispatchResult(prior) {
	const additionalContexts = prior?.additionalContexts ?? [];
	return {
		content: [{
			type: "text",
			text: "Error: tool call aborted before dispatch"
		}],
		isError: true,
		error: {
			message: "tool call aborted before dispatch",
			info: {
				name: "AbortError",
				code: TOOL_ABORTED_BEFORE_DISPATCH
			}
		},
		...additionalContexts.length > 0 ? { additionalContexts } : {}
	};
}
//#endregion
export { validateJsonSchemaValue as A, ToolOutputError as C, isJsonSchemaRecord as D, assertSupportedJsonSchema as E, ToolRegistryUnavailableError as M, isPlainJsonArray as O, ToolNotFoundError as S, assertObjectJsonSchema as T, RUN_CODE_NAME as _, DEFAULT_MAX_PARALLEL_TOOL_CALLS as a, ToolCompositionError as b, assertToolDefinition as c, listToolCandidates as d, mergeToolCandidate as f, HostUnsupportedError as g, HostUnavailableError as h, ToolStep as i, ToolBatchExecutionError as j, isPlainJsonRecord as k, collectToolCandidates as l, resolveToolList as m, AgentToolRegistry as n, executeToolBatch as o, resolveToolCandidate as p, NativeToolRegistry as r, ToolEntries as s, ToolExecutionPipeline as t, findToolCandidate as u, TOOL_ABORTED as v, JsonSchemaError as w, ToolContextUnavailableError as x, TOOL_ABORTED_BEFORE_DISPATCH as y };
