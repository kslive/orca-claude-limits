// Optional OMP extension. Only usage headers and timestamps go to the local cache.
// A token fingerprint pairs these observations with a configured Keychain profile.
import { createHash } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

const DIR = join(homedir(), ".cache", "orca-claude-limits");
const KEPT_HEADER = /^anthropic-ratelimit-unified-|^retry-after$/;
const LIMIT_ERROR = /rate.?limit|usage.?limit|\b429\b|exceed your account/i;

type Observed = { v: 1; at: number; status: number; headers: Record<string, string>; errorAt?: number };

export default function claudeLimits(pi: ExtensionAPI): void {
	const token = process.env.ANTHROPIC_OAUTH_TOKEN;
	if (!token?.startsWith("sk-ant-oat")) return;
	const file = join(DIR, `${createHash("sha256").update(token).digest("hex").slice(0, 16)}.json`);
	const observed: Observed = { v: 1, at: 0, status: 0, headers: {} };

	const save = () => {
		try {
			mkdirSync(DIR, { recursive: true, mode: 0o700 });
			const tmp = `${file}.${process.pid}.tmp`;
			writeFileSync(tmp, JSON.stringify(observed), { mode: 0o600 });
			renameSync(tmp, file);
		} catch {
			// нет места или прав: плагин обойдётся своими проверками
		}
	};

	const limitError = (message: string | undefined) => {
		if (!message || !LIMIT_ERROR.test(message)) return;
		observed.errorAt = Date.now();
		save();
	};

	pi.on("after_provider_response", (event, ctx) => {
		if (ctx.model?.provider !== "anthropic" || !event.headers["anthropic-ratelimit-unified-status"]) return;
		const headers: Record<string, string> = {};
		for (const [key, value] of Object.entries(event.headers)) if (KEPT_HEADER.test(key)) headers[key] = value;
		observed.at = Date.now();
		observed.status = event.status;
		observed.headers = headers;
		save();
	});

	// Отказ по лимиту приходит ошибкой, без заголовков: отмечаем время, плагин проверит аккаунт сам.
	pi.on("auto_retry_start", (event, ctx) => {
		if (ctx.model?.provider === "anthropic") limitError(event.errorMessage);
	});
	pi.on("message_end", (event) => {
		const message = event.message;
		if (message.role === "assistant" && message.provider === "anthropic" && message.stopReason === "error") {
			limitError(message.errorMessage);
		}
	});
}
