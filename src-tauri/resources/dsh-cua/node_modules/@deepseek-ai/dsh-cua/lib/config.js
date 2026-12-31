import Schema from "@deepseek-ai/schemastery";
import NodePtcRuntime from "@deepseek-ai/dsh-ptc-runtime-node";
import { PtcToolRegistry } from "@deepseek-ai/dsh-tool-registry-ptc";
//#region lib/types/config.js
/** Schemastery fields for platform-specific native CUA configuration. */
const runtimeFields = {
	...NodePtcRuntime.Config.dict,
	executionMode: Schema.never().hidden(),
	scriptPersistence: Schema.never().hidden(),
	disableNodeApi: Schema.never().hidden()
};
/** Validate CUA program limits with the shared Node runtime and PTC registry defaults. */
const CuaStandaloneRunCodeConfig = Schema.object({
	runtime: Schema.object(runtimeFields).default({}),
	executor: PtcToolRegistry.Config.default({})
});
/** Validate an explicit screenshot target; omission resolves the target from the Agent's model route. */
const CuaScreenshotTargetConfig = Schema.object({
	longEdge: Schema.number().step(1).min(1).max(16384).required(),
	maxBytes: Schema.number().step(1).min(1024).required()
});
/** Shared configuration fields extended by native platform providers. */
const CuaConfigFields = {
	blockSystemInput: Schema.boolean(),
	requireSystemInputApproval: Schema.boolean().default(true),
	approvalTimeoutMs: Schema.union([Schema.number().step(1).min(1).max(2 ** 31 - 1), Schema.const(false)]).default(3e4),
	agentPreset: Schema.union([Schema.string().min(1), Schema.const(false)]).default("ptc"),
	offerSkill: Schema.boolean().default(true),
	standaloneRunCode: CuaStandaloneRunCodeConfig.default({}),
	screenshotTarget: Schema.union([CuaScreenshotTargetConfig, Schema.const(void 0)]),
	allowedApps: Schema.array(Schema.object({
		id: Schema.string().pattern(/^[a-f0-9]{64}$/).required(),
		name: Schema.string().required(),
		executablePath: Schema.string().min(1),
		iconPath: Schema.string().min(1)
	})).default([]),
	helperPath: Schema.string(),
	buildTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3e5),
	timeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3e4),
	connectTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5e3),
	screenshotTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(5e3),
	axTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3e3),
	maxAppMatches: Schema.number().step(1).min(1).max(1e3).default(20),
	maxClipboardBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
	pasteReadTimeoutMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(1e3),
	maxRequestBytes: Schema.number().step(1).min(1024).default(1024 * 1024),
	dragDurationMs: Schema.number().step(1).min(1).max(5e3).default(400),
	maxClickHoldMs: Schema.number().step(1).min(0).max(2 ** 31 - 1).default(5e3),
	dragSteps: Schema.number().step(1).min(1).max(240).default(20),
	maxResponseBytes: Schema.number().step(1).min(1024).default(32 * 1024 * 1024),
	textEventIntervalMs: Schema.number().min(0).max(1e3).default(.25),
	graceMs: Schema.number().step(1).min(1).max(2 ** 31 - 1).default(3e3),
	maxElements: Schema.number().step(1).min(1).max(1e4).default(2e3),
	maxDepth: Schema.number().step(1).min(1).max(100).default(25)
};
//#endregion
export { CuaConfigFields, CuaScreenshotTargetConfig, CuaStandaloneRunCodeConfig };
