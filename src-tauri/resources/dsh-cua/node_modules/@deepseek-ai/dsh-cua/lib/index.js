import { extname, join } from "node:path";
import { Buffer as Buffer$1 } from "node:buffer";
import { tmpdir } from "node:os";
import { withFileLock } from "@deepseek-ai/dsh-atomic-write";
import Schema from "@deepseek-ai/schemastery";
import { admitEncodedImages, longEdgeDimensions } from "@deepseek-ai/dsh-attachment";
import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { HarnessError } from "@deepseek-ai/dsh-error";
import { UserQuestionError } from "@deepseek-ai/dsh-user-questions";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { emitAgentEvent } from "@deepseek-ai/dsh-agent";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { RUN_CODE_NAME, ToolArgsError, ToolContextUnavailableError } from "@deepseek-ai/dsh-tools";
import { realpath } from "node:fs/promises";
import { defineDomain } from "@deepseek-ai/dsh-storage-domain";
import { resolvePersistentExecution } from "@deepseek-ai/dsh-ptc-runtime-node/configuration";
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { isDeepStrictEqual } from "node:util";
import NodePtcRuntime from "@deepseek-ai/dsh-ptc-runtime-node";
import { PtcToolRegistry } from "@deepseek-ai/dsh-tool-registry-ptc";
import { createScope } from "@deepseek-ai/dsh-scope";
import { brandString } from "@deepseek-ai/dsh-brand";
//#region lib/types/native-client.js
/** Agent-scoped JSONL requests over a connection to the shared native helper. */
const Reply = z.union([z.object({
	id: z.string(),
	result: z.json()
}).strict(), z.object({
	id: z.string(),
	error: z.object({
		code: z.string().min(1),
		message: z.string()
	}).strict()
}).strict()]);
const screenshotPrefix = "[cua-screenshot] ";
const ScreenshotDiagnostic = z.object({
	requestId: z.string(),
	stage: z.string(),
	elapsedMs: z.number().nonnegative(),
	errorCode: z.string().optional()
});
const Prepare = z.object({
	type: z.literal("prepare"),
	requestId: z.string(),
	wait: z.boolean(),
	pointer: z.object({
		x: z.number(),
		y: z.number(),
		gesture: z.discriminatedUnion("kind", [
			z.object({ kind: z.literal("move") }).strict(),
			z.object({
				kind: z.literal("click"),
				count: z.number().int().positive(),
				holdMs: z.number().nonnegative()
			}).strict(),
			z.object({
				kind: z.literal("drag"),
				toX: z.number(),
				toY: z.number(),
				durationMs: z.number().nonnegative()
			}).strict()
		])
	}).strict().optional()
}).strict();
const WireReply = z.union([
	Reply,
	ScreenshotDiagnostic.extend({ type: z.literal("diagnostic") }),
	Prepare
]);
/**
* Native refusal, transport failure, or host-side CUA refusal with a stable machine-readable code.
* The helper supplies its own codes, such as `APP_ACCESS_DENIED` or `STALE_SNAPSHOT`, so consumers
* tolerate unknown codes; the host adds `NATIVE_*` transport codes, application-access codes,
* and `MODEL_DOES_NOT_SUPPORT_IMAGES` for a screenshot requested by a model without image input.
*/
var NativeError = class extends HarnessError {
	/**
	* @param code - Native error code or a host-owned code.
	* @param message - Actionable diagnostic, without its code prefix.
	* @param options - Original failure when available.
	*/
	constructor(code, message, options) {
		super(`${code}: ${message}`, code, options);
		this.name = "NativeError";
	}
};
function connectionFailure(code, message, cause) {
	return cause instanceof NativeError ? cause : new NativeError(code, message, { cause });
}
/** Preserve the original failure together with any distinct cleanup failure. */
function combineFailures(original, cleanup) {
	if (original === cleanup) return original;
	if (original instanceof AggregateError && original.errors.includes(cleanup)) return original;
	if (cleanup instanceof AggregateError && cleanup.errors.includes(original)) return cleanup;
	return new AggregateError([original, cleanup], `Native operation and cleanup failed.\nOperation: ${String(original)}\nCleanup: ${String(cleanup)}`, { cause: original });
}
/** One Agent owns this connection and its native handles; other Agents use independent connections. */
var NativeClient = class {
	reportDiagnostic;
	handle;
	config;
	chunks = [];
	bufferedBytes = 0;
	failure;
	disposal;
	finishedDisposal = false;
	transportClosed;
	cleanups = /* @__PURE__ */ new Set();
	failureListeners = /* @__PURE__ */ new Set();
	diagnostics = [];
	diagnosticBytes = 0;
	discardedDiagnostics = false;
	active;
	/**
	* @param owner - Managed subprocess provider.
	* @param config - Executable, transport bounds and deadlines.
	* @param createChannel - Platform-owned connection and process lifecycle.
	* @param reportDiagnostic - Optional Host diagnostic sink; never receives captured content.
	*/
	constructor(owner, config, createChannel, reportDiagnostic) {
		this.reportDiagnostic = reportDiagnostic;
		this.config = config;
		this.handle = createChannel(owner, config);
		this.handle.stdout.on("data", (chunk) => {
			this.receive(chunk);
		});
		this.handle.stdout.on("error", (error) => {
			this.fail(connectionFailure("NATIVE_IO", `Native connection failed: ${error.message}`, error));
		});
		this.handle.stdout.on("end", () => {
			this.fail(new NativeError("NATIVE_EOF", "Native connection ended; acquire fresh application handles"));
		});
		this.handle.stdout.on("close", () => {
			this.fail(new NativeError("NATIVE_EOF", "Native connection closed; acquire fresh application handles"));
		});
		this.handle.stdin.on("error", (error) => {
			this.fail(connectionFailure("NATIVE_IO", "Writing native requests failed", error));
		});
		this.handle.done.then(() => {
			this.fail(new NativeError("NATIVE_EXITED", "Native connection closed; acquire fresh application handles"));
		}, (error) => {
			this.fail(connectionFailure("NATIVE_EXITED", "Native connection failed", error));
		});
	}
	/**
	* Send one operation after any active native cleanup acknowledges completion.
	* Native refusals preserve this connection; transport failures invalidate its handles.
	* @param method - Helper operation name.
	* @param params - JSON operation parameters.
	* @param signal - Cancellation stops this request; the connection survives when native cleanup acknowledges it.
	* @param callId - Logged tool invocation ID, when this request belongs to a tool execution.
	* @param observePrepare - Optional observer of the `prepare` frame of this request. The helper sends that frame only
	*   to a request that passes an observer.
	* @returns The validated helper result, after failure cleanup when needed.
	*/
	async request(method, params, signal, callId, observePrepare) {
		while (!signal.aborted && this.active?.kind === "cleanup") await this.active.outcome;
		if (signal.aborted) throw new NativeError("NATIVE_CANCELLED", "Operation was cancelled before dispatch");
		if (this.disposed) {
			await this.dispose();
			throw new NativeError("NATIVE_CLOSED", "Helper is closed; acquire fresh application handles", { cause: this.failure });
		}
		return this.send("request", method, params, signal, callId, observePrepare);
	}
	async send(kind, method, params, signal, callId, observePrepare) {
		this.throwIfFailed();
		if (this.active) throw new NativeError("NATIVE_BUSY", "Await native operations sequentially");
		const id = callId ?? randomUUID();
		const capture = method === "screenshot";
		this.diagnostics = [];
		this.diagnosticBytes = 0;
		this.discardedDiagnostics = false;
		const started = performance.now();
		let interruption;
		let cancellationTimer;
		const frame = `${JSON.stringify({
			id,
			method,
			params,
			...observePrepare ? { prepare: true } : {}
		})}\n`;
		if (Buffer.byteLength(frame) > this.config.maxRequestBytes) {
			const error = new NativeError("NATIVE_REQUEST_LIMIT", "Request exceeded the configured byte limit before dispatch");
			if (kind === "cleanup") this.fail(error);
			throw error;
		}
		const outcome = Promise.withResolvers();
		const interrupt = (error) => {
			if (interruption || this.active?.id !== id) return;
			if (kind === "cleanup") {
				this.fail(error);
				return;
			}
			interruption = error;
			cancellationTimer = setTimeout(() => {
				this.fail(new NativeError("NATIVE_CLEANUP", "Native operation did not acknowledge cancellation and may have taken effect. Acquire fresh application handles and inspect the desktop before repeating input", { cause: error }));
			}, this.config.graceMs);
			this.control({
				type: "cancel",
				id
			}, "cancellation");
		};
		const abort = () => {
			interrupt(new NativeError("NATIVE_CANCELLED", "Operation cancelled; inspect fresh state before retrying input"));
		};
		this.active = {
			kind,
			id,
			outcome: outcome.promise,
			resolve: outcome.resolve,
			reject: outcome.reject,
			...kind === "request" ? { cancel: abort } : {},
			...observePrepare ? { observePrepare } : {}
		};
		signal.addEventListener("abort", abort, { once: true });
		const timeoutMs = capture ? Math.min(this.config.timeoutMs, this.config.screenshotTimeoutMs) : this.config.timeoutMs;
		const timer = setTimeout(() => {
			interrupt(new NativeError("NATIVE_TIMEOUT", `Operation exceeded ${timeoutMs}ms`));
		}, timeoutMs);
		let diagnostics = "";
		try {
			try {
				try {
					this.handle.stdin.write(frame, (error) => {
						if (error) this.fail(connectionFailure("NATIVE_IO", "Writing a helper request failed", error));
					});
					if (capture) this.diagnostic(screenshotPrefix + JSON.stringify({
						requestId: id,
						stage: "host.dispatch",
						elapsedMs: 0
					}));
				} catch (error) {
					this.fail(connectionFailure("NATIVE_IO", "Writing a helper request failed", error));
				}
				const result = await outcome.promise;
				this.throwIfFailed();
				if (interruption) throw interruption;
				if (capture) this.diagnostic(screenshotPrefix + JSON.stringify({
					requestId: id,
					stage: "host.reply",
					elapsedMs: performance.now() - started
				}));
				return result;
			} finally {
				clearTimeout(timer);
				clearTimeout(cancellationTimer);
				signal.removeEventListener("abort", abort);
				if (capture) diagnostics = this.screenshotDiagnostics();
			}
		} catch (error) {
			const failure = interruption && !this.failure ? interruption : error;
			if (capture && diagnostics) failure.message += `\nScreenshot diagnostics:\n${diagnostics}`;
			if (kind === "cleanup") {
				this.fail(connectionFailure("NATIVE_CLEANUP", "Native resource cleanup failed; acquire fresh application handles", failure));
				return await this.rejectAfterCleanup(failure, this.waitForTransportClose());
			}
			if (this.disposed) return await this.rejectAfterCleanup(failure, this.dispose());
			throw failure;
		} finally {
			if (capture) {
				if (diagnostics) this.diagnostic(diagnostics);
				this.diagnostic(screenshotPrefix + JSON.stringify({
					requestId: id,
					stage: "host.settled",
					elapsedMs: performance.now() - started
				}));
			}
		}
	}
	/**
	* Dispatch cleanup after any active request acknowledges completion or cancellation.
	* Available during graceful disposal. A refusal or timeout invalidates the connection; cleanup
	* awaits its closure before rejecting. Distinct operation and close failures are aggregated.
	* @param method - Host-only helper cleanup operation.
	* @param params - Resources owned by the enclosing execution.
	* @returns The native cleanup acknowledgement, bounded by the connection's request deadline.
	*/
	async requestCleanup(method, params) {
		try {
			while (this.active) await this.active.outcome.catch(() => void 0);
			return await this.send("cleanup", method, params, new AbortController().signal);
		} catch (error) {
			this.fail(connectionFailure("NATIVE_CLEANUP", "Native resource cleanup failed; acquire fresh application handles", error));
			return this.rejectAfterCleanup(error, this.waitForTransportClose());
		}
	}
	/** Await owned cleanup while retaining the operation's original failure. */
	async rejectAfterCleanup(original, cleanup) {
		try {
			await cleanup;
		} catch (error) {
			throw combineFailures(original, error);
		}
		throw original;
	}
	/**
	* Register resource cleanup before graceful connection closure.
	* @param cleanup Stops resource admission and releases native state through requestCleanup.
	* canRequest is false after forced closure; then perform local cleanup only. A true value
	* does not guarantee that the transport survives the callback. Never call request or dispose here.
	* @returns Removal after the resource's normal cleanup settles; an admitted callback remains awaited.
	* @throws NativeError when the connection has failed or disposal has begun.
	*/
	registerCleanup(cleanup) {
		if (this.disposed) throw new NativeError("NATIVE_CLOSED", "Cannot register cleanup on a closing helper", { cause: this.failure });
		this.cleanups.add(cleanup);
		return () => {
			this.cleanups.delete(cleanup);
		};
	}
	screenshotDiagnostics() {
		const records = [...this.diagnostics];
		if (this.discardedDiagnostics) records.unshift("[Earlier screenshot diagnostic records were discarded from the bounded diagnostic buffer.]");
		return records.join("\n");
	}
	retainDiagnostic(value) {
		if (value.requestId !== this.active?.id) return;
		const line = screenshotPrefix + JSON.stringify(ScreenshotDiagnostic.parse(value));
		this.diagnostics.push(line);
		this.diagnosticBytes += Buffer.byteLength(line);
		while (this.diagnosticBytes > 8192) {
			const discarded = this.diagnostics.shift();
			assert(discarded !== void 0, "Diagnostic bytes must belong to retained records");
			this.diagnosticBytes -= Buffer.byteLength(discarded);
			this.discardedDiagnostics = true;
		}
	}
	diagnostic(message) {
		try {
			this.reportDiagnostic?.(message);
		} catch (error) {}
	}
	/** Whether this connection rejects new operations because it failed or is closing. */
	get disposed() {
		return this.failure !== void 0 || this.disposal !== void 0;
	}
	/** Whether disposal has settled, including registered resource cleanup and any close failure. */
	get cleanupSettled() {
		return this.finishedDisposal;
	}
	/**
	* Observe this connection entering a failed or invalidated state.
	* @param listener - Called once when the connection fails or is invalidated.
	* @returns Disposer removing the listener.
	*/
	onFailed(listener) {
		this.failureListeners.add(listener);
		return () => {
			this.failureListeners.delete(listener);
		};
	}
	/** Invalidate this Agent's handles and close its connection; await dispose for native cleanup. */
	invalidate() {
		this.fail(new NativeError("NATIVE_DISPOSED", "Helper disposed"));
	}
	/** Stop new operations, settle registered resources, and await connection closure even when cleanup fails. */
	dispose() {
		return this.disposal ??= Promise.resolve().then(async () => {
			this.active?.cancel?.();
			const results = await Promise.allSettled([...this.cleanups].map((cleanup) => Promise.resolve().then(() => cleanup(this.failure === void 0))));
			this.cleanups.clear();
			const errors = /* @__PURE__ */ new Set();
			for (const result of results) if (result.status === "rejected") errors.add(result.reason);
			try {
				this.invalidate();
				await this.waitForTransportClose();
			} catch (error) {
				errors.add(error);
			}
			if (errors.size > 0) throw [...errors].reduce(combineFailures);
		}).finally(() => {
			this.finishedDisposal = true;
		});
	}
	/** Join transport closure without invoking resource callbacks or waiting on their disposal. */
	waitForTransportClose() {
		return this.transportClosed ??= Promise.resolve().then(() => this.handle.waitForClose()).finally(() => {
			this.handle.stdout.destroy();
			this.handle.stdin.destroy();
		});
	}
	/** Reject execution after an asynchronous transport callback invalidates the connection. */
	throwIfFailed() {
		if (this.failure !== void 0) throw this.failure;
	}
	fail(error) {
		if (this.failure) return;
		this.failure = error;
		this.chunks.length = 0;
		this.bufferedBytes = 0;
		this.active?.reject(error);
		this.active = void 0;
		this.handle.close();
		const listeners = [...this.failureListeners];
		this.failureListeners.clear();
		for (const listener of listeners) try {
			listener();
		} catch (error) {
			this.diagnostic(`Native failure listener failed: ${String(error)}`);
		}
	}
	receive(chunk) {
		let offset = 0;
		while (offset < chunk.length && !this.failure) {
			const newline = chunk.indexOf(10, offset);
			const end = newline < 0 ? chunk.length : newline + 1;
			const piece = chunk.subarray(offset, end);
			if (this.bufferedBytes + piece.length > this.config.maxResponseBytes) {
				this.fail(new NativeError("NATIVE_RESPONSE_LIMIT", "Helper response exceeded the configured byte limit"));
				return;
			}
			this.chunks.push(piece);
			this.bufferedBytes += piece.length;
			if (newline >= 0) this.receiveFrame();
			offset = end;
		}
	}
	/** Write a control frame for the active request; a failed write invalidates the connection. */
	control(frame, action) {
		try {
			this.handle.stdin.write(`${JSON.stringify(frame)}\n`, (failure) => {
				if (failure) this.fail(connectionFailure("NATIVE_IO", `Sending native ${action} failed`, failure));
			});
		} catch (failure) {
			this.fail(connectionFailure("NATIVE_IO", `Sending native ${action} failed`, failure));
		}
	}
	/**
	* Hand a `prepare` frame to the observer of its request. When the helper waits, tell it to dispatch once the observer
	* settles, unless the request has settled by then.
	*/
	prepare(frame) {
		const active = this.active;
		if (!active?.observePrepare || frame.requestId !== active.id) throw new NativeError("NATIVE_PROTOCOL", "Helper prepare frame has no matching request");
		const observed = active.observePrepare(frame.pointer ? { pointer: frame.pointer } : {});
		if (!frame.wait) return;
		observed.then(() => {
			if (this.active === active) this.control({
				type: "dispatch",
				id: active.id
			}, "dispatch");
		});
	}
	receiveFrame() {
		try {
			const frame = Buffer.concat(this.chunks, this.bufferedBytes);
			const line = new TextDecoder("utf-8", { fatal: true }).decode(frame.subarray(0, frame.length - 1));
			const reply = WireReply.parse(JSON.parse(line));
			this.chunks.length = 0;
			this.bufferedBytes = 0;
			if ("type" in reply) {
				if (reply.type === "diagnostic") this.retainDiagnostic(reply);
				else this.prepare(reply);
				return;
			}
			const active = this.active;
			if (!active || reply.id !== active.id) throw new Error("Helper reply has no matching request");
			this.active = void 0;
			if ("error" in reply) {
				const error = new NativeError(reply.error.code, reply.error.message);
				if (active.kind === "cleanup" || reply.error.code === "NATIVE_RESPONSE_LIMIT") this.fail(error);
				active.reject(error);
			} else active.resolve(reply.result);
		} catch (error) {
			this.fail(new NativeError("NATIVE_PROTOCOL", "Helper returned an invalid response; acquire fresh application handles", { cause: error }));
		}
	}
};
//#endregion
//#region lib/types/locales.js
/** Locale-owned application-access approval messages. */
/** English application-access messages. */
const en = {
	question: "Allow agent to control this application via computer use?",
	detail: "Once allowed, the agent can view and operate this app. You can manage app permissions anytime in plugin settings.",
	sessionDetail: "Once allowed, the agent can view and operate this app for this session.",
	approve: "Allow for this session"
};
/** Chinese application-access messages. */
const zh = {
	question: "允许智能体自动操作此应用吗？",
	detail: "允许后，智能体将能够查看并操作此应用。你可随时在插件设置中管理应用权限。",
	sessionDetail: "允许后，智能体将能在本会话内查看并操作此应用。",
	approve: "本会话允许"
};
/** Japanese application-access messages. */
const ja = {
	question: "エージェントが Computer Use でこのアプリを操作することを許可しますか？",
	detail: "許可すると、エージェントはこのアプリの内容を確認して操作できます。アプリの権限はプラグイン設定からいつでも管理できます。",
	sessionDetail: "許可すると、エージェントはこのセッション中にこのアプリの内容を確認して操作できます。",
	approve: "このセッションで許可"
};
/** Spanish dictionary, checked against the English keys. */
const es = {
	question: "¿Permitir que el agente controle esta aplicación mediante Computer Use?",
	detail: "Si lo permites, el agente podrá ver y controlar esta aplicación. Puedes gestionar los permisos de las aplicaciones en cualquier momento en la configuración del complemento.",
	sessionDetail: "Si lo permites, el agente podrá ver y controlar esta aplicación durante esta sesión.",
	approve: "Permitir durante esta sesión"
};
/** French dictionary, checked against the English keys. */
const fr = {
	question: "Autoriser l’agent à contrôler cette application via Computer Use ?",
	detail: "Une fois autorisé, l’agent peut consulter et utiliser cette application. Vous pouvez gérer les autorisations des applications à tout moment dans les paramètres du plugin.",
	sessionDetail: "Une fois autorisé, l’agent peut consulter et utiliser cette application pendant cette session.",
	approve: "Autoriser pour cette session"
};
/** German dictionary, checked against the English keys. */
const de = {
	question: "Darf der Agent diese Anwendung über Computer Use steuern?",
	detail: "Nach der Freigabe kann der Agent diese App einsehen und bedienen. Sie können App-Berechtigungen jederzeit in den Plugin-Einstellungen verwalten.",
	sessionDetail: "Nach der Freigabe kann der Agent diese App für diese Sitzung einsehen und bedienen.",
	approve: "Für diese Sitzung zulassen"
};
/** Russian dictionary, checked against the English keys. */
const ru = {
	question: "Разрешить агенту управлять этим приложением через Computer Use?",
	detail: "После разрешения агент сможет просматривать это приложение и управлять им. Управлять разрешениями приложений можно в любое время в настройках плагина.",
	sessionDetail: "После разрешения агент сможет просматривать это приложение и управлять им в этом сеансе.",
	approve: "Разрешить для этого сеанса"
};
/** Portuguese dictionary, checked against the English keys. */
const pt = {
	question: "Permitir que o agente controle este aplicativo via Computer Use?",
	detail: "Depois de permitido, o agente poderá visualizar e operar este aplicativo. Você pode gerenciar as permissões de aplicativos a qualquer momento nas configurações do plugin.",
	sessionDetail: "Depois de permitido, o agente poderá visualizar e operar este aplicativo nesta sessão.",
	approve: "Permitir nesta sessão"
};
/** Display translations resolved by the Client; wire choices stay unchanged. */
const applicationAccessDisplay = {
	question: {
		en: en.question,
		zh: zh.question,
		ja: ja.question,
		es: es.question,
		fr: fr.question,
		de: de.question,
		ru: ru.question,
		pt: pt.question
	},
	detail: {
		en: en.detail,
		zh: zh.detail,
		ja: ja.detail,
		es: es.detail,
		fr: fr.detail,
		de: de.detail,
		ru: ru.detail,
		pt: pt.detail
	}
};
/** Session-only application-access display translations when persistent decisions are unavailable. */
const sessionApplicationAccessDisplay = {
	...applicationAccessDisplay,
	detail: {
		en: en.sessionDetail,
		zh: zh.sessionDetail,
		ja: ja.sessionDetail,
		es: es.sessionDetail,
		fr: fr.sessionDetail,
		de: de.sessionDetail,
		ru: ru.sessionDetail,
		pt: pt.sessionDetail
	},
	approve: {
		en: en.approve,
		zh: zh.approve,
		ja: ja.approve,
		es: es.approve,
		fr: fr.approve,
		de: de.approve,
		ru: ru.approve,
		pt: pt.approve
	}
};
//#endregion
//#region lib/types/system-input-locales.js
/** Scope and interruption shown before the user grants system input. */
const systemInputControlPrompt = {
	question: {
		en: "Allow the agent to directly control your keyboard and mouse?",
		zh: "允许智能体直接控制你的键盘和鼠标吗？",
		ja: "エージェントにキーボードとマウスの直接操作を許可しますか？",
		es: "¿Permitir que el agente controle directamente tu teclado y ratón?",
		fr: "Autoriser l’agent à contrôler directement votre clavier et votre souris ?",
		de: "Darf der Agent Ihre Tastatur und Maus direkt steuern?",
		ru: "Разрешить агенту напрямую управлять вашей клавиатурой и мышью?",
		pt: "Permitir que o agente controle diretamente seu teclado e mouse?"
	},
	detail: {
		en: "Once allowed, the agent can send keystrokes and move or click the mouse, which may interrupt what you are doing. This permission applies only to this session and expires when you close the session or restart DeepSeek Harness.",
		zh: "允许后，智能体可直接输入按键、移动和点击鼠标，可能会打断你当前的操作。授权仅在当前会话内有效，关闭会话或重启 DeepSeek Harness 后自动失效。",
		ja: "許可すると、エージェントがキー入力やマウスの移動・クリックを直接行えるようになり、作業が中断される場合があります。この許可は現在のセッション中のみ有効で、セッションを閉じるか DeepSeek Harness を再起動すると自動的に失効します。",
		es: "Si lo permites, el agente podrá pulsar teclas y mover o hacer clic con el ratón, lo que puede interrumpir tu actividad actual. Este permiso solo es válido en esta sesión y caduca al cerrarla o reiniciar DeepSeek Harness.",
		fr: "Une fois autorisé, l’agent peut saisir des touches, déplacer la souris et cliquer, ce qui peut interrompre votre activité en cours. Cette autorisation ne s’applique qu’à cette session et expire lorsque vous la fermez ou redémarrez DeepSeek Harness.",
		de: "Nach der Freigabe kann der Agent Tasten drücken sowie die Maus bewegen und klicken, was Ihre laufende Arbeit unterbrechen kann. Diese Erlaubnis gilt nur für diese Sitzung und endet beim Schließen der Sitzung oder Neustart von DeepSeek Harness.",
		ru: "После разрешения агент сможет нажимать клавиши, перемещать курсор и кликать мышью, что может прервать ваши текущие действия. Разрешение действует только в этом сеансе и сбрасывается при его закрытии или перезапуске DeepSeek Harness.",
		pt: "Depois de permitido, o agente poderá digitar teclas e mover ou clicar com o mouse, o que pode interromper o que você está fazendo. Esta permissão vale apenas para esta sessão e expira ao encerrá-la ou reiniciar o DeepSeek Harness."
	}
};
//#endregion
//#region lib/types/system-input.js
/** Access is scoped to the live Session and never grants application access. */
var SystemInputControl = class {
	ctx;
	requireApproval;
	approvalTimeoutMs;
	decisions = /* @__PURE__ */ new WeakMap();
	constructor(ctx, requireApproval, approvalTimeoutMs) {
		this.ctx = ctx;
		this.requireApproval = requireApproval;
		this.approvalTimeoutMs = approvalTimeoutMs;
	}
	/**
	* Select the per-call route and any approval required before dispatch.
	* @param agent Agent owning the live Session.
	* @param requested Whether the caller explicitly requested system input.
	* @returns Native pointer mode and an optional preparation that must succeed before input.
	*/
	resolve(agent, requested) {
		if (!requested) return { useSystemInput: false };
		if (agent.session.header.origin === "subagent") throw new NativeError("SYSTEM_INPUT_UNAVAILABLE", "Delegated tasks cannot control the system keyboard or mouse. Use a window-directed action or report the required system input to the main task.");
		if (!this.requireApproval || this.decisions.get(agent) === true) return { useSystemInput: true };
		return {
			useSystemInput: true,
			prepare: (signal) => this.approve(agent, signal)
		};
	}
	async approve(agent, signal) {
		signal.throwIfAborted();
		const decision = this.decisions.get(agent);
		if (decision === "asking") throw new NativeError("SYSTEM_INPUT_PENDING", "Wait for the outstanding system input request");
		let granted = decision;
		if (granted === void 0) {
			const questions = this.ctx.get("userQuestions");
			if (!questions) throw new NativeError("SYSTEM_INPUT_APPROVAL_UNAVAILABLE", "No human answerer is available for system input");
			const id = "cua-system-input";
			const display = {
				...systemInputControlPrompt,
				approve: sessionApplicationAccessDisplay.approve
			};
			const approve = display.approve.en;
			const reject = "Deny";
			const timeoutMs = this.approvalTimeoutMs;
			this.decisions.set(agent, "asking");
			try {
				const result = await questions.ask({
					agent,
					signal,
					...timeoutMs === void 0 ? {} : { timeoutMs },
					questions: [{
						id,
						question: display.question.en,
						detail: display.detail.en,
						options: [{ label: approve }, { label: reject }],
						intent: {
							kind: "approval",
							approve,
							reject,
							display
						}
					}]
				});
				signal.throwIfAborted();
				const [answer] = result.answers;
				granted = result.answers.length === 1 && answer?.id === id && !answer.custom?.trim() && answer.selected.length === 1 && answer.selected[0] === approve;
				this.decisions.set(agent, granted);
			} catch (error) {
				this.decisions.delete(agent);
				if (error instanceof UserQuestionError && error.code === "ASK_CANCELLED") throw new NativeError("SYSTEM_INPUT_APPROVAL_CANCELLED", "The system input request was dismissed. Continue without system input unless the user asks to reconsider", { cause: error });
				if (error instanceof UserQuestionError && error.code === "ASK_TIMED_OUT") throw new NativeError("SYSTEM_INPUT_APPROVAL_TIMED_OUT", "The system input approval request timed out without a user response. No input was sent. Continue with non-system actions or an alternative approach, and do not re-request system input unless the user asks.", { cause: error });
				throw error;
			}
		}
		if (!granted) throw new NativeError("SYSTEM_INPUT_DENIED", "The user declined system input for this session. No input was sent. Use non-system actions.");
	}
};
//#endregion
//#region lib/types/skill.js
/** The `computer-use` skill a native CUA provider registers: rules for acting on the user's apps, accounts and files. */
const DESCRIPTION = "MUST read and follow this entire skill before any cua tool call, including capability queries, accessibility reads, screenshots, app/window operations, and input actions. Defines rules for minimizing disruption, handling failures, obtaining user approval, and protecting privacy. If this skill cannot be read, stop before using cua.";
/**
* Register the packaged rules as the `computer-use` runtime skill for every Agent. Among same-name skills in one
* registry layer, a project skill replaces it, and it replaces skills from custom and user directories.
* Read the rules by filesystem path so the packaged SDK resolves them in its virtual filesystem.
* @param ctx - Context carrying the skill registry.
* @throws When the packaged rules cannot be read.
*/
function registerComputerUseSkill(ctx) {
	ctx.skills.register({
		name: "computer-use",
		description: DESCRIPTION,
		source: "runtime",
		provider: "dsh-cua",
		content: readFileSync(fileURLToPath(new URL("../assets/computer-use.md", import.meta.url)), "utf8").trimEnd()
	});
}
//#endregion
//#region lib/types/held-inputs.js
const target = {
	appHandle: z.string(),
	mode: z.enum([
		"application",
		"window",
		"system"
	])
};
const heldInputs = z.array(z.discriminatedUnion("kind", [z.object({
	...target,
	kind: z.literal("key"),
	key: z.string(),
	windowId: z.string().optional()
}), z.object({
	...target,
	kind: z.literal("mouse"),
	button: z.enum([
		"left",
		"right",
		"middle"
	]),
	windowId: z.string()
})]));
function renderInputs(inputs, state) {
	const rows = inputs.map((input) => input.kind === "key" ? `- Key ${JSON.stringify(input.key)}, appHandle ${JSON.stringify(input.appHandle)}${input.windowId === void 0 ? "" : `, windowId ${JSON.stringify(input.windowId)}`} (${input.mode} input).` : `- Mouse ${input.button}, appHandle ${JSON.stringify(input.appHandle)}, windowId ${JSON.stringify(input.windowId)} (${input.mode} input).`);
	return [
		"<system-reminder>",
		state === "held" ? "CUA inputs are still held:" : "CUA inputs were released during cleanup:",
		...rows,
		state === "held" ? "They remain pressed across programs and turns. To release them, call sendKeyEvent or toggleMouse on the same target with direction 'up' and the same input options as the down." : "These inputs are no longer held.",
		"</system-reminder>"
	].join("\n");
}
var InputOwner = class {
	failed;
	released;
	controller = new AbortController();
	client;
	removeCleanup;
	notifySessionOnRelease = false;
	closing;
	constructor(failed, released) {
		this.failed = failed;
		this.released = released;
	}
	track(client, inTurn) {
		this.controller.signal.throwIfAborted();
		this.notifySessionOnRelease ||= inTurn;
		if (this.client) return;
		this.removeCleanup = client.registerCleanup(async (canRequest) => {
			await this.close(canRequest);
		});
		this.client = client;
	}
	async reminder(inTurn) {
		if (this.closing || !this.client) return;
		const inputs = heldInputs.parse(await this.client.request("getHeldInputs", {}, this.controller.signal));
		if (inputs.length === 0) {
			this.removeCleanup?.();
			this.removeCleanup = void 0;
			this.client = void 0;
			return;
		}
		this.notifySessionOnRelease ||= inTurn;
		return renderInputs(inputs, "held");
	}
	close(canRequest = true) {
		this.controller.abort();
		return this.closing ??= Promise.resolve().then(async () => {
			try {
				if (!this.client) return [];
				if (!canRequest) throw new NativeError("INPUT_CLEANUP_UNCONFIRMED", "Native connection closed before held-input cleanup was confirmed. Inspect the desktop manually before starting a new task");
				const released = heldInputs.parse(await this.client.requestCleanup("releaseHeldInputs", {}));
				if (this.notifySessionOnRelease) this.released(released);
				return released;
			} catch (error) {
				this.failed(error);
				throw error;
			} finally {
				this.removeCleanup?.();
				this.removeCleanup = void 0;
			}
		});
	}
	async settled() {
		try {
			await this.closing;
		} catch (_cleanupFailed) {}
	}
};
/** One provider's held input owners; the helper remains the authority for which inputs are pressed. */
var CuaHeldInputs = class {
	ctx;
	owners = /* @__PURE__ */ new WeakMap();
	programOwners = /* @__PURE__ */ new WeakMap();
	failures = /* @__PURE__ */ new WeakMap();
	turnSignals = /* @__PURE__ */ new Map();
	/** @param ctx - Provider scope owning input observers and program middleware. */
	constructor(ctx) {
		this.ctx = ctx;
	}
	/**
	* Wait for cleanup and obtain an owner for a new operation.
	* @param agent - Agent issuing a CUA operation.
	* @returns Ownership and cancellation shared by its held inputs.
	*/
	async ready(agent) {
		const previous = this.owners.get(agent);
		if (previous?.closing) await previous.settled();
		if (this.failures.has(agent)) throw new NativeError("INPUT_CLEANUP_UNCONFIRMED", "CUA cleanup was not confirmed. All CUA operations are disabled for this task; inspect the desktop manually before starting a new task", { cause: this.failures.get(agent) });
		const current = this.owners.get(agent);
		if (current && !current.closing) return current;
		const owner = new InputOwner((error) => {
			this.failures.set(agent, error);
			this.ctx.logger.error("CUA cleanup was not confirmed; all CUA operations are disabled for task %s: %s", agent.id, error);
			emitAgentEvent(this.ctx, agent, "agent/error", {
				turn: this.ctx.agents.turnBoundaryOf(agent.session).lastTurn,
				step: 0,
				error
			});
		}, (inputs) => {
			try {
				for (const message of [...agent.inbox.nextStep, ...agent.inbox.nextTurn]) if (message.source.kind === "cua-held-inputs") agent.inbox.remove(message.id);
				if (inputs.length === 0) return;
				agent.inject(createUserMessage({
					content: [{
						type: "text",
						text: renderInputs(inputs, "released")
					}],
					source: {
						kind: "cua-inputs-released",
						form: "notice",
						summary: "CUA inputs released"
					}
				}));
			} catch (error) {
				this.ctx.logger.error("CUA inputs were released but their notice could not be recorded for task %s: %s", agent.id, error);
				emitAgentEvent(this.ctx, agent, "agent/error", {
					turn: this.ctx.agents.turnBoundaryOf(agent.session).lastTurn,
					step: 0,
					error: new NativeError("INPUT_NOTICE_FAILED", "CUA inputs were released, but their notice could not be recorded", { cause: error })
				});
			}
		});
		this.owners.set(agent, owner);
		return owner;
	}
	/**
	* Stop owned dispatch and release held input with an independent bounded native request.
	* @param agent - Agent whose input must be released.
	* @returns Completion after native acknowledgement, or rejection if cleanup is unconfirmed.
	*/
	async release(agent) {
		await this.owners.get(agent)?.close();
	}
	stop(owner) {
		if (!owner) return;
		owner.close().catch(() => void 0);
	}
	/**
	* Observe program outcomes and cancellation while retaining native cleanup dependencies.
	* @returns Exact disposers retained until programs and native connections have drained.
	*/
	*install() {
		const ctx = this.ctx;
		yield ctx.on("tools/execute", async (execution, next) => {
			if (!execution.agent || execution.name !== RUN_CODE_NAME && execution.name !== "cua_run_code") return next();
			const agent = execution.agent;
			const signal = execution.signal;
			const abort = () => {
				this.stop(this.owners.get(agent));
			};
			signal.addEventListener("abort", abort, { once: true });
			const releaseAfter = async (message) => {
				signal.removeEventListener("abort", abort);
				try {
					await this.release(agent);
				} catch (error) {
					throw new NativeError("INPUT_CLEANUP_UNCONFIRMED", `${message}. Held-input cleanup failed: ${String(error)}`, { cause: error });
				}
			};
			try {
				let result;
				try {
					result = await next();
				} catch (error) {
					await releaseAfter(`Program failed: ${String(error)}`);
					throw error;
				}
				if (result.isError || signal.aborted) await releaseAfter(result.isError ? result.error.message : "Program cancelled");
				else {
					const owner = this.owners.get(agent);
					let text;
					if (execution.parent === void 0) {
						const inTurn = ctx.agents.turnBoundaryOf(agent.session).openTurnStartSeq !== null;
						text = await owner?.reminder(inTurn).catch(async (error) => {
							await releaseAfter(signal.aborted ? "Program cancelled" : `Held-input query failed: ${String(error)}`);
							throw error;
						});
						if (signal.aborted) {
							await releaseAfter("Program cancelled");
							return result;
						}
					}
					if (owner) this.programOwners.set(execution, owner);
					if (text && !owner?.closing) return {
						...result,
						additionalContexts: [...result.additionalContexts ?? [], createUserMessage({
							content: [{
								type: "text",
								text
							}],
							source: {
								kind: "cua-held-inputs",
								form: "notice",
								summary: "CUA inputs remain held"
							}
						})]
					};
				}
				return result;
			} finally {
				signal.removeEventListener("abort", abort);
				await this.owners.get(agent)?.settled();
			}
		});
		yield ctx.on("tools/result", (execution, result) => {
			const owner = this.programOwners.get(execution);
			this.programOwners.delete(execution);
			if (result.isError) this.stop(owner);
		});
		yield ctx.on("agent/pre-step", (event, next) => {
			const previous = this.turnSignals.get(event.agent);
			if (previous?.signal !== event.signal) {
				previous?.remove();
				const abort = () => {
					this.stop(this.owners.get(event.agent));
				};
				event.signal.addEventListener("abort", abort, { once: true });
				this.turnSignals.set(event.agent, {
					signal: event.signal,
					remove: () => {
						event.signal.removeEventListener("abort", abort);
					}
				});
			}
			return next();
		});
		yield ctx.on("agent/inbox/inserted", ({ agent, message }) => {
			if (message.source.kind === "cua-held-inputs" && this.owners.get(agent)?.closing) agent.inbox.remove(message.id);
		}, { prepend: true });
		yield ctx.on("session/event", (session, event) => {
			if (event.type !== "turn/end") return;
			const agent = ctx.agents.get(session.id);
			if (agent?.session !== session) return;
			this.turnSignals.get(agent)?.remove();
			this.turnSignals.delete(agent);
			if (event.data.reason.kind === "aborted" || event.data.reason.kind === "error") this.stop(this.owners.get(agent));
		});
		yield () => {
			for (const value of this.turnSignals.values()) value.remove();
			this.turnSignals.clear();
		};
	}
};
/** System-prompt section that carries the CUA operation guidance for one Agent. */
const CUA_PROMPT_SECTION_NAME = "computer-use:dsh-cua";
const systemInputApproval = "System keyboard or mouse input is the most disruptive option (level 1). Pass useSystemInput: true only when less disruptive actions cannot complete the task. Omitting the option or passing false uses the provider default. When approval is enabled, the first explicit system input requests permission; otherwise it executes immediately. The approval question interrupts the user; approval or refusal lasts until this session closes or DSH restarts. Approval does not change later calls: pass true on each system operation. If the user dismisses the request, ask again only if they request it. Wait for an outstanding request to finish. Subagents cannot request system input.";
function disruptionGuidance(systemInput) {
	return `Computer Use actions have four levels of disruption:

1. **Level 1 — System input.** The action uses the system mouse or keyboard and can interrupt the user’s own input. ${systemInput ? "You can request system input." : "System input is disabled by the user in Computer Use settings, so you cannot request it."}
2. **Level 2 — Foreground focus.** Activating the target app takes focus from the user’s current window. This does not prompt for approval.
3. **Level 3 — Background window restore.** Restoring a minimized window changes the desktop layout without taking focus. Other windows may still cover it.
4. **Level 4 — No interruption.** The action runs in the background without restoring a window, taking focus, or using the system mouse or keyboard.

Use the least disruptive action that can complete the task. Start in the background. When a control in the current accessibility tree has the default action you need, prefer invoke(id) over click(id) or a coordinate click. invoke usually does not require activating the app. It never moves the pointer. If a minimized window must be visible, use window.show() to restore it in the background (level 3) and check its state. Use app.activate() only when the operation needs the foreground (level 2); explain the focus change first.`;
}
const defaultDisruptionGuidance = disruptionGuidance(false);
`${defaultDisruptionGuidance}`;
/** Add held-input behavior where the provider supplies native ownership and cleanup.
* @param guidance - Provider instructions including the shared operation catalog.
* @returns Instructions for a provider with held-input state support.
*/
function withHeldInputGuidance(guidance) {
	return guidance.replace("click, drag, and pressKey are convenience operations;", `Explicit downs from sendKeyEvent and toggleMouse remain held across programs and turns until an explicit up releases them through the same target. After a successful run_code or cua_run_code, a system reminder lists any remaining keys and mouse buttons, their targets and input modes. No reminder is added when none remain. Program failure, a received cancellation, connection closure, and disposal release owned inputs together in reverse dispatch order. After a DSH stop, the next CUA operation waits for any pending cleanup. A client pause between completed MCP calls is not observable by the server, so held input can remain pressed. pressKey, typeText, click, and complete drag release their own inputs within the operation.

click, drag, and pressKey are convenience operations;`);
}
/**
* Describe the system-input option for a provider that declares the capability.
* @param guidance Provider instructions including the shared operation catalog.
* @returns The capability-specific signature and permission instructions.
*/
function withSystemInputGuidance(guidance) {
	const methods = new Set([
		"mouseMove",
		"toggleMouse",
		"click",
		"drag",
		"pressKey",
		"sendKeyEvent"
	]);
	const catalog = guidance.replace(/^- ([\w.]+)\(.*$/gm, (entry, method) => {
		if (!methods.has(method)) return entry;
		const end = entry.indexOf(") -> ");
		if (end < 0) throw new Error(`System input guidance is missing the result separator for ${method}`);
		const signature = entry.slice(0, end);
		return (signature.includes("options:") || signature.includes("options?:") ? signature.replace(" }", ", useSystemInput?: boolean }") : `${signature}, options?: { useSystemInput?: boolean }`) + entry.slice(end);
	});
	if (catalog.includes(defaultDisruptionGuidance)) return catalog.replace(defaultDisruptionGuidance, `${disruptionGuidance(true)}\n\n${systemInputApproval}`);
	return `${catalog}\n\n${systemInputApproval}`;
}
//#endregion
//#region lib/types/application-identity.js
/** Permission-only application matching; native discovery identifiers remain opaque. */
/** Nonempty values are compared only within the same provider-qualified attribute. */
const ApplicationAttributes = z.record(z.string().min(1), z.array(z.string().min(1)));
/**
* Collect observations without changing their attribute namespaces.
* @param identities Native observations or stored permission records.
* @returns Deduplicated attribute sets, including every observed native identity.
*/
function applicationAttributes(...identities) {
	const sets = /* @__PURE__ */ new Map();
	for (const identity of identities) {
		for (const [key, values] of Object.entries(identity.attributes ?? {})) {
			const set = sets.get(key) ?? /* @__PURE__ */ new Set();
			for (const value of values) set.add(value);
			sets.set(key, set);
		}
		const ids = sets.get("cua.id") ?? /* @__PURE__ */ new Set();
		ids.add(identity.id);
		sets.set("cua.id", ids);
	}
	return Object.fromEntries([...sets].map(([key, values]) => [key, [...values]]));
}
/**
* Find the connected permission group, including observations that bridge existing records.
* @param applications Stored records keyed by their original authorization ID.
* @param identity Newly observed application or an existing record's ID.
* @returns Matching records in storage order; no permission or metadata is changed.
*/
function matchingApplications(applications, identity) {
	const matched = /* @__PURE__ */ new Map();
	let attributes = applicationAttributes(identity);
	let added;
	do {
		added = false;
		for (const [key, app] of Object.entries(applications)) {
			const id = key;
			if (matched.has(id)) continue;
			const candidate = applicationAttributes({
				id,
				attributes: app.attributes
			});
			if (!Object.entries(candidate).some(([name, values]) => values.some((value) => attributes[name]?.includes(value)))) continue;
			matched.set(id, app);
			attributes = applicationAttributes({
				id: identity.id,
				attributes
			}, {
				id,
				attributes: app.attributes
			});
			added = true;
		}
	} while (added);
	return [...matched];
}
//#endregion
//#region lib/types/permission-store.js
/** Profile-scoped application consent over the existing domain storage service. */
const identity = z.object({
	id: z.string().regex(/^[a-f0-9]{64}$/).transform((value) => value),
	name: z.string(),
	executablePath: z.string().min(1).optional(),
	iconPath: z.string().min(1).optional()
});
const sessionDecision = z.object({
	identity,
	decision: z.enum([
		"allow",
		"deny",
		"ask"
	]),
	revision: z.number().int().nonnegative()
});
const application = z.object({
	attributes: ApplicationAttributes.optional(),
	revoked: z.number().int().nonnegative(),
	always: identity.optional(),
	alwaysDeny: identity.optional(),
	sessions: z.record(z.string(), sessionDecision)
});
const state = z.object({
	migrated: z.boolean(),
	firstUseDismissed: z.boolean().optional(),
	applications: z.record(z.string().regex(/^[a-f0-9]{64}$/), application)
}).superRefine((value, context) => {
	for (const [id, app] of Object.entries(value.applications)) {
		if (app.always !== void 0 && app.always.id !== id || app.alwaysDeny !== void 0 && app.alwaysDeny.id !== id || Object.values(app.sessions).some((session) => session.identity.id !== id)) context.addIssue({
			code: "custom",
			message: "Application identity does not match its stored key"
		});
		if (app.always !== void 0 && app.alwaysDeny !== void 0) context.addIssue({
			code: "custom",
			message: "Application cannot be both always allowed and always denied"
		});
	}
});
/**
* Open fresh domain state under a profile lock for every decision and native operation.
* Without a profile, only process-local session decisions are writable. A profile requires domain storage.
*/
var CuaPermissionStore = class {
	ctx;
	legacy;
	waitMs;
	directory;
	memory;
	pending = /* @__PURE__ */ new Set();
	tail = Promise.resolve();
	/**
	* @param ctx Provider context with optional profile and domain storage services.
	* @param legacy Grants imported on the first access to this profile's store.
	* @param waitMs Existing operation budget, also bounding profile-lock contention.
	*/
	constructor(ctx, legacy, waitMs) {
		this.ctx = ctx;
		this.legacy = legacy;
		this.waitMs = waitMs;
		this.directory = ctx.get("profileContext")?.dir;
		this.memory = this.importLegacy();
	}
	/** Whether this composition can retain application and session grants across restarts. */
	get persistent() {
		return this.directory !== void 0 && this.ctx.get("storageDomain") !== void 0;
	}
	/**
	* Serialize a read, write, or authorized dispatch against all other users of this profile.
	* @param signal Cancellation while waiting; admitted operations own their cancellation.
	* @param operation Work using fresh state. Native dispatch uses its separate application lease.
	* @returns The operation's result after its domain handle has closed.
	*/
	withState(signal, operation) {
		const pending = this.operate(signal, operation);
		this.pending.add(pending);
		pending.finally(() => {
			this.pending.delete(pending);
		}).catch(() => {});
		return pending;
	}
	/**
	* Coordinate native dispatch and persistent-denial revocation without blocking other applications.
	* @param id Validated native application identity.
	* @param signal Cancellation while waiting for admission.
	* @param operation Authorized dispatch or persistent-denial commit, after checking fresh state separately.
	* @returns Result after releasing the application lease.
	*/
	withApplication(id, signal, operation) {
		const pending = (async () => {
			signal.throwIfAborted();
			if (this.directory === void 0) return operation();
			return withFileLock(join(await realpath(this.directory), `cua-application-${id}`), operation, {
				signal,
				waitMs: this.waitMs
			});
		})();
		this.pending.add(pending);
		pending.finally(() => {
			this.pending.delete(pending);
		}).catch(() => {});
		return pending;
	}
	/** Join accepted operations before withdrawing this provider. */
	async drain() {
		await Promise.allSettled(this.pending);
	}
	async operate(signal, operation) {
		if (this.directory === void 0) {
			const run = async () => {
				signal.throwIfAborted();
				return operation({
					state: this.memory,
					save: (next) => {
						this.memory = next;
						return Promise.resolve();
					}
				});
			};
			const pending = this.tail.then(run);
			this.tail = pending.then(() => {}, () => {});
			return pending;
		}
		const storage = this.ctx.get("storageDomain");
		if (storage === void 0) throw new Error("Profile application permissions require storageDomain");
		const directory = await realpath(this.directory);
		const spec = defineDomain({
			name: `cua_permissions_${createHash("sha256").update(directory).digest("hex")}`,
			version: 1,
			tables: {},
			global: {
				schema: state,
				initial: {
					migrated: false,
					applications: {}
				}
			}
		});
		return withFileLock(join(directory, "cua-permissions"), async () => {
			const domain = await storage.open(spec);
			try {
				if (!domain.global.get().migrated) await domain.global.set(this.importLegacy());
				return await operation({
					state: domain.global.get(),
					save: (next) => domain.global.set(next)
				});
			} finally {
				await domain.close();
			}
		}, {
			signal,
			waitMs: this.waitMs
		});
	}
	importLegacy() {
		return {
			migrated: true,
			applications: Object.fromEntries(this.legacy.map((grant) => [grant.id, {
				revoked: 0,
				always: grant,
				sessions: {}
			}]))
		};
	}
};
//#endregion
//#region lib/types/first-use.js
/** Question identifier for the one-time Computer Use introduction before the first application selection. */
const CUA_FIRST_USE_QUESTION_ID = "cua-first-use";
/** Fixed acknowledgement option label for the first-use notice. */
const CUA_FIRST_USE_ACK = "Got it";
const LEAD = "DeepSeek Harness can now operate desktop apps for you.";
const REST = "You will be asked to approve any app before the agent accesses it, actions run in the background whenever possible without taking over your mouse or keyboard unless you allow it, and pressing Stop in the conversation stops all operations. In Plugins → Computer use, you can turn this feature on or off and configure app permissions and preferences.";
/** Host-owned first-use notice payload; ordinary model questions cannot supply `detail`. */
const CUA_FIRST_USE_QUESTION = {
	id: CUA_FIRST_USE_QUESTION_ID,
	question: "New feature: computer use",
	detail: `${LEAD} ${REST}`,
	options: [{ label: CUA_FIRST_USE_ACK }]
};
/** Notice `detail` a macOS Host sends; it adds the system permissions the user grants in the plugin settings. */
const CUA_FIRST_USE_MACOS_DETAIL = `${LEAD} Computer use needs the Accessibility and Screen Recording permissions. Open Plugin settings and grant them before you start. ${REST}`;
//#endregion
//#region lib/types/application-access.js
const FIRST_USE_DISMISSED = Symbol("cua-first-use-dismissed");
/** Native identity admission occurs before any application observation or input. */
const ApplicationAuthorizationResult = z.object({
	id: z.string().regex(/^[a-f0-9]{64}$/).transform((value) => value),
	name: z.string(),
	executablePath: z.string().min(1).optional(),
	iconPath: z.string().min(1).optional(),
	attributes: ApplicationAttributes.refine((attributes) => !Object.hasOwn(attributes, "cua.id"), "cua.id is assigned by the Host").optional()
});
/** Owns application consent and enforces saved allow/deny decisions across sessions. */
var ApplicationAccess = class {
	ctx;
	options;
	clients = /* @__PURE__ */ new Map();
	active = /* @__PURE__ */ new Set();
	selections = /* @__PURE__ */ new Map();
	lifetime = new AbortController();
	handleListeners = /* @__PURE__ */ new Set();
	/** Aborted once the first-use notice is dismissed in any Session; closes every other open notice. */
	firstUseGate = new AbortController();
	disposal;
	/** @param ctx Host context owning this provider. @param options Live saved grants and profile persistence. */
	constructor(ctx, options) {
		this.ctx = ctx;
		this.options = options;
		ctx.effect(() => () => this.dispose(), "cua-application-access.dispose");
	}
	/**
	* Cancel consent waits and join owned operations.
	* @returns Completion after consent waits and active operations settle.
	*/
	dispose() {
		return this.disposal ??= (async () => {
			this.lifetime.abort();
			await Promise.allSettled([this.options.store.drain(), ...[...this.active].map((operation) => operation.done.promise)]);
			for (const state of this.clients.values()) state.offFailed();
			this.clients.clear();
		})();
	}
	/**
	* Project application decisions without requesting native permissions.
	* @returns Current saved grants and refused applications for the permission page.
	*/
	async status() {
		return this.options.store.withState(this.lifetime.signal, ({ state }) => {
			const allowedApps = [], blockedApps = [];
			const seen = /* @__PURE__ */ new Set();
			for (const key of Object.keys(state.applications)) {
				const id = key;
				if (seen.has(id)) continue;
				const group = matchingApplications(state.applications, { id });
				for (const [member] of group) seen.add(member);
				const alwaysDenied = group.find(([, app]) => app.alwaysDeny)?.[1].alwaysDeny;
				if (alwaysDenied) blockedApps.push(alwaysDenied);
				else {
					const saved = group.find(([, app]) => app.always)?.[1].always;
					if (saved) allowedApps.push(saved);
					else {
						const denied = group.flatMap(([, app]) => Object.values(app.sessions)).find((session) => session.decision === "deny");
						if (denied) blockedApps.push(denied.identity);
					}
				}
			}
			return {
				allowedApps,
				blockedApps,
				persistentAvailable: this.options.store.persistent
			};
		});
	}
	/**
	* Read the native icon lookup target of one application from the decision a Session holds for it.
	* @param sessionId Session whose decision to read.
	* @param id Application the decision is stored by.
	* @returns Icon target, or else executable path; undefined without a decision or when it recorded neither.
	*/
	sessionIconTarget(sessionId, id) {
		id = ApplicationAuthorizationResult.shape.id.parse(id);
		return this.options.store.withState(this.lifetime.signal, ({ state }) => {
			const identity = state.applications[id]?.sessions[sessionId]?.identity;
			return identity?.iconPath ?? identity?.executablePath;
		});
	}
	/**
	* Observe changes to live native application handles on this Host.
	* @param listener Called after a handle is selected, forgotten, or invalidated.
	* @returns Disposer removing the listener.
	*/
	onHandlesChanged(listener) {
		this.handleListeners.add(listener);
		return () => {
			this.handleListeners.delete(listener);
		};
	}
	/**
	* Read active application handles and their native icon targets grouped by the Agent that selected them.
	* @returns A snapshot keyed by Agent for each open native client. Each held application maps to its icon
	*   path, its executable path, or undefined when neither is available.
	*/
	activeApplications() {
		const appsByAgent = /* @__PURE__ */ new Map();
		for (const [client, { agent, handles }] of this.clients) {
			if (client.disposed) continue;
			const apps = /* @__PURE__ */ new Map();
			for (const selection of handles.values()) if (!selection.lifetime.signal.aborted) apps.set(selection.identity.id, selection.identity.iconPath ?? selection.identity.executablePath);
			appsByAgent.set(agent, apps);
		}
		return appsByAgent;
	}
	/**
	* Remove saved always-allow decisions so future sessions ask again without interrupting active sessions.
	* @param id Application identity shown in the permission page.
	* @returns Completion after the saved decision is removed.
	*/
	async revoke(id) {
		this.lifetime.signal.throwIfAborted();
		id = ApplicationAuthorizationResult.shape.id.parse(id);
		await this.options.store.withState(this.lifetime.signal, async (transaction) => {
			const applications = { ...transaction.state.applications };
			let changed = false;
			for (const [member, app] of matchingApplications(applications, { id })) {
				if (app.always === void 0) continue;
				if (!this.options.store.persistent) throw new NativeError("APP_PERMISSION_NOT_PERSISTENT", "Application permissions cannot be saved in this composition");
				changed = true;
				const { always: _always, ...rest } = app;
				applications[member] = rest;
			}
			if (changed) await transaction.save({
				...transaction.state,
				applications
			});
		});
	}
	/** Clear persistent denials and session refusals without granting access or restoring old handles.
	* @param id Application selected by the human.
	* @returns Completion after the new asking policy is durable.
	*/
	async retryApproval(id) {
		id = ApplicationAuthorizationResult.shape.id.parse(id);
		await this.options.store.withState(this.lifetime.signal, async (transaction) => {
			const applications = { ...transaction.state.applications };
			let changed = false;
			for (const [member, app] of matchingApplications(applications, { id })) {
				const hasSessionDeny = Object.values(app.sessions).some((session) => session.decision === "deny");
				if (app.alwaysDeny === void 0 && !hasSessionDeny) continue;
				if (app.alwaysDeny !== void 0 && !this.options.store.persistent) throw new NativeError("APP_PERMISSION_NOT_PERSISTENT", "Application permissions cannot be saved in this composition");
				changed = true;
				const { alwaysDeny: _alwaysDeny, ...rest } = app;
				const sessions = hasSessionDeny ? Object.fromEntries(Object.entries(app.sessions).map(([sessionId, session]) => {
					if (session.decision !== "deny") return [sessionId, session];
					return [sessionId, {
						...session,
						decision: "ask",
						revision: session.revision + 1
					}];
				})) : app.sessions;
				applications[member] = {
					...rest,
					sessions
				};
			}
			if (changed) await transaction.save({
				...transaction.state,
				applications
			});
		});
	}
	/**
	* Show a one-time notice before the first `getApp` call for Web/Desktop profiles without stored applications.
	* Skips compositions without `ui-cua`, delegated subagents, and hosts without an active user-questions answerer
	* without saving. A dismissal in any Session closes the notices open in other Sessions and is saved without
	* blocking the call; a failed save is logged and the notice returns after a restart. A notice that reaches
	* `approvalTimeoutMs` unanswered closes without saving, so the next call shows it again.
	* @param agent Live agent requesting its first application.
	* @param signal Calling tool lifetime.
	* @returns True when the user dismissed the notice during this call; false when it was skipped, timed out,
	* closed from another Session, or already completed.
	*/
	async confirmFirstUse(agent, signal) {
		signal.throwIfAborted();
		this.lifetime.signal.throwIfAborted();
		if (agent.session.header.origin === "subagent" || this.firstUseDismissed()) return false;
		const questions = this.ctx.get("userQuestions");
		if (questions === void 0 || this.ctx.get("cuaInputPreference") === void 0) return false;
		if (await this.options.store.withState(AbortSignal.any([signal, this.lifetime.signal]), ({ state }) => state.firstUseDismissed === true || Object.keys(state.applications).length > 0)) {
			this.firstUseGate.abort(FIRST_USE_DISMISSED);
			return false;
		}
		const timeoutMs = this.options.approvalTimeoutMs;
		try {
			await questions.ask({
				agent,
				signal: AbortSignal.any([
					signal,
					this.lifetime.signal,
					this.firstUseGate.signal
				]),
				...timeoutMs === void 0 ? {} : { timeoutMs },
				questions: [{
					id: CUA_FIRST_USE_QUESTION.id,
					question: CUA_FIRST_USE_QUESTION.question,
					detail: this.options.macos === true ? CUA_FIRST_USE_MACOS_DETAIL : CUA_FIRST_USE_QUESTION.detail,
					options: CUA_FIRST_USE_QUESTION.options.map((option) => ({ ...option }))
				}]
			});
		} catch (error) {
			if (this.firstUseDismissed() && !signal.aborted && !this.lifetime.signal.aborted) return false;
			if (!(error instanceof UserQuestionError)) throw error;
			switch (error.code) {
				case "NO_PROVIDER":
				case "DELEGATED_CALLER":
				case "ASK_TIMED_OUT": return false;
				case "ASK_CANCELLED":
					this.dismissFirstUse();
					return true;
				default: throw error;
			}
		}
		signal.throwIfAborted();
		this.dismissFirstUse();
		return true;
	}
	firstUseDismissed() {
		return this.firstUseGate.signal.aborted;
	}
	dismissFirstUse() {
		this.firstUseGate.abort(FIRST_USE_DISMISSED);
		this.options.store.withState(this.lifetime.signal, (transaction) => transaction.save({
			...transaction.state,
			firstUseDismissed: true
		})).catch((error) => {
			this.ctx.logger.warn("cua first-use dismissal was not saved: %s", error);
		});
	}
	/**
	* Obtain consent for a freshly selected native handle. Free text never grants access.
	* @param agent Live agent requesting the application; a delegated agent shares its root Session's decision.
	* @param client Helper that issued the handle.
	* @param handle Helper handle for a running instance or an approved pending launch.
	* @param identity Native application identity and presentation.
	* @param signal Calling tool lifetime.
	* @param icon Native application icon for the permission card; never saved as an identity.
	* @param legacyPersistable Older helpers return false to exclude saved grants for this selection.
	* @param attended The user dismissed the first-use notice in this call, so the approval has no timeout.
	* @returns Completion after consent. Concurrent selections under a saved grant reuse one session revision.
	* Refusals reject before launch, AX, screenshots, or input.
	*/
	async select(agent, client, handle, identity, signal, icon, legacyPersistable, attended = false) {
		const allowSavedGrants = legacyPersistable !== false;
		const observation = identity;
		const sessionId = this.consentSession(agent);
		identity = { ...identity };
		const selection = () => this.withOperation(agent, client, identity, signal, async (signal, op) => {
			signal.throwIfAborted();
			const existing = client.disposed ? void 0 : this.clients.get(client)?.handles.get(handle);
			if (existing) {
				identity.id = existing.identity.id;
				if (await this.options.store.withState(signal, async (transaction) => {
					const app = transaction.state.applications[identity.id];
					if (!this.permitted(existing, app)) return false;
					await this.save(transaction, identity.id, app, observation);
					return true;
				})) return;
				this.invalidate(identity.id, agent);
				throw new NativeError("APP_ACCESS_REVOKED", "Application access changed; acquire a fresh application handle after consent");
			}
			const requireOpenClient = () => {
				if (client.disposed) throw new NativeError("NATIVE_CLOSED", "Helper is closed; acquire fresh application handles");
			};
			const grantSession = async (transaction, app, remember) => {
				const revision = (app.sessions[sessionId]?.revision ?? 0) + 1;
				const { attributes: _attributes, ...grant } = identity;
				await this.save(transaction, identity.id, {
					...app,
					...remember ? { always: grant } : {},
					sessions: {
						...app.sessions,
						[sessionId]: {
							identity: grant,
							decision: "allow",
							revision
						}
					}
				}, observation);
				return {
					revoked: app.revoked,
					revision
				};
			};
			const observed = await this.options.store.withState(signal, async (transaction) => {
				signal.throwIfAborted();
				const matches = matchingApplications(transaction.state.applications, observation);
				const resolved = matches.find(([, app]) => app.alwaysDeny) ?? matches.find(([, app]) => allowSavedGrants && app.always) ?? matches.find(([, app]) => app.sessions[sessionId]?.decision === "deny") ?? matches.find(([, app]) => app.sessions[sessionId]?.decision === "allow") ?? matches[0];
				if (resolved) identity.id = resolved[0];
				const app = resolved?.[1] ?? this.empty();
				if (app.alwaysDeny !== void 0) {
					const merged = applicationAttributes(observation, ...matches.map(([id, permission]) => ({
						id,
						attributes: permission.attributes
					})));
					return { syncDeny: matches.some(([, permission]) => !isDeepStrictEqual(permission.attributes, merged) || permission.always !== void 0 || Object.values(permission.sessions).some((session) => session.decision === "allow")) };
				}
				const saved = allowSavedGrants && app.always !== void 0;
				const decision = app.sessions[sessionId];
				if (!saved && decision?.decision === "deny") throw this.denied(identity);
				if (!saved && decision?.decision !== "allow") return {
					revision: decision?.revision,
					revoked: new Map(matches.map(([member, permission]) => [member, permission.revoked]))
				};
				requireOpenClient();
				if (decision?.decision === "allow") {
					await this.save(transaction, identity.id, app, observation);
					return { authorized: {
						revoked: app.revoked,
						revision: decision.revision
					} };
				}
				return { authorized: await grantSession(transaction, app, true) };
			});
			if (observed.syncDeny !== void 0) {
				if (observed.syncDeny) await this.denyAlways(identity, observation, signal, op, false);
				throw this.deniedAlways(identity);
			}
			let authorized;
			if (observed.authorized !== void 0) authorized = observed.authorized;
			else {
				requireOpenClient();
				const questions = this.ctx.get("userQuestions");
				if (!questions) throw new NativeError("APP_APPROVAL_UNAVAILABLE", "No human answerer is available for application access");
				const options = [{ label: "Allow for this session" }, { label: "Deny" }];
				const offerRemember = allowSavedGrants && this.options.store.persistent;
				if (offerRemember) options.push({ label: "Always allow" }, { label: "Always deny" });
				const display = offerRemember ? applicationAccessDisplay : sessionApplicationAccessDisplay;
				let result;
				const timeoutMs = attended ? void 0 : this.options.approvalTimeoutMs;
				try {
					result = await questions.ask({
						agent,
						signal,
						...timeoutMs === void 0 ? {} : { timeoutMs },
						questions: [{
							id: "cua-app-access",
							question: `Allow computer use to launch if needed, read, capture, and control ${identity.name}?`,
							detail: display.detail.en,
							options,
							intent: {
								kind: "approval",
								approve: "Allow for this session",
								reject: "Deny",
								...offerRemember ? { remember: {
									approve: "Always allow",
									reject: "Always deny"
								} } : {},
								subject: {
									name: identity.name,
									...icon === void 0 ? {} : { icon }
								},
								display
							}
						}]
					});
				} catch (error) {
					if (error instanceof UserQuestionError && error.code === "ASK_CANCELLED") throw this.denied(identity);
					if (error instanceof UserQuestionError && error.code === "ASK_TIMED_OUT") throw this.timedOut(identity, error);
					if (error instanceof UserQuestionError && error.code === "DELEGATED_CALLER") throw new NativeError("APP_APPROVAL_UNAVAILABLE", `Application approval is unavailable in delegated tasks; use send_message to ask the root agent to approve ${identity.name} for this session, then retry`);
					throw error;
				}
				signal.throwIfAborted();
				const answer = result.answers.find((answer) => answer.id === "cua-app-access");
				const chosen = answer && !answer.custom?.trim() && answer.selected.length === 1 ? answer.selected[0] : void 0;
				let scope;
				if (chosen === "Allow for this session") scope = "session";
				else if (chosen === "Always allow" && offerRemember && this.options.store.persistent) scope = "persistent";
				else if (chosen === "Always deny" && offerRemember && this.options.store.persistent) {
					await this.denyAlways(identity, observation, signal, op);
					throw this.deniedAlways(identity);
				} else throw this.denied(identity);
				requireOpenClient();
				authorized = await this.options.store.withState(signal, (transaction) => {
					signal.throwIfAborted();
					const matches = matchingApplications(transaction.state.applications, {
						...observation,
						id: identity.id
					});
					const app = transaction.state.applications[identity.id] ?? this.empty();
					if (matches.some(([member, permission]) => permission.alwaysDeny !== void 0 || permission.revoked !== (observed.revoked.get(member) ?? 0)) || app.sessions[sessionId]?.revision !== observed.revision) throw new NativeError("APP_ACCESS_REVOKED", "Application consent changed while awaiting approval; select the application again");
					if (scope === "persistent" && !this.options.store.persistent) throw this.denied(identity);
					return grantSession(transaction, app, scope === "persistent");
				});
			}
			signal.throwIfAborted();
			requireOpenClient();
			let state = this.clients.get(client);
			if (state === void 0) {
				state = {
					agent,
					handles: /* @__PURE__ */ new Map(),
					offFailed: client.onFailed(() => {
						this.notifyHandlesChanged();
					})
				};
				this.clients.set(client, state);
			}
			const { attributes: _attributes, ...grant } = identity;
			let replaced = false;
			for (const [previous, previousState] of this.clients) if (previousState.agent === agent && previous !== client) {
				for (const selected of previousState.handles.values()) selected.lifetime.abort();
				previousState.offFailed();
				this.clients.delete(previous);
				replaced = true;
			}
			if (replaced) this.notifyHandlesChanged();
			state.handles.set(handle, {
				identity: grant,
				sessionId,
				revoked: authorized.revoked,
				revision: authorized.revision,
				lifetime: new AbortController()
			});
			this.notifyHandlesChanged();
		});
		await this.selectInOrder(agent, observation, selection);
	}
	/**
	* Enforce live consent at the operation that dispatches native work.
	* @param client Helper owning the application handle.
	* @param handle Selected application.
	* @param signal Calling tool lifetime.
	* @param dispatch One native operation, with revocation cancellation.
	* @param prepare Optional interactive preparation outside the application lock. Dispatch rechecks access after it settles.
	* @returns The native result, with no implicit retry after consent or cancellation.
	*/
	async run(client, handle, signal, dispatch, prepare) {
		const { agent, selected, lifetime, requireAccess } = this.authorizedHandle(client, handle, signal);
		if (prepare) {
			await requireAccess();
			await prepare(lifetime);
			lifetime.throwIfAborted();
		}
		return this.options.store.withApplication(selected.identity.id, lifetime, async () => {
			await requireAccess();
			return this.withOperation(agent, client, selected.identity, lifetime, dispatch);
		});
	}
	/**
	* Read helper-owned metadata without queuing behind desktop input. Consent is checked again before delivery.
	* @param client Helper that holds the cached data.
	* @param handle Selected application.
	* @param signal Calling step lifetime.
	* @param read Read-only cache query, cancelled on local revocation.
	* @returns The result while the original grant remains valid.
	*/
	async readCached(client, handle, signal, read) {
		const { agent, selected, lifetime, requireAccess } = this.authorizedHandle(client, handle, signal);
		return this.withOperation(agent, client, selected.identity, lifetime, async (authorized) => {
			await requireAccess();
			const result = await read(authorized);
			await requireAccess();
			return result;
		});
	}
	/**
	* Read the consented application behind a selected handle without checking saved access.
	* @param client Helper that issued the handle.
	* @param handle Selected application.
	* @returns The application identity and native presentation for the selected handle, or undefined for an unselected handle.
	*/
	selectedApplication(client, handle) {
		return this.clients.get(client)?.handles.get(handle)?.identity;
	}
	authorizedHandle(client, handle, signal) {
		const state = this.clients.get(client);
		const selected = state?.handles.get(handle);
		if (!state || !selected) throw new NativeError("APP_ACCESS_REQUIRED", "Select the application with getApp and obtain user consent before reading or controlling it");
		if (selected.lifetime.signal.aborted) throw new NativeError("APP_ACCESS_REVOKED", "Application access was revoked; stop using this application");
		const lifetime = AbortSignal.any([
			signal,
			this.lifetime.signal,
			selected.lifetime.signal
		]);
		const requireAccess = async () => {
			if (!await this.options.store.withState(lifetime, ({ state: permissions }) => this.permitted(selected, permissions.applications[selected.identity.id]))) {
				this.invalidate(selected.identity.id, state.agent);
				throw new NativeError("APP_ACCESS_REVOKED", "Application access was revoked; stop using this application");
			}
			if (client.disposed) throw new NativeError("NATIVE_CLOSED", "Helper is closed; acquire fresh application handles");
		};
		return {
			agent: state.agent,
			selected,
			lifetime,
			requireAccess
		};
	}
	/**
	* Resolve the Session whose application decision governs this Agent. A
	* delegated Agent uses its live subagent tree root; ordinary, forked, and
	* side Sessions keep their own. Without the subagents service or an active
	* runtime owner, the Agent's own Session applies.
	* @param agent Agent requesting the application.
	* @returns the Session identity whose decision applies.
	*/
	consentSession(agent) {
		const subagents = this.ctx.get("subagents");
		if (subagents === void 0) return agent.id;
		try {
			return subagents.rootOf(agent).session.id;
		} catch (error) {
			if (error instanceof HarnessError && error.code === "UNAUTHORIZED") return agent.id;
			throw error;
		}
	}
	async selectInOrder(agent, identity, select) {
		const selections = this.selections.get(agent.id) ?? /* @__PURE__ */ new Map();
		this.selections.set(agent.id, selections);
		const matches = matchingApplications(Object.fromEntries(selections), identity);
		const id = matches[0]?.[0] ?? identity.id;
		const attributes = applicationAttributes(identity, ...matches.map(([id, pending]) => ({
			id,
			attributes: pending.attributes
		})));
		const operation = Promise.allSettled(matches.map(([, pending]) => pending.done)).then(select);
		const pending = {
			attributes,
			done: operation
		};
		selections.set(id, pending);
		try {
			await operation;
		} finally {
			if (selections.get(id) === pending) selections.delete(id);
			if (selections.size === 0) this.selections.delete(agent.id);
		}
	}
	async withOperation(agent, client, identity, signal, dispatch) {
		const operation = {
			agent,
			client,
			identity,
			controller: new AbortController(),
			done: Promise.withResolvers()
		};
		this.active.add(operation);
		const lifetime = AbortSignal.any([
			signal,
			this.lifetime.signal,
			operation.controller.signal
		]);
		try {
			lifetime.throwIfAborted();
			const result = await dispatch(lifetime, operation);
			lifetime.throwIfAborted();
			return result;
		} catch (error) {
			if (operation.controller.signal.aborted) throw operation.controller.signal.reason;
			throw error;
		} finally {
			this.active.delete(operation);
			operation.done.resolve();
		}
	}
	/**
	* Release the disposed agent's handles while retaining its session decisions.
	* @param agent Disposed agent whose selected handles are released.
	*/
	forget(agent) {
		let removed = false;
		for (const [client, state] of this.clients) if (state.agent === agent) {
			state.offFailed();
			this.clients.delete(client);
			removed = true;
		}
		if (removed) this.notifyHandlesChanged();
	}
	permitted(selection, app) {
		if (app === void 0 || app.alwaysDeny !== void 0) return false;
		const session = app.sessions[selection.sessionId];
		return !selection.lifetime.signal.aborted && app.revoked === selection.revoked && session?.decision === "allow" && session.revision === selection.revision;
	}
	denied(identity) {
		return new NativeError("APP_ACCESS_DENIED", `User denied access to "${identity.name}". Do not use another tool to bypass this decision.`);
	}
	timedOut(identity, cause) {
		return new NativeError("APP_ACCESS_TIMED_OUT", `Approval request for "${identity.name}" timed out without a user response, so access was not granted. Do not retry Computer Use for this application on your own; use an alternative non-Computer-Use approach if appropriate, or inform the user and wait before trying again.`, { cause });
	}
	deniedAlways(identity) {
		return new NativeError("APP_ACCESS_DENIED", `User denied this and all future access to "${identity.name}". Do not use another tool to bypass this decision.`);
	}
	async denyAlways(identity, observation, signal, currentOperation, recordSelf = true) {
		const clients = /* @__PURE__ */ new Set();
		const operations = /* @__PURE__ */ new Set();
		const members = new Set([identity.id]);
		let complete = false;
		while (!complete) {
			await this.options.store.withState(signal, ({ state }) => {
				for (const [member] of matchingApplications(state.applications, {
					...observation,
					id: identity.id
				})) members.add(member);
			});
			for (const member of members) this.abortMember(member, clients, operations, void 0, currentOperation, true);
			complete = await this.withApplications([...members].sort(), signal, () => this.options.store.withState(signal, async (transaction) => {
				signal.throwIfAborted();
				if (recordSelf && !this.options.store.persistent) throw this.denied(identity);
				const applications = { ...transaction.state.applications };
				const matches = matchingApplications(applications, {
					...observation,
					id: identity.id
				});
				if (matches.some(([member]) => !members.has(member))) return false;
				let matchedSelf = false;
				for (const [member, permission] of matches) {
					if (member === identity.id) matchedSelf = true;
					const hasAllow = permission.always !== void 0 || Object.values(permission.sessions).some((session) => session.decision === "allow");
					if (!recordSelf && !hasAllow) continue;
					const { always: _always, ...rest } = permission;
					applications[member] = {
						...rest,
						revoked: permission.revoked + 1,
						sessions: Object.fromEntries(Object.entries(permission.sessions).map(([sessionId, session]) => [sessionId, session.decision === "allow" ? {
							...session,
							decision: "ask",
							revision: session.revision + 1
						} : session]))
					};
				}
				if (recordSelf) {
					const { attributes: _attributes, ...grant } = identity;
					const base = applications[identity.id] ?? this.empty();
					applications[identity.id] = {
						...base,
						revoked: matchedSelf ? base.revoked : base.revoked + 1,
						alwaysDeny: grant
					};
				}
				const updatedMatches = matchingApplications(applications, {
					...observation,
					id: identity.id
				});
				const attributes = applicationAttributes(observation, ...updatedMatches.map(([id, permission]) => ({
					id,
					attributes: permission.attributes
				})));
				for (const [member, permission] of updatedMatches) applications[member] = {
					...permission,
					attributes
				};
				await transaction.save({
					...transaction.state,
					applications
				});
				return true;
			}));
		}
		const results = await Promise.allSettled([...[...clients].map((client) => client.dispose()), ...[...operations].map((operation) => operation.done.promise)]);
		for (const result of results) if (result.status === "rejected") this.ctx.logger.error("dsh-cua helper cleanup failed after persistent denial: %s", result.reason);
	}
	abortMember(id, clients, operations, agent, exclude, permanent = false) {
		for (const [client, state] of this.clients) for (const selection of state.handles.values()) if (selection.identity.id === id && (agent === void 0 || state.agent.id === agent.id)) {
			selection.lifetime.abort(new NativeError("APP_ACCESS_REVOKED", "Application access was revoked; stop using this application"));
			clients.add(client);
		}
		for (const operation of this.active) if (operation !== exclude && operation.identity.id === id && (agent === void 0 || operation.agent.id === agent.id)) {
			operation.controller.abort(permanent ? this.deniedAlways(operation.identity) : this.denied(operation.identity));
			operations.add(operation);
			clients.add(operation.client);
		}
		if (clients.size > 0) this.notifyHandlesChanged();
	}
	invalidate(id, agent) {
		const clients = /* @__PURE__ */ new Set();
		this.abortMember(id, clients, /* @__PURE__ */ new Set(), agent);
		for (const client of clients) client.invalidate();
	}
	notifyHandlesChanged() {
		for (const listener of [...this.handleListeners]) try {
			listener();
		} catch (error) {
			this.ctx.logger.warn("dsh-cua handle listener failed: %s", error);
		}
	}
	withApplications(ids, signal, operation) {
		const [id, ...rest] = ids;
		return id === void 0 ? operation() : this.options.store.withApplication(id, signal, () => this.withApplications(rest, signal, operation));
	}
	empty() {
		return {
			revoked: 0,
			sessions: {}
		};
	}
	save(transaction, id, app, observation) {
		const applications = {
			...transaction.state.applications,
			[id]: app
		};
		const matches = matchingApplications(applications, {
			...observation,
			id
		});
		const attributes = applicationAttributes(observation, ...matches.map(([id, app]) => ({
			id,
			attributes: app.attributes
		})));
		for (const [member, permission] of matches) applications[member] = {
			...permission,
			attributes
		};
		return isDeepStrictEqual(transaction.state.applications, applications) ? Promise.resolve() : transaction.save({
			...transaction.state,
			applications
		});
	}
};
//#endregion
//#region lib/types/protocol.js
/** JSON validation shared by model tool admission and the native object facade. */
const windowId = z.string().min(1);
const pixelDimension = z.number().int().positive().max(2 ** 32 - 1);
const point = z.number().nonnegative();
const relativePoint = z.number().int().min(0).max(999);
const traversalLimit = z.number().min(1).multipleOf(1);
const nativeTraversalLimits = z.object({
	maxElements: z.number().int().min(1).max(1e4),
	maxDepth: z.number().int().min(1).max(100)
}).strict();
const app = { appHandle: z.string().min(1) };
const pointer = {
	mouseButton: z.enum([
		"left",
		"right",
		"middle"
	]).optional(),
	modifiers: z.array(z.enum([
		"command",
		"control",
		"ctrl",
		"option",
		"alt",
		"shift",
		"win",
		"fn"
	])).optional()
};
const click = {
	...pointer,
	clickCount: z.union([z.literal(1), z.literal(2)]).optional(),
	holdMs: z.number().int().nonnegative().optional().describe("Milliseconds between each mouse press and release; omitted for an ordinary click.")
};
const window = {
	...app,
	windowId
};
const jsonValue = z.json();
/** Provider-issued element reference from an accessibility observation. */
const elementId = z.string().min(1).describe("Opaque string defined by the platform provider, valid for at least the lifetime of one snapshot.");
const snapshot = {
	...app,
	windowId: windowId.optional(),
	snapshotId: z.string().min(1),
	elementId
};
const coordinate = {
	...window,
	snapshotId: z.string().min(1).optional(),
	x: point,
	y: point
};
const absoluteCoordinate = {
	...coordinate,
	relative: z.literal(false).optional().describe("Omitted or false uses pixels in the latest screenshot returned by this tool.")
};
const relativeCoordinate = {
	...coordinate,
	relative: z.literal(true).describe("Use integer thousandths of the window width and height, from 0 to 999."),
	x: relativePoint,
	y: relativePoint
};
const bounds = z.object({
	x: z.number(),
	y: z.number(),
	width: z.number().nonnegative(),
	height: z.number().nonnegative()
});
const operation = (method, params) => z.object({
	method: z.literal(method),
	params: z.object(params).strict()
}).strict();
const imageBase64 = z.string().min(1).refine((value) => Buffer$1.from(value, "base64").toString("base64") === value, { message: "Expected canonical base64 image data" });
/** Shared hover target variants. Providers may add options without replacing a target or its coordinate mode. */
const MouseMoveTargets = [
	z.object(snapshot).strict(),
	z.object(absoluteCoordinate).strict(),
	z.object(relativeCoordinate).strict()
];
const dragTargets = [z.object({
	...window,
	...pointer,
	snapshotId: z.string().min(1).optional(),
	relative: z.literal(false).optional(),
	fromX: point,
	fromY: point,
	toX: point,
	toY: point
}).strict(), z.object({
	...window,
	...pointer,
	snapshotId: z.string().min(1).optional(),
	relative: relativeCoordinate.relative,
	fromX: relativePoint,
	fromY: relativePoint,
	toX: relativePoint,
	toY: relativePoint
}).strict()];
const systemInputOption = { useSystemInput: z.boolean().optional().describe("True sends system keyboard or mouse input and presses any requested keyboard modifiers. Omitted or false uses the provider default.") };
const toggle = z.object({
	...window,
	mouseButton: pointer.mouseButton.unwrap(),
	direction: z.enum(["down", "up"])
}).strict();
function requestSchema(input) {
	return z.discriminatedUnion("method", [
		operation("getCapabilities", {}),
		operation("listApps", {}),
		operation("findApps", { query: z.string().nullable() }),
		operation("getApp", { selector: z.string().min(1) }),
		operation("launchApp", app),
		operation("activate", app),
		operation("show", {
			...app,
			windowId: windowId.optional()
		}),
		operation("listWindows", app),
		operation("getState", {
			...app,
			windowId: windowId.optional(),
			includeMenus: z.boolean().optional().describe("Expand menu contents; omitted or false shows menu-bar entries only."),
			details: z.boolean().optional().describe("Include identifiers, global native bounds and complete action names."),
			showDiff: z.boolean().optional().describe("Request changes since the previous comparable tree. Omit or pass false to request the full tree."),
			maxElements: traversalLimit.optional().describe("Maximum nodes to visit on this read. Omission uses the provider setting."),
			maxDepth: traversalLimit.optional().describe("Maximum depth to traverse on this read. Omission uses the provider setting.")
		}),
		operation("listActions", snapshot),
		operation("getActionSchema", { action: z.string().min(1) }),
		operation("performAction", {
			...snapshot,
			action: z.string().min(1),
			argument: jsonValue.optional()
		}),
		operation("invoke", snapshot),
		z.object({
			method: z.literal("toggleMouse"),
			params: toggle.extend(input)
		}).strict(),
		z.object({
			method: z.literal("mouseMove"),
			params: z.union(MouseMoveTargets.map((target) => target.extend(input)))
		}).strict(),
		z.object({
			method: z.literal("click"),
			params: z.union([
				z.object({
					...snapshot,
					...click,
					...input
				}).strict(),
				z.object({
					...absoluteCoordinate,
					...click,
					...input
				}).strict(),
				z.object({
					...relativeCoordinate,
					...click,
					...input
				}).strict()
			])
		}).strict(),
		operation("setValue", {
			...snapshot,
			value: jsonValue
		}),
		operation("selectText", {
			...snapshot,
			text: z.string().min(1),
			prefix: z.string().optional(),
			suffix: z.string().optional(),
			selectionType: z.enum([
				"text",
				"cursor_before",
				"cursor_after"
			]).optional()
		}),
		operation("typeText", {
			...app,
			windowId: windowId.optional(),
			text: z.string()
		}),
		operation("paste", {
			...app,
			windowId: windowId.optional(),
			text: z.string(),
			format: z.enum(["text", "html"]).optional()
		}),
		operation("pressKey", {
			...app,
			...input,
			windowId: windowId.optional(),
			key: z.string().min(1),
			modifiers: z.array(z.string()).optional()
		}),
		operation("sendKeyEvent", {
			...app,
			...input,
			windowId: windowId.optional(),
			key: z.string().min(1),
			direction: z.enum(["down", "up"])
		}),
		z.object({
			method: z.literal("scroll"),
			params: z.union([z.object({
				...absoluteCoordinate,
				deltaLinesX: z.number().int().min(-10).max(10),
				deltaLinesY: z.number().int().min(-10).max(10)
			}).strict(), z.object({
				...relativeCoordinate,
				deltaLinesX: z.number().int().min(-10).max(10),
				deltaLinesY: z.number().int().min(-10).max(10)
			}).strict()])
		}).strict(),
		z.object({
			method: z.literal("drag"),
			params: z.union(dragTargets.map((target) => target.extend(input)))
		}).strict(),
		operation("screenshot", window)
	]);
}
/** Portable operations for providers without explicit system-input selection. */
const Request = requestSchema({});
/** Operations for providers supporting explicit system mouse input and keyboard modifiers. */
const SystemInputRequest = requestSchema(systemInputOption);
z.object({
	durationMs: z.number().int().min(1).max(5e3),
	steps: z.number().int().min(1).max(240)
}).strict(), z.object({
	maxClipboardBytes: z.number().int().min(1024),
	pasteReadTimeoutMs: z.number().int().min(1).max(2 ** 31 - 1),
	...nativeTraversalLimits.shape
}).strict(), z.object({ maxAppMatches: z.number().int().min(1).max(1e3) }).strict();
operation("permissionStatus", {}), operation("applicationIcons", { paths: z.array(z.string().min(1)) }), operation("requestPermission", { permission: z.enum(["accessibility", "screenRecording"]) }), operation("openPermissionSettings", { permission: z.enum(["accessibility", "screenRecording"]) }), operation("getHeldInputs", {}), operation("releaseHeldInputs", {});
/** Application selection returned only after a successful app selection. */
const AppResult = z.object({
	appHandle: z.string().min(1).transform((value) => value),
	name: z.string(),
	bundleId: z.string().optional(),
	running: z.boolean()
});
const processId = z.number().int().positive().max(2 ** 31 - 1);
const appProcess = z.discriminatedUnion("isRunning", [z.object({
	isRunning: z.literal(true),
	pid: processId.optional()
}), z.object({ isRunning: z.literal(false) })]);
const appIdentity = z.string().min(1).nullable();
z.array(z.intersection(z.union([appProcess, z.object({
	isRunning: z.literal(true).default(true),
	pid: processId
})]), z.object({
	id: z.string().min(1).optional(),
	identity: appIdentity,
	name: z.string(),
	bundleId: z.string().optional()
})));
z.array(z.intersection(appProcess, z.object({
	id: z.string().min(1),
	identity: appIdentity,
	displayName: z.string()
})));
/** Current windows and their global native bounds. */
const WindowsResult = z.array(z.object({
	windowId,
	appName: z.string(),
	title: z.string(),
	bounds,
	isOnScreen: z.boolean(),
	onCurrentSpace: z.boolean().nullable()
}));
/** Observed state for the selected application or window. */
const StateResult = z.object({
	appHandle: z.string().min(1).transform((value) => value),
	windowId: windowId.nullable(),
	focusedWindowId: windowId.nullable().optional(),
	snapshotId: z.string().min(1).transform((value) => value),
	tree: z.string(),
	windows: WindowsResult,
	truncated: z.boolean(),
	hasUnreadableElements: z.boolean().optional()
});
z.array(z.string());
z.object({
	type: z.literal("object"),
	properties: z.object({ argument: z.record(z.string(), jsonValue) }).strict(),
	required: z.union([z.tuple([]), z.tuple([z.literal("argument")])]),
	additionalProperties: z.literal(false)
}).strict().transform((schema) => schema);
/** Original native PNG and platform window geometry before Host image preparation. */
const NativeScreenshotResult = z.object({
	mimeType: z.literal("image/png"),
	data: imageBase64,
	pixelWidth: pixelDimension,
	pixelHeight: pixelDimension,
	windowId,
	bounds: bounds.extend({
		width: z.number().positive(),
		height: z.number().positive()
	}),
	coordinateSpace: z.enum(["window-points", "window-pixels"])
});
NativeScreenshotResult.extend({
	mimeType: z.enum([
		"image/png",
		"image/jpeg",
		"image/webp",
		"image/gif"
	]),
	coordinateSpace: z.literal("screenshot-pixels")
});
z.object({
	platform: z.string(),
	permissions: z.object({
		accessibility: z.boolean(),
		screenRecording: z.boolean()
	}),
	/** Whether the provider supports application-level accessibility observations. */
	appLevelAccessibility: z.boolean(),
	/** Whether mouseMove, toggleMouse, click, drag, pressKey, and sendKeyEvent accept explicit system input. */
	systemInput: z.boolean().default(false),
	/** Scopes that support keyboard input. */
	keyboard: z.array(z.enum(["app", "window"])),
	sessionLocked: z.boolean().nullable(),
	methods: z.array(z.string()),
	coordinateSpace: z.literal("screenshot-pixels"),
	browser: z.literal(false)
});
/** Reports whether the provider successfully executed the requested operation. */
const ActionResult = z.object({
	/** True when the provider successfully executed the operation; false when no applicable operation was found. */
	dispatched: z.boolean(),
	/** Sampled foreground change; omitted when the provider does not sample this action, null when a requested sample was unavailable. */
	foregroundChanged: z.boolean().nullable().optional()
});
ActionResult.extend({
	hoverRoute: z.enum([
		"accessibility",
		"system-pointer",
		"window-message"
	]),
	systemPointerMoved: z.boolean()
});
ActionResult.extend({
	windowId: windowId.nullable(),
	foregroundChanged: z.boolean().nullable()
});
/** Bounded native PNG thumbnail for human presentation, excluded from model results and saved grants. */
const ApplicationIcon = z.string().max(65536).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/);
//#endregion
//#region lib/types/session-apps.js
/** How long an application stays `running` after its latest qualifying operation while an operating Session is running. */
const SESSION_APP_ACTIVE_MS = 6e4;
/** Shared empty tracked list for Sessions without recorded application operations. */
const EMPTY_TRACKED_APPS = [];
/** Shared empty wire list for Sessions without recorded application operations. */
const EMPTY_SESSION_APPS = [];
/**
* Record one admitted window or `launchApp` operation, keeping one row per `appId` in first-seen order.
* @param current - tracked applications for the owning Session before this event.
* @param event - admitted application target metadata.
* @param operatorSessionId - Session (the owning Session, or a managed descendant when owning a tree root) that dispatched the operation.
* @param time - wall-clock Unix epoch milliseconds of this operation.
* @param iconTarget - native icon lookup target from the active handle, retained only on the Host.
* @returns the next tracked application list.
*/
function recordAppAccess(current, event, operatorSessionId, time, iconTarget) {
	const known = current.findIndex((entry) => entry.appId === event.appId);
	const existing = known === -1 ? void 0 : current[known];
	const row = {
		appId: event.appId,
		appName: event.appName,
		lastUsedAt: time,
		recentOperations: {
			...existing?.recentOperations,
			[operatorSessionId]: time
		},
		iconTarget
	};
	if (existing === void 0) return [...current, row];
	return current.map((entry, index) => index === known ? row : entry);
}
/**
* Remove recent-operation records whose operator handle closed or whose operator Session was disposed.
* @param current - tracked applications for one owning Session.
* @param keep - returns true for operator records that remain valid.
* @returns the updated list, or `current` when every record remains valid.
*/
function pruneSessionAppOperations(current, keep) {
	let changed = false;
	const next = [];
	for (const entry of current) {
		const kept = {};
		let entryChanged = false;
		for (const [operatorKey, operatedAt] of Object.entries(entry.recentOperations)) if (keep(operatorKey, entry.appId)) kept[operatorKey] = operatedAt;
		else entryChanged = true;
		if (entryChanged) {
			changed = true;
			next.push({
				...entry,
				recentOperations: kept
			});
		} else next.push(entry);
	}
	return changed ? next : current;
}
/**
* Project tracked applications into wire rows with computed `running` / `done` / `inactive` status and the earliest
* timestamp at which a currently `running` application will age out of its 60-second active window.
* @param current - tracked applications for one owning Session.
* @param holders - live application handles held by this Session (and by live managed descendants when this
*   Session is a subagent tree root), grouped by Session id.
* @param isSessionRunning - checks whether an operating Session currently has an open turn.
* @param now - current wall-clock Unix epoch milliseconds.
* @returns wire rows and the next expiry timestamp in epoch ms, or undefined when no application is `running`.
*/
function projectSessionApps(current, holders, isSessionRunning, now) {
	if (current.length === 0) return {
		apps: EMPTY_SESSION_APPS,
		nextExpiryAt: void 0
	};
	let nextExpiryAt;
	return {
		apps: current.map((entry) => {
			let status = "inactive";
			let latestActiveAt;
			for (const [operatorId, applications] of holders) {
				if (!applications.has(entry.appId)) continue;
				status = "done";
				const operatedAt = entry.recentOperations[operatorId];
				if (operatedAt !== void 0 && now - operatedAt < 6e4 && isSessionRunning(operatorId) && (latestActiveAt === void 0 || operatedAt > latestActiveAt)) latestActiveAt = operatedAt;
			}
			if (latestActiveAt !== void 0) {
				status = "running";
				const expiry = latestActiveAt + SESSION_APP_ACTIVE_MS;
				if (nextExpiryAt === void 0 || expiry < nextExpiryAt) nextExpiryAt = expiry;
			}
			return {
				appId: entry.appId,
				appName: entry.appName,
				lastUsedAt: entry.lastUsedAt,
				status
			};
		}),
		nextExpiryAt
	};
}
/**
* Whether two projected wire application lists contain identical rows in the same order.
* @param left - previously published application list.
* @param right - newly projected application list.
* @returns true when both lists are field-equal.
*/
function sameSessionApps(left, right) {
	if (left.length !== right.length) return false;
	return left.every((a, index) => {
		const b = right[index];
		return a.appId === b.appId && a.appName === b.appName && a.lastUsedAt === b.lastUsedAt && a.status === b.status;
	});
}
//#endregion
//#region lib/types/access.js
var __runInitializers = function(thisArg, initializers, value) {
	var useValue = arguments.length > 2;
	for (var i = 0; i < initializers.length; i++) value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
	return useValue ? value : void 0;
};
var __esDecorate = function(ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
	function accept(f) {
		if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected");
		return f;
	}
	var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
	var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
	var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
	var _, done = false;
	for (var i = decorators.length - 1; i >= 0; i--) {
		var context = {};
		for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
		for (var p in contextIn.access) context.access[p] = contextIn.access[p];
		context.addInitializer = function(f) {
			if (done) throw new TypeError("Cannot add initializers after decoration has completed");
			extraInitializers.push(accept(f || null));
		};
		var result = (0, decorators[i])(kind === "accessor" ? {
			get: descriptor.get,
			set: descriptor.set
		} : descriptor[key], context);
		if (kind === "accessor") {
			if (result === void 0) continue;
			if (result === null || typeof result !== "object") throw new TypeError("Object expected");
			if (_ = accept(result.get)) descriptor.get = _;
			if (_ = accept(result.set)) descriptor.set = _;
			if (_ = accept(result.init)) initializers.unshift(_);
		} else if (_ = accept(result)) if (kind === "field") initializers.unshift(_);
		else descriptor[key] = _;
	}
	if (target) Object.defineProperty(target, contextIn.name, descriptor);
	done = true;
};
const EMPTY_HOLDERS = /* @__PURE__ */ new Map();
const permissionProcess = z.object({
	path: z.string().optional(),
	name: z.string().optional()
});
const macPermissionProcess = permissionProcess.extend({ pid: z.number().int().positive() });
const systemPermissions = z.discriminatedUnion("platform", [z.object({
	platform: z.literal("darwin"),
	accessibility: z.boolean(),
	screenRecording: z.boolean(),
	helper: macPermissionProcess,
	parent: macPermissionProcess,
	launchApplication: z.object({
		name: z.string().min(1),
		path: z.string().min(1),
		icon: ApplicationIcon.optional()
	}).optional()
}), z.object({
	platform: z.literal("windows"),
	sessionLocked: z.boolean().nullable(),
	captureAvailable: z.boolean(),
	elevated: z.boolean(),
	helper: permissionProcess
})]);
/** Browser controls for provider-owned native permission and application decisions. */
let CuaAccess = (() => {
	let _classSuper = TypertRemoteService;
	let _instanceExtraInitializers = [];
	let _systemInputConfiguration_decorators;
	let _setSystemInputBlocked_decorators;
	let _previewAvailable_decorators;
	let _animationsAvailable_decorators;
	let _ptcConfiguration_decorators;
	let _enablePersistentPtc_decorators;
	let _applications_decorators;
	let _systemStatus_decorators;
	let _applicationIcons_decorators;
	let _requestPermission_decorators;
	let _openSettings_decorators;
	let _revoke_decorators;
	let _sessionAppIcon_decorators;
	let _sessionApps_decorators;
	let _retryApproval_decorators;
	return class CuaAccess extends _classSuper {
		static {
			const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
			_systemInputConfiguration_decorators = [Remote];
			_setSystemInputBlocked_decorators = [Remote];
			_previewAvailable_decorators = [Remote];
			_animationsAvailable_decorators = [Remote];
			_ptcConfiguration_decorators = [Remote];
			_enablePersistentPtc_decorators = [Remote];
			_applications_decorators = [Remote];
			_systemStatus_decorators = [Remote];
			_applicationIcons_decorators = [Remote];
			_requestPermission_decorators = [Remote];
			_openSettings_decorators = [Remote];
			_revoke_decorators = [Remote];
			_sessionAppIcon_decorators = [Remote];
			_sessionApps_decorators = [Remote({ mode: "stream" })];
			_retryApproval_decorators = [Remote];
			__esDecorate(this, null, _systemInputConfiguration_decorators, {
				kind: "method",
				name: "systemInputConfiguration",
				static: false,
				private: false,
				access: {
					has: (obj) => "systemInputConfiguration" in obj,
					get: (obj) => obj.systemInputConfiguration
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _setSystemInputBlocked_decorators, {
				kind: "method",
				name: "setSystemInputBlocked",
				static: false,
				private: false,
				access: {
					has: (obj) => "setSystemInputBlocked" in obj,
					get: (obj) => obj.setSystemInputBlocked
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _previewAvailable_decorators, {
				kind: "method",
				name: "previewAvailable",
				static: false,
				private: false,
				access: {
					has: (obj) => "previewAvailable" in obj,
					get: (obj) => obj.previewAvailable
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _animationsAvailable_decorators, {
				kind: "method",
				name: "animationsAvailable",
				static: false,
				private: false,
				access: {
					has: (obj) => "animationsAvailable" in obj,
					get: (obj) => obj.animationsAvailable
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _ptcConfiguration_decorators, {
				kind: "method",
				name: "ptcConfiguration",
				static: false,
				private: false,
				access: {
					has: (obj) => "ptcConfiguration" in obj,
					get: (obj) => obj.ptcConfiguration
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _enablePersistentPtc_decorators, {
				kind: "method",
				name: "enablePersistentPtc",
				static: false,
				private: false,
				access: {
					has: (obj) => "enablePersistentPtc" in obj,
					get: (obj) => obj.enablePersistentPtc
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _applications_decorators, {
				kind: "method",
				name: "applications",
				static: false,
				private: false,
				access: {
					has: (obj) => "applications" in obj,
					get: (obj) => obj.applications
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _systemStatus_decorators, {
				kind: "method",
				name: "systemStatus",
				static: false,
				private: false,
				access: {
					has: (obj) => "systemStatus" in obj,
					get: (obj) => obj.systemStatus
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _applicationIcons_decorators, {
				kind: "method",
				name: "applicationIcons",
				static: false,
				private: false,
				access: {
					has: (obj) => "applicationIcons" in obj,
					get: (obj) => obj.applicationIcons
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _requestPermission_decorators, {
				kind: "method",
				name: "requestPermission",
				static: false,
				private: false,
				access: {
					has: (obj) => "requestPermission" in obj,
					get: (obj) => obj.requestPermission
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _openSettings_decorators, {
				kind: "method",
				name: "openSettings",
				static: false,
				private: false,
				access: {
					has: (obj) => "openSettings" in obj,
					get: (obj) => obj.openSettings
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _revoke_decorators, {
				kind: "method",
				name: "revoke",
				static: false,
				private: false,
				access: {
					has: (obj) => "revoke" in obj,
					get: (obj) => obj.revoke
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _sessionAppIcon_decorators, {
				kind: "method",
				name: "sessionAppIcon",
				static: false,
				private: false,
				access: {
					has: (obj) => "sessionAppIcon" in obj,
					get: (obj) => obj.sessionAppIcon
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _sessionApps_decorators, {
				kind: "method",
				name: "sessionApps",
				static: false,
				private: false,
				access: {
					has: (obj) => "sessionApps" in obj,
					get: (obj) => obj.sessionApps
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _retryApproval_decorators, {
				kind: "method",
				name: "retryApproval",
				static: false,
				private: false,
				access: {
					has: (obj) => "retryApproval" in obj,
					get: (obj) => obj.retryApproval
				},
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			if (_metadata) Object.defineProperty(this, Symbol.metadata, {
				enumerable: true,
				configurable: true,
				writable: true,
				value: _metadata
			});
		}
		policy = __runInitializers(this, _instanceExtraInitializers);
		control;
		permissionParameters;
		systemInputBlocked;
		systemInputEntry;
		lifetime = new AbortController();
		trackedApps = /* @__PURE__ */ new Map();
		publishedApps = /* @__PURE__ */ new Map();
		appViewers = /* @__PURE__ */ new Map();
		appStatusTimer;
		/**
		* @param ctx Provider context.
		* @param policy Application decision owner.
		* @param control Serialized native permission dispatch.
		* @param permissionParameters Provider-owned native parameters for the selected action and Client language.
		* @param systemInputBlocked Current profile setting when the provider supports explicit system input.
		* @param systemInputEntry Entry owning the applied input policy.
		*/
		constructor(ctx, policy, control, permissionParameters, systemInputBlocked, systemInputEntry) {
			super(ctx, "cuaAccess");
			this.policy = policy;
			this.control = control;
			this.permissionParameters = permissionParameters;
			this.systemInputBlocked = systemInputBlocked;
			this.systemInputEntry = systemInputEntry;
			ctx.on("cua/operation-submit", ({ sessionId, method, target }) => {
				if (target === void 0 || target.windowId === void 0 && method !== "launchApp") return;
				const agent = ctx.agents.get(sessionId);
				if (agent === void 0) return;
				const now = Date.now();
				const appsByAgent = policy.activeApplications();
				const iconTarget = appsByAgent.get(agent)?.get(target.appId);
				for (const ownerId of this.panelSessions(agent)) {
					const current = this.trackedApps.get(ownerId) ?? EMPTY_TRACKED_APPS;
					this.trackedApps.set(ownerId, recordAppAccess(current, target, sessionId, now, iconTarget));
				}
				this.reconcileAllApps(appsByAgent, now);
			});
			ctx.on("session/event", (_session, event) => {
				if ((event.type === "turn/start" || event.type === "turn/end") && this.trackedApps.size > 0) this.reconcileAllApps();
			});
			ctx.effect(() => policy.onHandlesChanged(() => {
				if (this.trackedApps.size > 0) this.reconcileAllApps();
			}), "cua-access.handles");
			ctx.on("agent/disposed", ({ agent }) => {
				const hadOwn = this.trackedApps.delete(agent.id);
				this.publishedApps.delete(agent.id);
				if (hadOwn) this.notifyAppViewers(agent.id);
				const appsByAgent = policy.activeApplications();
				if (hadOwn || appsByAgent.has(agent)) this.reconcileAllApps(appsByAgent);
			});
			ctx.effect(() => () => {
				this.lifetime.abort();
				clearTimeout(this.appStatusTimer);
				this.appStatusTimer = void 0;
				this.trackedApps.clear();
				this.publishedApps.clear();
			}, "cua-access.apps");
		}
		panelSessions(agent) {
			const rootId = this.policy.consentSession(agent);
			return rootId === agent.id ? [agent.id] : [agent.id, rootId];
		}
		isOperatorRunning(sessionId) {
			const agents = this.ctx.get("agents");
			if (agents === void 0) return false;
			const agent = agents.get(sessionId);
			return agent !== void 0 && agents.turnBoundaryOf(agent.session).openTurnStartSeq !== null;
		}
		reconcileAllApps(appsByAgent = this.policy.activeApplications(), now = Date.now()) {
			clearTimeout(this.appStatusTimer);
			this.appStatusTimer = void 0;
			if (this.trackedApps.size === 0) return;
			const panels = /* @__PURE__ */ new Map();
			for (const [agent, apps] of appsByAgent) for (const panelId of this.panelSessions(agent)) {
				if (!this.trackedApps.has(panelId)) continue;
				let holders = panels.get(panelId);
				if (holders === void 0) {
					holders = /* @__PURE__ */ new Map();
					panels.set(panelId, holders);
				}
				holders.set(agent.id, apps);
			}
			const isRunning = (sessionId) => this.isOperatorRunning(sessionId);
			let earliest;
			for (const [sessionId, current] of this.trackedApps) {
				const holders = panels.get(sessionId) ?? EMPTY_HOLDERS;
				const tracked = pruneSessionAppOperations(current, (operatorId, appId) => holders.get(operatorId)?.has(appId) === true);
				if (tracked !== current) this.trackedApps.set(sessionId, tracked);
				const { apps, nextExpiryAt } = projectSessionApps(tracked, holders, isRunning, now);
				if (nextExpiryAt !== void 0 && (earliest === void 0 || nextExpiryAt < earliest)) earliest = nextExpiryAt;
				if (sameSessionApps(this.publishedApps.get(sessionId) ?? EMPTY_SESSION_APPS, apps)) continue;
				this.publishedApps.set(sessionId, apps);
				this.notifyAppViewers(sessionId);
			}
			if (earliest !== void 0 && !this.lifetime.signal.aborted) this.appStatusTimer = setTimeout(() => {
				this.reconcileAllApps();
			}, Math.max(0, earliest - now));
		}
		notifyAppViewers(sessionId) {
			const group = this.appViewers.get(sessionId);
			if (group === void 0) return;
			for (const viewer of group) {
				viewer.dirty = true;
				viewer.wake?.();
			}
		}
		/** Read the provider policy independently of native permissions.
		* @returns The applied setting and whether the active profile can edit it. Null means unsupported.
		*/
		systemInputConfiguration() {
			const entry = this.systemInputEntry;
			return {
				blocked: this.systemInputBlocked?.() ?? null,
				writable: this.systemInputBlocked !== void 0 && entry !== void 0 && this.ctx.get("configEditor")?.entries().includes(entry) === true
			};
		}
		/** Save the input policy and reload the provider with its corresponding tool schema.
		* @param blocked Whether to prohibit explicit system input.
		* @returns Completion after profile persistence and provider reconciliation.
		*/
		async setSystemInputBlocked(blocked) {
			const editor = this.ctx.get("configEditor");
			const entry = this.systemInputEntry;
			if (this.systemInputBlocked === void 0 || !editor || !entry) throw new Error("System input has no editable provider entry");
			await editor.edit(entry, (current) => ({
				...current,
				blockSystemInput: blocked
			}));
		}
		/** Read whether a loaded plugin displays window previews.
		* @returns False hides the preference.
		*/
		previewAvailable() {
			return this.ctx.get("cuaPreviewPreference")?.available() ?? false;
		}
		/** Read whether a loaded plugin displays operation animations.
		* @returns False hides the preference.
		*/
		animationsAvailable() {
			return this.ctx.get("cuaAnimationPreference")?.available() ?? false;
		}
		/** Read PTC execution state separately from native permission checks.
		* @returns Whether the shared runtime retains memory and has an editable profile entry.
		*/
		ptcConfiguration() {
			return {
				persistent: this.ctx.get("ptcRuntime")?.retainsState === true,
				writable: this.ctx.get("configEditor")?.entries().some((entry) => entry.options.id === "ptc-runtime") ?? false
			};
		}
		/** Persist in-memory PTC execution through the existing profile editor and Loader lifecycle.
		* @returns Completion after the shared runtime reload; already-persistent runtimes are left intact.
		*/
		async enablePersistentPtc() {
			if (this.ptcConfiguration().persistent) return;
			const editor = this.ctx.get("configEditor");
			const entry = editor?.entries().find((entry) => entry.options.id === "ptc-runtime");
			if (editor === void 0 || entry === void 0) throw new Error("PTC runtime has no editable profile entry");
			await editor.edit(entry, (current) => ({
				...current,
				...resolvePersistentExecution(this.ctx.get("ptcRuntime")?.programFormat)
			}));
		}
		/**
		* Read current saved decisions without waiting for native discovery, system checks, or icons.
		* @returns Current grants, refusals, and durable-storage availability.
		*/
		applications() {
			return this.policy.status();
		}
		/**
		* Inspect system privileges independently of application decisions and icons.
		* @returns Platform-tagged access observations and native process metadata.
		*/
		async systemStatus() {
			return systemPermissions.parse(await this.control("permissionStatus", {}));
		}
		/**
		* Load presentation icons separately from application decisions.
		* @returns Optional native PNG icons keyed by saved icon target or executable path; applications without either are skipped.
		*/
		async applicationIcons() {
			const state = await this.policy.status();
			const paths = [...new Set([...state.allowedApps, ...state.blockedApps].flatMap((app) => app.iconPath !== void 0 ? [app.iconPath] : app.executablePath === void 0 ? [] : [app.executablePath]))];
			return paths.length === 0 ? {} : z.record(z.string(), ApplicationIcon).parse(await this.control("applicationIcons", { paths }));
		}
		/**
		* Request the selected system privilege through the native provider.
		* @param permission macOS privilege to request.
		* @param locale Current Client language for provider-owned permission UI.
		* @returns Current permission observations; requesting does not establish consent.
		*/
		async requestPermission(permission, locale) {
			return systemPermissions.parse(await this.control("requestPermission", this.permissionParameters("requestPermission", permission, locale)));
		}
		/**
		* Open the macOS privacy pane selected by the user.
		* @param permission Corresponding system privilege.
		* @param locale Current Client language for provider-owned recovery instructions.
		* @returns Completion after macOS accepted the open request.
		*/
		async openSettings(permission, locale) {
			z.object({ opened: z.literal(true) }).parse(await this.control("openPermissionSettings", this.permissionParameters("openPermissionSettings", permission, locale)));
		}
		/**
		* Remove saved always-allow consent so future sessions ask again without interrupting active sessions.
		* @param id Application identity displayed on the permission page.
		* @returns Completion after the saved decision is removed.
		*/
		revoke(id) {
			return this.policy.revoke(id);
		}
		/**
		* Load the icon of an application in this Session's panel. Without a live row, use the Session's saved decision.
		* @param sessionId - Session whose application icon to read.
		* @param id - Application whose icon to load.
		* @returns Native PNG data URL, or null when the application has no target or the target has no icon.
		*/
		async sessionAppIcon(sessionId, id) {
			const app = this.trackedApps.get(sessionId)?.find((entry) => entry.appId === id);
			const target = app === void 0 ? await this.policy.sessionIconTarget(sessionId, id) : app.iconTarget;
			if (target === void 0) return null;
			return z.record(z.string(), ApplicationIcon).parse(await this.control("applicationIcons", { paths: [target] }))[target] ?? null;
		}
		/**
		* Stream the applications a live Session operated on through Computer Use window or `launchApp` operations. Yields
		* the current list immediately and a replacement whenever a qualifying operation, turn start/end, handle change, or
		* Agent disposal changes it; entries are kept in memory only and do not persist across Agent disposal or Host
		* restarts.
		* @param sessionId - Session whose live applications to watch.
		* @param signal - Stream lifetime.
		* @returns Complete live application list on each change.
		*/
		async *sessionApps(sessionId, signal) {
			const lifetime = AbortSignal.any([signal, this.lifetime.signal]);
			if (lifetime.aborted) return;
			const viewer = { dirty: true };
			const wake = () => {
				viewer.wake?.();
			};
			let group = this.appViewers.get(sessionId);
			if (group === void 0) {
				group = /* @__PURE__ */ new Set();
				this.appViewers.set(sessionId, group);
			}
			group.add(viewer);
			lifetime.addEventListener("abort", wake, { once: true });
			try {
				while (!lifetime.aborted) if (viewer.dirty) {
					viewer.dirty = false;
					yield this.publishedApps.get(sessionId) ?? EMPTY_SESSION_APPS;
				} else {
					await new Promise((resolve) => {
						viewer.wake = resolve;
					});
					viewer.wake = void 0;
				}
			} finally {
				lifetime.removeEventListener("abort", wake);
				group.delete(viewer);
				if (group.size === 0) this.appViewers.delete(sessionId);
			}
		}
		/**
		* Remove saved always-deny decisions and legacy session refusals so future selections ask again without interrupting active sessions.
		* @param id Refused application displayed on the permission page.
		* @returns Completion after clearing saved denials; no permission is granted and no action is replayed.
		*/
		async retryApproval(id) {
			await this.policy.retryApproval(id);
		}
	};
})();
/**
* Install human-facing controls while keeping executor capabilities private to the provider.
* @param ctx Provider context that owns decisions and operation lifetimes.
* @param options Native transport and profile persistence.
* @returns Consent selection, guarded dispatch, selected-application lookup, and task cleanup capabilities.
*/
function installCuaAccess(ctx, options) {
	const policy = new ApplicationAccess(ctx, options);
	const lifetime = new AbortController();
	let client;
	let tail = Promise.resolve();
	const control = (method, params) => {
		lifetime.signal.throwIfAborted();
		const perform = async () => {
			lifetime.signal.throwIfAborted();
			if (client?.disposed) {
				const previous = client;
				try {
					await previous.dispose();
				} finally {
					client = void 0;
				}
			}
			lifetime.signal.throwIfAborted();
			if (!client || client.disposed) client = new NativeClient(ctx, options.native, options.createChannel);
			const current = client;
			return current.request(method, params, lifetime.signal).finally(() => {
				if (current.cleanupSettled) client = void 0;
			});
		};
		const operation = tail.then(perform, perform);
		tail = operation;
		return operation;
	};
	const dispose = ctx.effect(() => async () => {
		lifetime.abort();
		await Promise.allSettled([policy.dispose(), tail]);
		await client?.dispose();
	}, "cua-access.dispose");
	new CuaAccess(ctx, policy, control, options.permissionParameters, options.systemInputBlocked, options.systemInputEntry);
	return {
		confirmFirstUse: policy.confirmFirstUse.bind(policy),
		select: policy.select.bind(policy),
		run: policy.run.bind(policy),
		readCached: policy.readCached.bind(policy),
		selectedApplication: policy.selectedApplication.bind(policy),
		forget: policy.forget.bind(policy),
		dispose
	};
}
//#endregion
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
//#region lib/types/tool-registration.js
/** Agent-scoped raw CUA and persistent program tool registrations. */
const programDescription = "Run a TypeScript program to observe and operate desktop applications. The global cua object is ready to use; retain application and window objects across calls. Call other session tools directly outside cua_run_code. Use inspect(...values) to display selected text and images.";
/**
* Project a configured screenshot target onto one stored image.
* @param configured - Validated `screenshotTarget`.
* @param image - Durable normalized screenshot.
* @returns Maximum screenshot dimensions, with the configured byte value as both the hard limit and the soft target.
*/
function fixedScreenshotTarget(configured, image) {
	return {
		...longEdgeDimensions(image.width, image.height, configured.longEdge),
		maxImageBytes: configured.maxBytes,
		imageTargetBytes: configured.maxBytes
	};
}
/**
* Register raw CUA for Agents on the configured preset and a persistent program tool for every other Agent,
* including Agents without a preset and compositions without a preset registry.
* @param ctx Provider context owning native calls and registrations.
* @param config Validated preset selection and dedicated runtime bounds.
* @param tool Internal native tool; Agents off the configured preset can reach it only through the program.
* @param guidance Raw-tool operation instructions for the configured preset.
* @param programGuidance Operation instructions available inside cua_run_code.
* @param releaseInputs Release tracked input on cancellation or environment reset.
* @returns Exact registration disposer, draining programs before native resources can close.
*/
function installCuaTools(ctx, config, tool, guidance, programGuidance, releaseInputs) {
	const ptcBridgeUrl = JSON.stringify(new URL("../lib/bridge.js", import.meta.url).href);
	const programBridgeUrl = JSON.stringify(new URL(`./bridge${extname(new URL(import.meta.url).pathname)}`, import.meta.url).href);
	const prompt = {
		retirement: "The CUA instructions no longer apply.",
		name: CUA_PROMPT_SECTION_NAME,
		order: ctx.systemPrompt.getSectionOrder("TOOL_COMPUTER_USE")
	};
	const rawPrompt = {
		...prompt,
		text: () => {
			const runtime = ctx.get("ptcRuntime");
			if (runtime === void 0) return guidance;
			return `${guidance}

${runtime.retainsState ? "In persistent PTC, use the host-provided bridge initialization once and retain the returned objects; cua comes from that bridge and is not a preinstalled global." : "If using per-call PTC, include the bridge initialization at the start of every program before using cua; variables and objects do not persist between calls."}

${runtime.retainsState ? "Persistent" : "Per-call"} PTC initialization:

\`\`\`ts
var { connectCua } = await import(${ptcBridgeUrl});
var cua = connectCua(() => tools.cua);
\`\`\``;
		}
	};
	const register = (scope, source, instructions) => {
		const removeTool = source instanceof PtcToolRegistry ? scope.tools.include(source) : scope.tools.register(source);
		let removePrompt;
		try {
			removePrompt = scope.systemPrompt.section(instructions);
		} catch (error) {
			removeTool();
			throw error;
		}
		return () => {
			try {
				removePrompt();
			} finally {
				removeTool();
			}
		};
	};
	if (config.agentPreset === false) return register(ctx, tool, rawPrompt);
	return ctx.inject([
		"tools",
		"agents",
		"systemPrompt"
	], (base) => {
		const scopes = /* @__PURE__ */ new Map();
		let program;
		let programs;
		let closing = false;
		const modeOf = (agent) => base.get("agentPresets")?.composedPreset(agent.ctx) === config.agentPreset ? "raw" : "program";
		const sync = (agent) => {
			const mode = modeOf(agent);
			const source = mode === "raw" ? tool : program;
			let entry = scopes.get(agent);
			if (entry?.current?.source === source) return;
			if (entry?.current !== void 0) {
				entry.current.remove();
				delete entry.current;
			}
			if (source === void 0) return;
			if (entry === void 0) {
				const scope = createScope(agent.ctx, agent);
				entry = { scope };
				scopes.set(agent, entry);
				scope.ctx.effect(() => () => {
					scopes.delete(agent);
				}, "cua.agent-tools");
			}
			const remove = register(entry.scope.ctx, source, mode === "raw" ? rawPrompt : {
				...prompt,
				text: programGuidance
			});
			entry.current = {
				source,
				remove
			};
		};
		const syncAll = () => {
			for (const agent of base.agents.list()) sync(agent);
		};
		const resync = (agent) => {
			try {
				sync(agent);
			} catch (error) {
				base.logger.warn(`CUA tool scope update failed: ${String(error)}`);
			}
		};
		const resyncAll = () => {
			for (const agent of base.agents.list()) resync(agent);
		};
		base.effect(function* () {
			yield async () => {
				await Promise.all([...scopes.values()].map(({ scope }) => scope.dispose()));
			};
			const runtimeCtx = base.isolate("ptcRuntime");
			const runtime = runtimeCtx.plugin(NodePtcRuntime, {
				...config.standaloneRunCode.runtime,
				executionMode: "persistent-in-memory",
				scriptPersistence: false
			});
			yield runtime.dispose;
			const initializer = runtimeCtx.plugin({
				name: "cua-program-initializer",
				inject: ["ptcRuntime"],
				apply(owner) {
					owner.effect(function* () {
						yield owner.ptcRuntime.registerEnvironmentInitializer(`globalThis.cua = (await import(${programBridgeUrl})).connectCua(() => tools.cua);`);
						const child = owner.plugin({
							name: "cua-program-tools",
							inject: [
								"ptcRuntime",
								"tools",
								"workingDirectory"
							],
							apply(consumer) {
								const registry = new PtcToolRegistry(consumer, {
									name: "cua_run_code",
									description: programDescription,
									runtime: consumer.ptcRuntime,
									config: config.standaloneRunCode.executor
								});
								consumer.effect(() => registry.register(tool), "cua.program-binding");
								consumer.provide("cuaPrograms", {
									release: async (agent) => {
										try {
											await consumer.ptcRuntime.release(agent);
										} catch (error) {
											try {
												await releaseInputs(agent);
											} catch (cleanup) {
												throw new AggregateError([error, cleanup], `Environment release failed: ${String(error)}. Held-input cleanup failed: ${String(cleanup)}`);
											}
											throw error;
										}
										await releaseInputs(agent);
									},
									releaseInputs,
									screenshotRequestTarget: (image) => config.screenshotTarget === void 0 ? void 0 : fixedScreenshotTarget(config.screenshotTarget, image)
								});
								consumer.effect(function* () {
									yield () => {
										if (program !== registry) return;
										program = void 0;
										syncAll();
									};
									program = registry;
									syncAll();
								}, "cua.program-publication");
							}
						});
						programs = child;
						yield () => {
							programs = void 0;
						};
						yield child.dispose;
					}, "cua.environment-initializer");
				}
			});
			yield initializer.dispose;
			yield base.on("agent/created", async ({ agent }) => {
				if (closing) return;
				if (modeOf(agent) === "program") {
					if (runtime.uid !== null) await runtime.await();
					await initializer.await();
					await programs?.await();
					if (closing) return;
					if (modeOf(agent) === "program" && program === void 0) throw new Error("CUA program tool is unavailable; restore its private runtime and workingDirectory services, or reload the provider");
				}
				sync(agent);
			});
			yield base.on("agent-preset/selected", (id) => {
				const agent = base.agents.get(id);
				if (agent !== void 0) resync(agent);
			});
			yield base.inject(["agentPresets"], (registry) => {
				registry.effect(() => () => {
					if (!closing) resyncAll();
				}, "cua.preset-registry");
				resyncAll();
			}).dispose;
			yield () => {
				closing = true;
				program = void 0;
				for (const entry of scopes.values()) {
					entry.current?.remove();
					delete entry.current;
				}
			};
			syncAll();
		}, "cua.program-runtime");
	}).dispose;
}
//#endregion
//#region lib/types/coordinates.js
/** Tracks only the current window geometry and last successfully prepared screenshot. */
var CuaCoordinates = class {
	applications = /* @__PURE__ */ new Map();
	/**
	* Invalidate screenshot mappings when a window closes or changes size.
	* @param appHandle - native application selection.
	* @param windows - freshly observed windows.
	* @param windowId - selected window for a scoped observation; omission means a complete application inventory.
	*/
	observe(appHandle, windows, windowId) {
		const previous = this.applications.get(appHandle);
		const current = new Map(windowId === void 0 ? [] : previous);
		if (windowId !== void 0 && !windows.some((window) => window.windowId === windowId)) current.delete(windowId);
		for (const window of windows) {
			const { width, height } = window.bounds;
			const old = previous?.get(window.windowId);
			current.set(window.windowId, old?.width === width && old.height === height ? old : {
				width,
				height
			});
		}
		this.applications.set(appHandle, current);
	}
	/**
	* Bind the exact image delivered to the model to its native window size.
	* @param appHandle - native application selection.
	* @param windowId - selected native window.
	* @param bounds - capture-time window size in the provider’s native units.
	* @param image - encoded model-request image dimensions.
	*/
	screenshot(appHandle, windowId, bounds, image) {
		let frames = this.applications.get(appHandle);
		if (!frames) {
			frames = /* @__PURE__ */ new Map();
			this.applications.set(appHandle, frames);
		}
		frames.set(windowId, {
			width: bounds.width,
			height: bounds.height,
			image: {
				width: image.width,
				height: image.height
			}
		});
	}
	/**
	* Convert admitted coordinate arguments once, before native dispatch.
	* @param request - model request already checked by the operation schema.
	* @returns native parameters with Host-only coordinate options removed.
	*/
	parameters(request) {
		const params = request.params;
		const native = z.record(z.string(), z.json()).parse(params);
		if (!("x" in params) && !("fromX" in params)) return native;
		const frame = this.applications.get(params.appHandle)?.get(params.windowId);
		if (!frame || frame.width <= 0 || frame.height <= 0) throw new NativeError("STALE_SNAPSHOT", "Read fresh window state before coordinate input");
		const relative = params.relative === true;
		if (!relative && !frame.image) throw new NativeError("SCREENSHOT_REQUIRED", "Take a fresh screenshot before using absolute pixel coordinates");
		const convert = (value, axis) => {
			const pixels = frame.image?.[axis] ?? frame[axis];
			if (relative) return Math.min(value / 1e3 * frame[axis], Math.max(0, frame[axis] - 1));
			if (value >= pixels) throw new NativeError("INVALID_ARGUMENT", "Coordinate is outside the latest screenshot");
			return value * frame[axis] / pixels;
		};
		delete native.relative;
		if ("x" in params) {
			native.x = convert(params.x, "width");
			native.y = convert(params.y, "height");
		} else {
			native.fromX = convert(params.fromX, "width");
			native.fromY = convert(params.fromY, "height");
			native.toX = convert(params.toX, "width");
			native.toY = convert(params.toY, "height");
		}
		return native;
	}
};
//#endregion
//#region lib/types/native-observation.js
/** Host-only decoding of native window observations before tool results reach a caller. */
const NativeWindows = WindowsResult.element.extend({ cacheOnly: z.literal(true).optional() }).array();
const NativeState = StateResult.extend({ windows: NativeWindows });
/**
* Keep geometry for every live window but return only discovered or explicitly selected windows.
* @param request - Authorized observation and its expected app/window identity.
* @param result - Untrusted native reply, including any cache-only records.
* @param coordinates - The calling Agent's screenshot and coordinate cache.
* @returns Public observation with private fields removed.
*/
function observeNativeWindows(request, result, coordinates) {
	const appHandle = request.params.appHandle;
	function observe(windows, selected) {
		coordinates.observe(appHandle, windows, selected);
		return windows.flatMap(({ cacheOnly, ...window }) => !cacheOnly || window.windowId === selected ? [window] : []);
	}
	if (request.method === "listWindows") return observe(NativeWindows.parse(result));
	const state = NativeState.parse(result);
	if (state.appHandle !== appHandle || state.windowId !== (request.params.windowId ?? null)) throw new NativeError("NATIVE_PROTOCOL", "Native observation belongs to another application or window");
	return {
		...state,
		windows: observe(state.windows, request.params.windowId)
	};
}
//#endregion
//#region lib/types/index.js
/** Shared CUA tool execution, application consent, and object-runtime integration. */
/** Validate shared configuration for native providers. */
const CuaConfig = Schema.object(CuaConfigFields);
function executionAgent(execution) {
	if (!execution.agent) throw new ToolContextUnavailableError("dsh-cua requires an agent-owned execution");
	return execution.agent;
}
/**
* Describe one request issue for the model. A union that no accepted form matches lists each form's own
* issues, so the model learns which field to add or remove, such as a missing `params.y`.
* @param issue - one issue from parsing the request.
* @param base - path of the value the issue belongs to.
* @returns a single-line violation naming the field and the reason.
*/
function requestViolation(issue, base = []) {
	const path = [...base, ...issue.path];
	const field = path.length > 0 ? path.map(String).join(".") : "arguments";
	if (issue.code !== "invalid_union" || issue.errors.length === 0) return `${field}: ${issue.message}`;
	return `${field}: matches none of the accepted forms: ${issue.errors.map((form) => `(${form.map((nested) => requestViolation(nested, path)).join("; ")})`).join(" or ")}`;
}
/** Parse the tool request; refinements the parameter schema cannot express fail as argument errors. */
function parseRequest(schema, args) {
	const parsed = schema.safeParse(args);
	if (!parsed.success) throw new ToolArgsError(parsed.error.issues.map((issue) => requestViolation(issue)));
	return parsed.data;
}
/** Native cancellation after the caller cancelled keeps its diagnostic; the tool registry records it as `ABORTED`. */
/** The key or text that a keyboard operation is about to send, as the operation named it. */
function keyboardInput(method, params) {
	if ((method === "typeText" || method === "paste") && "text" in params) return {
		type: "text",
		text: params.text
	};
	if (method === "pressKey" && "key" in params) return {
		type: "key",
		key: params.key,
		modifiers: ("modifiers" in params ? params.modifiers : void 0) ?? []
	};
	if (method === "sendKeyEvent" && "key" in params && "direction" in params) return {
		type: "key",
		key: params.key,
		modifiers: [],
		direction: params.direction
	};
}
function callerCancelled(error) {
	const cancelled = new Error(error.message, { cause: error });
	cancelled.name = "AbortError";
	return cancelled;
}
const nativeDiscoveryRows = z.array(z.record(z.string(), z.json()));
/** The reply of `activate` or `show`, with the window that the provider brought to the foreground or restored. */
const ReportedWindow = z.object({ windowId: z.string().min(1).nullish() }).catchall(z.json());
/** Operations that accept the system-input option and so report an input route. */
const routedInputMethods = new Set([
	"mouseMove",
	"toggleMouse",
	"click",
	"drag",
	"pressKey",
	"sendKeyEvent"
]);
/** Native values stay available to programs; only metadata and the stored image enter model content. */
function renderResult(args, value) {
	if (args.method !== "screenshot") return [{
		type: "text",
		text: JSON.stringify(value)
	}];
	const { data: _data, mimeType: _mimeType, attachment, ...metadata } = value;
	return [{
		type: "text",
		text: JSON.stringify(metadata)
	}, {
		type: "image",
		attachment
	}];
}
/** Resolve the attachment store and the request-image target before requesting a screenshot. */
async function screenshotStore(ctx, execution, configured) {
	const attachments = ctx.get("attachments");
	if (!attachments) throw new ToolContextUnavailableError("CUA screenshots require an attachment store");
	if (configured !== void 0) return {
		attachments,
		target: (image) => fixedScreenshotTarget(configured, image)
	};
	const agent = execution.agent;
	const routed = agent.session.requestHeader()?.config;
	const provider = routed?.provider ?? agent.options.provider;
	const model = routed?.model ?? agent.options.model;
	const llm = ctx.get("llm");
	if (provider === void 0 || model === void 0 || llm === void 0) throw new ToolContextUnavailableError("CUA screenshot model route could not be resolved");
	const info = await llm.resolveModelInfo(provider, model, execution.signal);
	execution.signal.throwIfAborted();
	if (!info.inputModalities?.includes("image")) throw new NativeError("MODEL_DOES_NOT_SUPPORT_IMAGES", `CUA screenshots require model "${model}" to declare image input`);
	return {
		attachments,
		target: (image) => llm.imageRequestTarget(provider, model, image)
	};
}
function resolveApprovalTimeoutMs(ctx, approvalTimeoutMs) {
	if (approvalTimeoutMs === false || ctx.get("cuaInputPreference") === void 0) return void 0;
	return approvalTimeoutMs;
}
/**
* Install authorized CUA calls and Agent-owned native connections, and the `computer-use` skill while `offerSkill` is on.
* @param ctx - Provider context with computer-use, subprocess, tools, prompt, and Agent services.
* @param config - Validated resource limits, live application grants, and the skill switch.
* @param backend - Platform-owned executable, connection factory, and instructions.
* @returns The native connection configuration, for provider-owned connections beyond the Agent's.
*/
function installCua(ctx, config, backend) {
	const { helperPath } = backend;
	const preference = ctx.get("cuaInputPreference");
	const blocked = () => config.blockSystemInput ?? preference?.blocked.get() ?? true;
	const approvalTimeoutMs = resolveApprovalTimeoutMs(ctx, config.approvalTimeoutMs);
	const native = {
		helperPath,
		cwd: process.cwd(),
		timeoutMs: config.timeoutMs,
		axTimeoutMs: config.axTimeoutMs,
		connectTimeoutMs: config.connectTimeoutMs,
		screenshotTimeoutMs: config.screenshotTimeoutMs,
		maxRequestBytes: config.maxRequestBytes,
		maxResponseBytes: config.maxResponseBytes,
		graceMs: config.graceMs,
		textEventIntervalMs: config.textEventIntervalMs,
		maxClickHoldMs: config.maxClickHoldMs
	};
	const access = installCuaAccess(ctx, {
		systemInputBlocked: backend.capabilities.systemInput ? blocked : void 0,
		systemInputEntry: config.blockSystemInput === void 0 ? preference?.entry ?? ctx.fiber.entry : preference ? void 0 : ctx.fiber.entry,
		native,
		createChannel: backend.createChannel,
		permissionParameters: backend.permissionParameters,
		approvalTimeoutMs,
		macos: backend.capabilities.platform === "macos",
		store: new CuaPermissionStore(ctx, config.allowedApps.map((grant) => ({
			...grant,
			id: grant.id
		})), config.timeoutMs)
	});
	ctx.effect(function* () {
		yield ctx.computerUse.register(brandString("dsh-cua"));
		yield async () => {
			try {
				await access.dispose();
			} finally {
				try {
					await backend.disposeNative?.();
				} catch (error) {
					ctx.logger.error(new AggregateError([error], "dsh-cua helper cleanup failed"));
				}
			}
		};
		if (preference && config.blockSystemInput === void 0 && backend.capabilities.systemInput) {
			const runtime = ctx.plugin((scope, inputBlocked) => {
				installCuaRuntime(scope, config, backend, native, access, !inputBlocked);
			}, blocked());
			yield runtime.dispose;
			yield preference.onChange(() => {
				runtime.update(blocked(), true);
			});
		} else yield installCuaRuntime(ctx, config, backend, native, access, backend.capabilities.systemInput === true && !blocked());
	}, "dsh-cua.provider");
	if (config.offerSkill) ctx.inject(["skills"], registerComputerUseSkill);
	return native;
}
function installCuaRuntime(ctx, config, backend, native, access, systemInput) {
	const heldInputs = backend.heldInputState ? new CuaHeldInputs(ctx) : void 0;
	const systemInputControl = systemInput ? new SystemInputControl(ctx, config.requireSystemInputApproval, resolveApprovalTimeoutMs(ctx, config.approvalTimeoutMs)) : void 0;
	const requestSchema = systemInput ? SystemInputRequest : Request;
	const formatGuidance = (text) => {
		const inputGuidance = heldInputs ? withHeldInputGuidance(text) : text;
		return `${systemInput ? withSystemInputGuidance(inputGuidance) : inputGuidance}\n\nAccessibility tree defaults: maxElements=${config.maxElements}, maxDepth=${config.maxDepth}.\n\nMaximum click holdMs: ${config.maxClickHoldMs} ms.`;
	};
	const guidance = formatGuidance(backend.getGuidance("raw", systemInput));
	const programGuidance = formatGuidance(backend.getGuidance("standalone", systemInput));
	const clients = /* @__PURE__ */ new Map();
	const lifetime = new AbortController();
	const pending = /* @__PURE__ */ new Map();
	const ownerCleanups = /* @__PURE__ */ new Map();
	const closedOwners = /* @__PURE__ */ new WeakSet();
	function retire(agent, client) {
		if (clients.get(agent)?.nativeClient !== client) return;
		clients.delete(agent);
		access.forget(agent);
	}
	function ownerFor(agent) {
		if (closedOwners.has(agent) || ctx.agents.get(agent.id) !== agent) throw new ToolContextUnavailableError("dsh-cua agent has been disposed");
		const existing = ownerCleanups.get(agent);
		if (existing) return existing;
		const controller = new AbortController();
		let closing;
		const close = () => {
			closedOwners.add(agent);
			controller.abort();
			return closing ??= Promise.resolve().then(async () => {
				try {
					await clients.get(agent)?.nativeClient.dispose();
				} finally {
					await Promise.allSettled([...pending].filter(([, owner]) => owner === agent).map(([task]) => task));
					clients.delete(agent);
					access.forget(agent);
					ownerCleanups.delete(agent);
				}
			});
		};
		const owner = {
			close,
			release: agent.ctx.effect(() => close, "dsh-cua.agent"),
			signal: controller.signal
		};
		ownerCleanups.set(agent, owner);
		return owner;
	}
	return ctx.effect(function* () {
		if (heldInputs) yield* heldInputs.install();
		yield async () => {
			lifetime.abort();
			await Promise.allSettled(pending.keys());
			const owners = [...ownerCleanups.values()];
			const results = await Promise.allSettled(owners.map((owner) => owner.close()));
			const releases = await Promise.allSettled(owners.map((owner) => owner.release()));
			const errors = [];
			for (const result of [...results, ...releases]) if (result.status === "rejected") errors.push(result.reason);
			if (errors.length > 0) ctx.logger.error(new AggregateError(errors, "dsh-cua helper cleanup failed"));
		};
		/** Announce one operation and submit it to the native client; listener failures are only logged. */
		const submit = async (execution, method, params, nativeParams, signal, useSystemInput) => {
			signal.throwIfAborted();
			const client = execution.nativeClient;
			const sessionId = execution.agent.id;
			const application = "appHandle" in params ? access.selectedApplication(client, params.appHandle) : void 0;
			const windowId = "windowId" in params ? params.windowId : void 0;
			const finished = Promise.withResolvers();
			let reported = {};
			const submitted = {
				sessionId,
				method,
				finished: finished.promise,
				...application && { target: {
					appId: application.id,
					appName: application.name,
					...windowId !== void 0 && { windowId }
				} },
				...useSystemInput !== void 0 && { useSystemInput }
			};
			try {
				ctx.emit("cua/operation-submit", submitted);
			} catch (error) {
				ctx.logger.warn("cua/operation-submit listener failed: %s", error);
			}
			const observePrepare = async ({ pointer }) => {
				const input = pointer ? {
					type: "pointer",
					...pointer
				} : keyboardInput(method, params);
				try {
					await ctx.parallel("cua/operation-prepare", {
						sessionId,
						method,
						...windowId !== void 0 && { windowId },
						...input && { input }
					});
				} catch (error) {
					ctx.logger.warn("cua/operation-prepare listener failed: %s", error);
				}
			};
			const observed = ctx.events.dispatch("parallel", ["cua/operation-prepare"]).length ? observePrepare : void 0;
			try {
				const result = await client.request(method, nativeParams, signal, execution.callId, observed);
				if (method !== "activate" && method !== "show") return result;
				const reply = ReportedWindow.safeParse(result);
				if (!reply.success) return result;
				const { windowId, ...action } = reply.data;
				if (windowId) reported = { windowId };
				return method === "activate" ? action : result;
			} finally {
				finished.resolve(reported);
			}
		};
		const callNative = async (request, execution, useSystemInput, followsPress = false) => {
			const { method, params: parsedParams } = request;
			const params = execution.coordinates.parameters(request);
			const agent = execution.agent;
			const signal = execution.signal;
			signal.throwIfAborted();
			const client = execution.nativeClient;
			if (method !== "mouseMove" && !useSystemInput) delete params.useSystemInput;
			else if (useSystemInput !== void 0) params.useSystemInput = useSystemInput;
			if (heldInputs && (method === "sendKeyEvent" || method === "toggleMouse") && params.direction === "down") (await heldInputs.ready(agent)).track(client, ctx.agents.turnBoundaryOf(agent.session).openTurnStartSeq !== null);
			const nativeParams = method === "findApps" ? {
				...params,
				maxAppMatches: config.maxAppMatches
			} : method === "paste" ? {
				...params,
				maxClipboardBytes: config.maxClipboardBytes,
				pasteReadTimeoutMs: config.pasteReadTimeoutMs,
				maxElements: config.maxElements,
				maxDepth: config.maxDepth
			} : method === "getState" ? {
				maxElements: config.maxElements,
				maxDepth: config.maxDepth,
				...params
			} : method === "drag" ? {
				...params,
				durationMs: config.dragDurationMs,
				steps: config.dragSteps
			} : params;
			const inputRoute = routedInputMethods.has(method) && !followsPress ? useSystemInput === true : void 0;
			const requestNative = () => submit(execution, method, parsedParams, nativeParams, signal, inputRoute);
			const confirmRead = (request.method === "getState" || request.method === "screenshot") && request.params.windowId ? backend.windowRead?.({
				agent,
				client,
				access,
				appHandle: request.params.appHandle,
				windowId: request.params.windowId
			}) : void 0;
			if (method === "screenshot") {
				const { attachments, target } = await screenshotStore(ctx, execution, config.screenshotTarget);
				const reply = await requestNative();
				const screenshot = NativeScreenshotResult.parse(reply);
				if (screenshot.windowId !== parsedParams.windowId) throw new NativeError("NATIVE_PROTOCOL", "Native screenshot belongs to another window");
				signal.throwIfAborted();
				const stage = async (name, operation) => {
					try {
						return await operation();
					} catch (error) {
						signal.throwIfAborted();
						const code = attachments.isAttachmentError(error) ? error.code : "SCREENSHOT_IMAGE_FAILED";
						const summary = error instanceof Error ? error.message.slice(0, 300) : "Image processing failed";
						const cause = error instanceof Error && error.cause instanceof Error ? ` Cause: ${error.cause.message.slice(0, 300)}` : "";
						throw new NativeError(code, `Screenshot ${name} failed for window ${screenshot.windowId} (${screenshot.pixelWidth}x${screenshot.pixelHeight}, ${screenshot.data.length} encoded bytes): ${summary}${cause} No screenshot was delivered; capture fresh state before using image coordinates.`, { cause: error });
					}
				};
				const refs = await stage("image admission", () => admitEncodedImages(attachments, [{
					data: screenshot.data,
					mediaType: screenshot.mimeType
				}]));
				signal.throwIfAborted();
				let attachment = refs[0];
				const original = attachment.originalDimensions ?? attachment;
				if (original.width !== screenshot.pixelWidth || original.height !== screenshot.pixelHeight) throw new NativeError("NATIVE_PROTOCOL", "Native screenshot dimensions disagree with its decoded image");
				const image = await stage("model image preparation", () => attachments.readImageRequest(attachment, target(attachment), signal));
				signal.throwIfAborted();
				if (image.width !== attachment.width || image.height !== attachment.height) {
					attachment = await stage("image storage", () => attachments.saveImage({
						data: image.data,
						mediaType: image.mediaType
					}));
					signal.throwIfAborted();
				}
				execution.coordinates.screenshot(parsedParams.appHandle, screenshot.windowId, screenshot.bounds, image);
				confirmRead?.(reply);
				return {
					...screenshot,
					mimeType: image.mediaType,
					data: Buffer$1.from(image.data).toString("base64"),
					pixelWidth: image.width,
					pixelHeight: image.height,
					coordinateSpace: "screenshot-pixels",
					attachment
				};
			}
			let attended = false;
			if (method === "getApp") {
				attended = await access.confirmFirstUse(agent, signal);
				signal.throwIfAborted();
			}
			const result = method === "paste" ? await withFileLock(join(tmpdir(), "dsh-cua-system-clipboard"), requestNative, {
				waitMs: config.timeoutMs,
				signal
			}) : await requestNative();
			if (method === "getApp") {
				const prepared = AppResult.parse(result);
				const { authorization: { persistable: legacyPersistable, ...identity }, applicationIcon } = z.object({
					authorization: ApplicationAuthorizationResult.extend({ persistable: z.boolean().optional() }),
					applicationIcon: ApplicationIcon.optional()
				}).parse(result);
				await access.select(agent, client, prepared.appHandle, identity, signal, applicationIcon, legacyPersistable, attended);
				signal.throwIfAborted();
				const selected = prepared.running ? prepared : AppResult.parse(await access.run(client, prepared.appHandle, signal, (signal) => submit(execution, "launchApp", { appHandle: prepared.appHandle }, { appHandle: prepared.appHandle }, signal)));
				if (selected.appHandle !== prepared.appHandle) throw new NativeError("NATIVE_PROTOCOL", "Launched application has another handle");
				return selected;
			}
			signal.throwIfAborted();
			if ((method === "listApps" || method === "findApps") && !backend.acceptsPidSelector) return nativeDiscoveryRows.parse(result).map(({ pid: _pid, ...record }) => record);
			if (method === "getCapabilities") {
				const runtime = z.record(z.string(), z.json()).parse(result);
				const capabilities = backend.capabilities;
				return {
					...runtime,
					platform: capabilities.platform,
					systemInput,
					methods: [...capabilities.methods],
					appLevelAccessibility: capabilities.appLevelAccessibility,
					keyboard: [...capabilities.keyboard],
					browser: capabilities.browser,
					coordinateSpace: capabilities.coordinateSpace
				};
			}
			if (request.method === "getState" || request.method === "listWindows") {
				const observation = observeNativeWindows(request, result, execution.coordinates);
				confirmRead?.(result);
				return observation;
			}
			return result;
		};
		yield installCuaTools(ctx, config, {
			name: "cua",
			description: "Inspect desktop access, select an application and window, read accessibility state, capture screenshots or dispatch input. Use appHandle from getApp; verify actions by reading fresh state.",
			parameters: {
				...z.record(z.string(), z.json()).parse(z.toJSONSchema(requestSchema)),
				type: "object"
			},
			output: {
				schema: {},
				render: renderResult
			},
			async execute(args, execution) {
				const request = parseRequest(requestSchema, args);
				const agent = executionAgent(execution);
				execution.signal.throwIfAborted();
				lifetime.signal.throwIfAborted();
				const owner = ownerFor(agent);
				const inputOwner = await heldInputs?.ready(agent);
				const signal = AbortSignal.any([
					execution.signal,
					lifetime.signal,
					owner.signal,
					...inputOwner ? [inputOwner.controller.signal] : []
				]);
				signal.throwIfAborted();
				const operation = (async () => {
					const previous = clients.get(agent)?.nativeClient;
					if (previous?.disposed) {
						try {
							await previous.dispose();
						} catch (error) {
							retire(agent, previous);
							throw error;
						}
						if (!("appHandle" in request.params)) retire(agent, previous);
					}
					signal.throwIfAborted();
					let connection = clients.get(agent);
					if ("appHandle" in request.params && !connection) throw new NativeError("APP_ACCESS_REQUIRED", "Select the application with getApp before reading or controlling it");
					if (!connection) {
						connection = {
							nativeClient: new NativeClient(ctx, native, backend.createChannel, (message) => {
								ctx.logger.debug(message);
							}),
							coordinates: new CuaCoordinates()
						};
						clients.set(agent, connection);
					}
					const { nativeClient, coordinates } = connection;
					const followsPress = !!heldInputs && request.method === "toggleMouse" && request.params.direction === "up";
					const route = followsPress ? void 0 : systemInputControl?.resolve(agent, "useSystemInput" in request.params && request.params.useSystemInput === true);
					if (route?.prepare) coordinates.parameters(request);
					const dispatch = async (signal) => {
						const result = await callNative(request, {
							...execution,
							agent,
							signal,
							nativeClient,
							coordinates
						}, route?.useSystemInput, followsPress);
						signal.throwIfAborted();
						return result;
					};
					return ("appHandle" in request.params ? access.run(nativeClient, request.params.appHandle, signal, dispatch, route?.prepare) : dispatch(signal)).finally(() => {
						if (nativeClient.cleanupSettled) retire(agent, nativeClient);
					});
				})();
				pending.set(operation, agent);
				try {
					return await operation;
				} catch (error) {
					if (execution.signal.aborted && error instanceof NativeError && error.code === "NATIVE_CANCELLED") throw callerCancelled(error);
					throw error;
				} finally {
					pending.delete(operation);
				}
			}
		}, guidance, programGuidance, (agent) => heldInputs?.release(agent) ?? Promise.resolve());
	}, "dsh-cua.runtime");
}
/** Expose the switches through the standard profile configuration form. */
const Config = Schema.object({
	enabled: Schema.boolean().default(true).volatile(),
	blockSystemInput: Schema.boolean().default(true).volatile(),
	blockPreview: Schema.boolean().default(false).volatile(),
	blockAnimations: Schema.boolean().default(false).volatile()
});
/**
* Publish the profile's preferences: the input policy reloads dependent native tool registrations when the form
* changes it, while the preview and animation preferences reach plugins that display those effects.
* @param ctx The ui-cua entry context.
* @param config Validated profile settings.
*/
function apply(ctx, config) {
	const onChange = (field) => (listener) => ctx.on("loader/volatile-update", (paths) => {
		if (paths.some((path) => path[0] === field)) listener();
	});
	ctx.reflect.provide("cuaEnabled", true, () => config.enabled.get());
	onChange("enabled")(() => {
		ctx.reflect.notify(["cuaEnabled"]);
	});
	const registerable = (field, label) => {
		const consumers = /* @__PURE__ */ new Set();
		return {
			blocked: config[field],
			onChange: onChange(field),
			register: () => {
				const token = Symbol(label);
				consumers.add(token);
				return () => {
					consumers.delete(token);
				};
			},
			available: () => consumers.size > 0
		};
	};
	ctx.provide("cuaInputPreference", {
		blocked: config.blockSystemInput,
		entry: ctx.fiber.entry,
		onChange: onChange("blockSystemInput")
	});
	ctx.provide("cuaPreviewPreference", registerable("blockPreview", "cua-preview"));
	ctx.provide("cuaAnimationPreference", registerable("blockAnimations", "cua-animation"));
}
//#endregion
export { Config, CuaAccess, CuaConfig, apply, installCua };
