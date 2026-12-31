import z from "@deepseek-ai/schemastery";
import { NativeToolRegistry } from "@deepseek-ai/dsh-tools/pipeline";
//#region lib/types/index.js
/** Cordis plugin name. */
const name = "native-tool-registry";
/** Tool registration and scoped dispatch. */
const inject = ["tools"];
/** Preserve the distinction between an omitted list and an empty one. */
const Config = z.object({ allow: z.union([z.array(z.string().min(1).required()), z.const(void 0)]) });
/**
* Install a native root that filters the live registrations of each Agent, including its own.
* The root keeps the registrations it received after unloading, so accepted batches settle their calls.
* @param ctx - context owning the root selection and its lifetime.
* @param config - optional list of tool names to admit.
*/
function apply(ctx, config) {
	const root = new NativeToolRegistry();
	if (config?.allow === void 0) {
		ctx.tools.setRoot(root);
		return;
	}
	const allowed = new Set(config.allow);
	ctx.tools.setRoot({
		register: root.register.bind(root),
		include: root.include.bind(root),
		get: (name, scope) => allowed.has(name) ? root.get(name, scope) : void 0,
		getAll: (scope) => root.getAll(scope).filter((tool) => allowed.has(tool.name))
	});
}
//#endregion
export { Config, NativeToolRegistry, apply, inject, name };
