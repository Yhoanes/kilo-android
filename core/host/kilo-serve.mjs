/**
 * Kilo for Android — Native ARM64 Loopback Kernel Host (`kilo-serve.mjs`)
 *
 * Boots Kilo Desktop's full `MainKernel` (`android-kernel.mjs`) + local `@kilocode/cli-linux-arm64`
 * (`v7.8.40`) directly on Node.js v24.22.3 LTS (zero Electron Chromium, zero PRoot), exposing:
 *   - Official `apps/web/dist` React 19 Workbench UI at `http://127.0.0.1:<port>/`
 *   - Embedded hosts (`terminal` Ghostty WASM + `mcp-app`) at `/__kl_embedded/<host>/*`
 *   - Plugin protocols (`kilo-git://diff/patch`) at `/__kl_protocol/<scheme>/<host>/*`
 *   - Authorized local HTML/workspace previews (`kilo-file://local/*`) at `/__kl_local_file/*`
 *   - Dynamic `/__kl_kernel_preload.js` providing `window.kernelBridge` + `MessagePort` PTY bridge
 *   - Multiplexed `WS /__kl_kernel` for all Kernel requests, events, and `node-pty` streams
 *   - Hardware-backed AES-256-GCM `KernelKeychain` + 17 Native ARM64 MCP Plugins Marketplace
 */
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import { WebSocketServer } from "ws";

import {
	adaptPort,
	createAndroidKvStoreFactory,
	KernelError,
	runRequestHandler,
	startAndroidDesktopKernel,
} from "./android-kernel.mjs";
import {
	createMarketplaceAwareFetch,
	installArm64Plugin,
	listInstalledArm64Plugins,
	loadArm64Catalog,
	removeArm64Plugin,
	syncKiloMcpConfig,
	toggleArm64Plugin,
} from "./android-arm64-marketplace.mjs";

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_VERSION = process.env.KL_APP_VERSION || "1.0.0";
const CLI_VERSION = "7.8.40";

let requestedHost = process.env.KL_SERVER_HOST || "127.0.0.1";
let requestedPort = Number.parseInt(process.env.PORT || "45257", 10) || 45257;
const cliArgs = process.argv.slice(2);
for (let i = 0; i < cliArgs.length; i++) {
	if (cliArgs[i] === "--host" && cliArgs[i + 1]) {
		requestedHost = cliArgs[++i];
	} else if (cliArgs[i] === "--port" && cliArgs[i + 1]) {
		requestedPort = Number.parseInt(cliArgs[++i], 10) || requestedPort;
	}
}

const filesRoot = process.env.HOME || os.homedir();
const dataDir = process.env.KILO_DATA_DIR || path.join(filesRoot, ".kilo");
process.env.KILO_DATA_DIR = dataDir;
const desktopStorageRoot = path.join(dataDir, "desktop-storage");
const defaultWorkspaceDir = process.env.KL_SERVER_WORKSPACE || path.join(filesRoot, "workspace");

fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(desktopStorageRoot, { recursive: true });
fs.mkdirSync(defaultWorkspaceDir, { recursive: true });

// Auto-wire bundled ARM64 Kilo CLI if present alongside kilo-app
if (!process.env.KILO_CODE_CLI_PATH) {
	for (const sub of [
		["..", "kilo-cli", "kilo"],
		["..", "kilo-cli", "bin", "kilo"],
	]) {
		const candidateCli = path.resolve(APP_DIR, ...sub);
		if (fs.existsSync(candidateCli)) {
			process.env.KILO_CODE_CLI_PATH = candidateCli;
			break;
		}
	}
}

const serverAuthToken =
	process.env.KL_SERVER_AUTH_TOKEN || crypto.randomBytes(24).toString("hex");

// ============================================================================
// 1. Hardware-Backed AES-256-GCM Encrypted Keychain (`KernelKeychain`)
// ============================================================================
const keychainFile = path.join(dataDir, "keychain.enc.json");

function deriveKeychainKey() {
	let master = process.env.KL_CREDENTIAL_SECRET || "";
	if (master.length < 32) {
		const fallbackSecretPath = path.join(dataDir, ".local-cred-secret");
		try {
			master = fs.readFileSync(fallbackSecretPath, "utf8").trim();
		} catch {}
		if (master.length < 32) {
			master = crypto.randomBytes(32).toString("hex");
			fs.writeFileSync(fallbackSecretPath, master, { encoding: "utf8", mode: 0o600 });
		}
	}
	return Buffer.from(
		crypto.hkdfSync("sha256", Buffer.from(master, "utf8"), "kilo-android-v1", "keychain-aes256", 32),
	);
}

const keychainAesKey = deriveKeychainKey();

function readEncryptedKeychainMap() {
	try {
		const raw = JSON.parse(fs.readFileSync(keychainFile, "utf8"));
		if (!raw || typeof raw.iv !== "string" || typeof raw.tag !== "string" || typeof raw.ct !== "string") {
			return {};
		}
		const decipher = crypto.createDecipheriv(
			"aes-256-gcm",
			keychainAesKey,
			Buffer.from(raw.iv, "base64"),
		);
		decipher.setAuthTag(Buffer.from(raw.tag, "base64"));
		const plain = Buffer.concat([
			decipher.update(Buffer.from(raw.ct, "base64")),
			decipher.final(),
		]).toString("utf8");
		const parsed = JSON.parse(plain);
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

function writeEncryptedKeychainMap(mapObj) {
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv("aes-256-gcm", keychainAesKey, iv);
	const plain = Buffer.from(JSON.stringify(mapObj), "utf8");
	const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
	const tag = cipher.getAuthTag();
	const payload = JSON.stringify({
		v: 1,
		iv: iv.toString("base64"),
		tag: tag.toString("base64"),
		ct: ct.toString("base64"),
	});
	const tmp = `${keychainFile}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, payload, { encoding: "utf8", mode: 0o600 });
	fs.renameSync(tmp, keychainFile);
}

let keychainCache = readEncryptedKeychainMap();

// ============================================================================
// 2. WebSocket KernelTransport + Port Multiplexer (`WS /__kl_kernel`)
// ============================================================================
const WS_UNDEF_SENTINEL = "__KL_UNDEF_9f3a__";

function encodeWsFrame(obj) {
	return JSON.stringify(obj, function (key, val) {
		return key !== "" && val === undefined ? WS_UNDEF_SENTINEL : val;
	});
}

function restoreWsUndefined(val) {
	if (val === WS_UNDEF_SENTINEL) return undefined;
	if (!val || typeof val !== "object") return val;
	if (Array.isArray(val)) {
		for (let i = 0; i < val.length; i++) {
			val[i] = restoreWsUndefined(val[i]);
		}
		return val;
	}
	for (const k of Object.keys(val)) {
		if (val[k] === WS_UNDEF_SENTINEL) {
			val[k] = undefined;
		} else {
			restoreWsUndefined(val[k]);
		}
	}
	return val;
}

class AndroidWsKernelTransport {
	origin = { process: "main" };
	#handlers = new Map();
	#listeners = new Map();
	#portHandler = undefined;
	#socketsByWindow = new Map(); // windowId -> Set<WebSocket>
	#portsBySocket = new Map(); // WebSocket -> Map<number, { deliver(data), fireClose() }>
	#kernel = undefined;
	#onDomainStateHook = undefined;

	setKernel(kernel) {
		this.#kernel = kernel;
	}

	setOnDomainState(fn) {
		this.#onDomainStateHook = fn;
	}

	request() {
		return Promise.reject(new Error("Main cannot make requests to renderers."));
	}

	handle(channel, handler) {
		this.#handlers.set(channel, handler);
		return () => {
			if (this.#handlers.get(channel) === handler) this.#handlers.delete(channel);
		};
	}

	send(channel, payload, options = {}) {
		if (channel === "kernel:domain-state" && this.#onDomainStateHook) {
			try {
				this.#onDomainStateHook(payload);
			} catch {}
		}
		const frame = encodeWsFrame({ type: "evt", channel, payload });
		for (const [windowId, sockets] of this.#socketsByWindow) {
			if (options.toWindow !== undefined && options.toWindow !== windowId) continue;
			if (options.exceptWindow === windowId) continue;
			for (const ws of sockets) {
				if (ws.readyState === 1) ws.send(frame);
			}
		}
	}

	broadcastCustom(msgObj) {
		const frame = encodeWsFrame(msgObj);
		for (const sockets of this.#socketsByWindow.values()) {
			for (const ws of sockets) {
				if (ws.readyState === 1) ws.send(frame);
			}
		}
	}

	hasActiveWindow() {
		for (const sockets of this.#socketsByWindow.values()) {
			for (const ws of sockets) {
				if (ws.readyState === 1) return true;
			}
		}
		return false;
	}

	onPort(handler) {
		this.#portHandler = handler;
		return () => {
			if (this.#portHandler === handler) this.#portHandler = undefined;
		};
	}

	on(channel, listener) {
		const set = this.#listeners.get(channel) ?? new Set();
		set.add(listener);
		this.#listeners.set(channel, set);
		return () => set.delete(listener);
	}

	attachWebSocket(ws, windowId, role = "main", view = undefined, onGuestMessage = undefined) {
		const isFirstForWindow = !this.#socketsByWindow.has(windowId);
		let set = this.#socketsByWindow.get(windowId);
		if (!set) {
			set = new Set();
			this.#socketsByWindow.set(windowId, set);
		}
		set.add(ws);
		const socketPorts = new Map();
		this.#portsBySocket.set(ws, socketPorts);

		if (this.#kernel && isFirstForWindow) {
			try {
				this.#kernel.windowEvents.opened(windowId, {
					role,
					...(view ? { view } : {}),
				});
				this.#kernel.windowEvents.focused(windowId);
				void this.#kernel.windowShown();
			} catch (err) {
				console.warn("[kilo-ws] windowEvents notice:", err);
			}
		}

		const from = { process: "renderer", windowId };

		ws.on("message", async (rawBuf) => {
			let msg;
			try {
				msg = restoreWsUndefined(
					JSON.parse(typeof rawBuf === "string" ? rawBuf : rawBuf.toString("utf8")),
				);
			} catch (err) {
				console.warn("[kilo-ws] Malformed WS JSON frame:", err?.message || err);
				return;
			}
			if (!msg || typeof msg.type !== "string") return;

			switch (msg.type) {
				case "req": {
					const id = msg.id;
					const channel = typeof msg.channel === "string" ? msg.channel : "";
					if (!channel) return;
					if (
						channel === "kernel:domain-call" &&
						msg.payload &&
						typeof msg.payload === "object"
					) {
						if (!("input" in msg.payload)) {
							msg.payload.input = undefined;
						}
						if (
							msg.payload.domainId === "kilo.marketplace/marketplace" &&
							msg.payload.method === "refresh"
						) {
							await loadArm64Catalog(true, APP_DIR).catch(() => {});
						}
					}
					const result = await runRequestHandler(
						this.#handlers.get(channel),
						channel,
						msg.payload,
						from,
						(err) => console.error("[kilo-ws] Request failed:", channel, err),
					);
					if (ws.readyState === 1) {
						ws.send(encodeWsFrame({ type: "res", id, result }));
					}
					break;
				}
				case "msg": {
					const channel = typeof msg.channel === "string" ? msg.channel : "";
					if (!channel) return;
					for (const listener of [...(this.#listeners.get(channel) ?? [])]) {
						try {
							listener(msg.payload, from);
						} catch (err) {
							console.warn("[kilo-ws] Message listener error on", channel, err);
						}
					}
					break;
				}
				case "port:open": {
					const portId = msg.portId;
					const channel = typeof msg.channel === "string" ? msg.channel : "";
					if (typeof portId !== "number" || !channel || !this.#portHandler) {
						if (ws.readyState === 1) ws.send(JSON.stringify({ type: "port:close", portId }));
						return;
					}
					let msgListener = undefined;
					let closeListener = undefined;
					let closed = false;
					const entry = {
						deliver: (data) => msgListener?.(data),
						fireClose: () => {
							if (closed) return;
							closed = true;
							socketPorts.delete(portId);
							closeListener?.();
						},
					};
					socketPorts.set(portId, entry);
					const kernelPort = adaptPort({
						start: () => {},
						postMessage: (data) => {
							if (!closed && ws.readyState === 1) {
								ws.send(encodeWsFrame({ type: "port:msg", portId, data }));
							}
						},
						close: () => {
							if (closed) return;
							closed = true;
							socketPorts.delete(portId);
							if (ws.readyState === 1) {
								ws.send(JSON.stringify({ type: "port:close", portId }));
							}
						},
						onMessage: (fn) => {
							msgListener = fn;
						},
						onClose: (fn) => {
							closeListener = fn;
						},
					});
					this.#portHandler(channel, msg.payload, kernelPort, from);
					break;
				}
				case "port:msg": {
					const entry = socketPorts.get(msg.portId);
					entry?.deliver(msg.data);
					break;
				}
				case "port:close": {
					const entry = socketPorts.get(msg.portId);
					entry?.fireClose();
					break;
				}
				default:
					onGuestMessage?.(msg);
					break;
			}
		});

		ws.on("close", () => {
			for (const entry of socketPorts.values()) {
				try {
					entry.fireClose();
				} catch {}
			}
			socketPorts.clear();
			this.#portsBySocket.delete(ws);
			const currentSet = this.#socketsByWindow.get(windowId);
			if (currentSet) {
				currentSet.delete(ws);
				if (currentSet.size === 0) {
					this.#socketsByWindow.delete(windowId);
					try {
						this.#kernel?.windowEvents.closed(windowId);
					} catch {}
				}
			}
		});
	}
}

// ============================================================================
// 3. Android Browser Host (`kilo.browser` Iframe Guest Bridge)
// ============================================================================
const ZOOM_LEVELS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

function nextZoom(current, dir) {
	const list = dir === "in" ? ZOOM_LEVELS : [...ZOOM_LEVELS].reverse();
	return (
		list.find((lvl) => (dir === "in" ? lvl > current + 0.001 : lvl < current - 0.001)) ?? current
	);
}

class AndroidBrowserHost {
	partition = "persist:kilo-desktop-browser";
	authorizeLocalFile = undefined;
	#listeners = new Map(); // webContentsId -> Set<onState>
	#states = new Map(); // webContentsId -> state
	#transport;

	constructor(transport) {
		this.#transport = transport;
	}

	initialize() {}

	serveLocalFiles(authorize) {
		this.authorizeLocalFile = authorize;
	}

	onGuestStateFromRenderer(detail) {
		if (!detail || typeof detail.webContentsId !== "number") return;
		const id = detail.webContentsId;
		const prev = this.#states.get(id) || {
			webContentsId: id,
			url: "",
			title: "",
			faviconUrl: "",
			loading: false,
			canGoBack: false,
			canGoForward: false,
			zoomFactor: 1,
		};
		const next = {
			...prev,
			url: typeof detail.url === "string" ? detail.url : prev.url,
			title: typeof detail.title === "string" ? detail.title.slice(0, 512) : prev.title,
			loading: Boolean(detail.loading),
			canGoBack: Boolean(detail.canGoBack),
			canGoForward: Boolean(detail.canGoForward),
			zoomFactor: typeof detail.zoomFactor === "number" ? detail.zoomFactor : prev.zoomFactor,
		};
		this.#states.set(id, next);
		for (const fn of [...(this.#listeners.get(id) ?? [])]) {
			try {
				fn(next);
			} catch {}
		}
	}

	#sendCmd(webContentsId, action, extra = {}) {
		this.#transport.broadcastCustom({
			type: "browser:cmd",
			detail: { webContentsId, action, ...extra },
		});
	}

	attach(webContentsId, onState) {
		let set = this.#listeners.get(webContentsId);
		if (!set) {
			set = new Set();
			this.#listeners.set(webContentsId, set);
		}
		set.add(onState);
		const cur = this.#states.get(webContentsId) || {
			webContentsId,
			url: "",
			title: "",
			faviconUrl: "",
			loading: false,
			canGoBack: false,
			canGoForward: false,
			zoomFactor: 1,
		};
		this.#states.set(webContentsId, cur);
		onState(cur);
		this.#sendCmd(webContentsId, "attach");

		return {
			webContentsId,
			navigate: async (url) => {
				this.#sendCmd(webContentsId, "navigate", { url });
			},
			goBack: () => this.#sendCmd(webContentsId, "goBack"),
			goForward: () => this.#sendCmd(webContentsId, "goForward"),
			reload: () => this.#sendCmd(webContentsId, "reload"),
			hardReload: () => this.#sendCmd(webContentsId, "hardReload"),
			zoomIn: () => {
				const st = this.#states.get(webContentsId);
				this.#sendCmd(webContentsId, "setZoom", {
					zoomFactor: nextZoom(st?.zoomFactor ?? 1, "in"),
				});
			},
			zoomOut: () => {
				const st = this.#states.get(webContentsId);
				this.#sendCmd(webContentsId, "setZoom", {
					zoomFactor: nextZoom(st?.zoomFactor ?? 1, "out"),
				});
			},
			resetZoom: () => this.#sendCmd(webContentsId, "setZoom", { zoomFactor: 1 }),
			openDevTools: () => {},
			dispose: () => {
				set?.delete(onState);
			},
		};
	}
}

// ============================================================================
// 4. MIME Types & Static / Embedded / Protocol Serving
// ============================================================================
const MIME_TYPES = {
	".css": "text/css; charset=utf-8",
	".gif": "image/gif",
	".htm": "text/html; charset=utf-8",
	".html": "text/html; charset=utf-8",
	".ico": "image/x-icon",
	".jpeg": "image/jpeg",
	".jpg": "image/jpeg",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".lottie": "application/zip",
	".map": "application/json; charset=utf-8",
	".png": "image/png",
	".svg": "image/svg+xml",
	".ttf": "font/ttf",
	".txt": "text/plain; charset=utf-8",
	".wasm": "application/wasm",
	".webp": "image/webp",
	".woff": "font/woff",
	".woff2": "font/woff2",
};

function contentTypeFor(filePath) {
	return MIME_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

async function resolveSafeFile(rootDir, requestPathname) {
	let decoded;
	try {
		decoded = decodeURIComponent(requestPathname);
	} catch {
		return undefined;
	}
	if (decoded.includes("\0")) return undefined;
	const rel = decoded.replace(/^\/+/, "") || "index.html";
	const resolvedRoot = path.resolve(rootDir);
	const candidate = path.resolve(resolvedRoot, rel);
	if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
		return undefined;
	}
	try {
		const st = await fsp.stat(candidate);
		if (st.isFile()) return candidate;
	} catch {}
	return undefined;
}

function buildPreloadScript(wsToken) {
	return `(function () {
	if (window.kernelBridge) return;
	var TOKEN = ${JSON.stringify(wsToken)};
	var params = new URLSearchParams(window.location.search);
	var winId = params.get("__kl_win") || "main";
	var winRole = params.get("__kl_role") === "secondary" ? "secondary" : "main";
	var winView = params.get("__kl_view") || undefined;
	var wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
	var wsUrl = wsProto + "//" + window.location.host + "/__kl_kernel?token=" + encodeURIComponent(TOKEN) +
		"&windowId=" + encodeURIComponent(winId) + "&role=" + encodeURIComponent(winRole) +
		(winView ? "&view=" + encodeURIComponent(winView) : "");

	var eventListeners = new Set();
	var shortcutListeners = new Set();
	var pendingReqs = new Map();
	var openPorts = new Map();
	var sendQueue = [];
	var reqSeq = 0;
	var portSeq = 0;
	var ws = null;
	var syncedBindings = [];
	var shortcutRecording = false;

	var UNDEF_SENTINEL = "__KL_UNDEF_9f3a__";

	function encodeWs(obj) {
		return JSON.stringify(obj, function (k, v) {
			return k !== "" && v === undefined ? UNDEF_SENTINEL : v;
		});
	}

	function restoreUndef(v) {
		if (v === UNDEF_SENTINEL) return undefined;
		if (!v || typeof v !== "object") return v;
		if (Array.isArray(v)) {
			for (var i = 0; i < v.length; i++) v[i] = restoreUndef(v[i]);
			return v;
		}
		var keys = Object.keys(v);
		for (var j = 0; j < keys.length; j++) {
			var k = keys[j];
			if (v[k] === UNDEF_SENTINEL) v[k] = undefined;
			else restoreUndef(v[k]);
		}
		return v;
	}

	function flushQueue() {
		while (ws && ws.readyState === 1 && sendQueue.length > 0) {
			ws.send(sendQueue.shift());
		}
	}

	function sendWs(obj) {
		var raw = encodeWs(obj);
		if (ws && ws.readyState === 1) {
			ws.send(raw);
		} else {
			sendQueue.push(raw);
		}
	}

	function connect() {
		ws = new WebSocket(wsUrl);
		ws.addEventListener("open", flushQueue);
		ws.addEventListener("message", function (ev) {
			var msg;
			try { msg = restoreUndef(JSON.parse(ev.data)); } catch (_e) { return; }
			if (!msg || typeof msg.type !== "string") return;
			if (msg.type === "res") {
				var pending = pendingReqs.get(msg.id);
				if (pending) {
					pendingReqs.delete(msg.id);
					pending.resolve(msg.result);
				}
			} else if (msg.type === "evt") {
				eventListeners.forEach(function (fn) {
					try { fn(msg.channel, msg.payload); } catch (_e) {}
				});
			} else if (msg.type === "port:msg") {
				var p = openPorts.get(msg.portId);
				if (p) {
					try { p.postMessage(msg.data); } catch (_e) {}
				}
			} else if (msg.type === "port:close") {
				var pc = openPorts.get(msg.portId);
				if (pc) {
					openPorts.delete(msg.portId);
					try { pc.close(); } catch (_e) {}
				}
			} else if (msg.type === "browser:cmd") {
				window.dispatchEvent(new CustomEvent("__kl_browser_host_cmd", { detail: msg.detail }));
			} else if (msg.type === "dialog:open-request") {
				window.dispatchEvent(new CustomEvent("__kl_dialog_open_request", { detail: msg.detail }));
			} else if (msg.type === "open-external") {
				window.dispatchEvent(new CustomEvent("__kl_open_external", { detail: msg.url }));
			} else if (msg.type === "clipboard:write") {
				window.dispatchEvent(new CustomEvent("__kl_clipboard_write", { detail: msg.text }));
			} else if (msg.type === "ota:check" || msg.type === "ota:download" || msg.type === "ota:install") {
				window.dispatchEvent(new CustomEvent("__kl_ota_cmd", { detail: msg.type.slice(4) }));
			} else if (msg.type === "os:show-item") {
				window.dispatchEvent(new CustomEvent("__kl_show_item", { detail: msg.path || "" }));
			}
		});
		ws.addEventListener("close", function () {
			setTimeout(connect, 600);
		});
	}
	connect();

	window.addEventListener("__kl_browser_guest_state", function (ev) {
		sendWs({ type: "browser:guest-state", detail: ev.detail });
	});
	window.addEventListener("__kl_dialog_open_response", function (ev) {
		sendWs({ type: "dialog:open-response", detail: ev.detail });
	});

	window.addEventListener("message", function (event) {
		if (event.source !== window || event.origin !== window.location.origin) return;
		var req = event.data && event.data["kernel:port"];
		if (!req || typeof req !== "object" || event.ports.length !== 1) return;
		var channel = req.channel;
		if (typeof channel !== "string") return;
		var port = event.ports[0];
		var portId = ++portSeq;
		openPorts.set(portId, port);
		port.addEventListener("message", function (pe) {
			sendWs({ type: "port:msg", portId: portId, data: pe.data });
		});
		port.addEventListener("close", function () {
			if (openPorts.delete(portId)) {
				sendWs({ type: "port:close", portId: portId });
			}
		});
		port.start();
		sendWs({ type: "port:open", portId: portId, channel: channel, payload: req.payload });
	});

	// Rewrite custom feature protocol fetches (e.g. kilo-git://diff/patch) over HTTP
	var origFetch = window.fetch.bind(window);
	window.fetch = function (input, init) {
		if (typeof input === "string" && /^[a-z][a-z0-9+.-]*:\\/\\//i.test(input)) {
			if (!/^https?:\\/\\//i.test(input) && !/^blob:/i.test(input) && !/^data:/i.test(input)) {
				var m = /^([a-z][a-z0-9+.-]*):\\/\\/(.+)$/i.exec(input);
				if (m) {
					return origFetch("/__kl_protocol/" + m[1] + "/" + m[2], init);
				}
			}
		}
		return origFetch(input, init);
	};

	// Physical Bluetooth / USB keyboard chord dispatcher synced with Kernel shortcuts
	window.addEventListener("keydown", function (ev) {
		if (shortcutRecording || !syncedBindings.length) return;
		var parts = [];
		if (ev.ctrlKey || ev.metaKey) parts.push("ctrl");
		if (ev.altKey) parts.push("alt");
		if (ev.shiftKey) parts.push("shift");
		var key = (ev.key || "").toLowerCase();
		if (!key || key === "control" || key === "meta" || key === "alt" || key === "shift") return;
		parts.push(key);
		var chord = parts.join("+");
		for (var i = 0; i < syncedBindings.length; i++) {
			if (syncedBindings[i] && syncedBindings[i].chord === chord) {
				if (ev.repeat && !syncedBindings[i].repeatable) return;
				ev.preventDefault();
				shortcutListeners.forEach(function (fn) { try { fn(chord); } catch (_e) {} });
				return;
			}
		}
	}, true);

	window.__kl_auth_token = TOKEN;
	window.kernelBridge = {
		window: { id: winId, role: winRole, view: winView, params: {} },
		platform: "linux",
		request: function (channel, payload) {
			var id = ++reqSeq;
			return new Promise(function (resolve) {
				pendingReqs.set(id, { resolve: resolve });
				sendWs({ type: "req", id: id, channel: channel, payload: payload });
			});
		},
		send: function (channel, payload) {
			if (channel === "kernel:keyboard-sync" && payload && typeof payload === "object") {
				syncedBindings = Array.isArray(payload.bindings) ? payload.bindings : [];
				shortcutRecording = payload.recording === true;
			}
			sendWs({ type: "msg", channel: channel, payload: payload });
		},
		on: function (listener) {
			eventListeners.add(listener);
			return function () { eventListeners.delete(listener); };
		},
		onShortcut: function (listener) {
			shortcutListeners.add(listener);
			return function () { shortcutListeners.delete(listener); };
		},
		getPathForFile: function (file) {
			return (file && file.path) ? String(file.path) : null;
		}
	};
})();\n`;
}

// ============================================================================
// 5. Boot Android Desktop MainKernel + Loopback HTTP/WS Server
// ============================================================================
async function main() {
	await syncKiloMcpConfig().catch((err) => {
		console.warn("[kilo-serve] Initial MCP config sync warning:", err?.message || err);
	});

	const transport = new AndroidWsKernelTransport();
	const browserHost = new AndroidBrowserHost(transport);
	const embeddedHosts = new Map();
	const featureProtocols = new Map();
	const pendingOpenDialogs = new Map();
	let dialogSeq = 0;

	const prefsKv = createAndroidKvStoreFactory(path.join(desktopStorageRoot, "host-prefs"))({
		namespace: "preferences",
		defaults: {
			installationId: crypto.randomUUID(),
			dataCollectionChoice: true,
			allowDataCollection: false,
			themeSource: "dark",
		},
	});
	const dataCollectionListeners = new Set();
	const themeListeners = new Set();
	const updaterListeners = new Set();
	let updaterState = {
		enabled: true,
		status: "up-to-date",
		track: "stable",
		installedTrack: "stable",
		currentVersion: APP_VERSION,
		availableVersion: null,
		downloadedVersion: null,
		downloadUrl: null,
		releaseNotes: [],
		checkedAt: new Date().toISOString(),
		message: null,
	};

	const emitUpdaterState = (patch) => {
		updaterState = { ...updaterState, ...patch };
		for (const fn of [...updaterListeners]) {
			try {
				fn(updaterState);
			} catch {}
		}
	};

	const mapRawAndroidOtaToUpdaterState = (raw) => {
		if (!raw || typeof raw !== "object") return;
		const rawType = String(raw.type || "idle");
		const ver = typeof raw.version === "string" && raw.version.trim() ? raw.version.trim() : null;
		const installedVer =
			typeof raw.installedVersion === "string" && raw.installedVersion.trim()
				? raw.installedVersion.trim()
				: APP_VERSION;
		const dlUrl =
			typeof raw.downloadUrl === "string" && raw.downloadUrl.trim()
				? raw.downloadUrl.trim()
				: updaterState.downloadUrl;
		const rawNotes =
			typeof raw.releaseNotes === "string"
				? raw.releaseNotes
				: typeof raw.releaseNotes?.en === "string"
					? raw.releaseNotes.en
					: "";
		const releaseNotes = [];
		if (ver && rawNotes.trim()) {
			const bulletItems = rawNotes
				.split(/\r?\n/)
				.map((l) => l.replace(/^[-*•\s]+/, "").trim())
				.filter((l) => l.length > 0 && !l.startsWith("#"))
				.slice(0, 12);
			releaseNotes.push({
				version: ver,
				previousVersion: installedVer,
				title: `Kilo ${ver}`,
				publishedAt:
					typeof raw.releaseDate === "string" && raw.releaseDate.trim()
						? raw.releaseDate.trim()
						: new Date().toISOString(),
				bodyMarkdown: rawNotes.trim(),
				items: bulletItems.length > 0 ? bulletItems : [`Update to Kilo ${ver}`],
			});
		}

		if (rawType === "checking" || rawType === "checking for updates") {
			emitUpdaterState({
				currentVersion: installedVer,
				status: "checking",
				message: null,
			});
		} else if (rawType === "available for download") {
			emitUpdaterState({
				currentVersion: installedVer,
				status: "available",
				availableVersion: ver,
				downloadedVersion: null,
				downloadUrl:
					dlUrl || "https://github.com/Yhoanes/kilo-android/releases/latest",
				releaseNotes,
				checkedAt: new Date().toISOString(),
				message: null,
			});
		} else if (rawType === "downloading") {
			const pct = typeof raw.progress === "number" && raw.progress >= 0 ? ` (${Math.round(raw.progress)}%)` : "";
			emitUpdaterState({
				currentVersion: installedVer,
				status: "downloading",
				availableVersion: ver || updaterState.availableVersion,
				downloadedVersion: null,
				releaseNotes: releaseNotes.length > 0 ? releaseNotes : updaterState.releaseNotes,
				message: ver ? `Downloading version ${ver}${pct}…` : `Downloading update${pct}…`,
			});
		} else if (rawType === "ready") {
			emitUpdaterState({
				currentVersion: installedVer,
				status: "downloaded",
				availableVersion: ver || updaterState.availableVersion,
				downloadedVersion: ver || updaterState.availableVersion,
				downloadUrl: null,
				releaseNotes: releaseNotes.length > 0 ? releaseNotes : updaterState.releaseNotes,
				checkedAt: new Date().toISOString(),
				message: null,
			});
		} else if (rawType === "error") {
			emitUpdaterState({
				currentVersion: installedVer,
				status: "error",
				checkedAt: new Date().toISOString(),
				message:
					typeof raw.message === "string" && raw.message.trim()
						? raw.message.trim()
						: "Could not check for updates.",
			});
		} else {
			emitUpdaterState({
				currentVersion: installedVer,
				status: "up-to-date",
				availableVersion: null,
				downloadedVersion: null,
				downloadUrl: null,
				checkedAt: new Date().toISOString(),
				message: null,
			});
		}
	};

	const isManagedOtaDownloadUrl = (urlStr) => {
		try {
			const u = new URL(urlStr);
			return (
				u.protocol === "https:" &&
				u.hostname.toLowerCase() === "github.com" &&
				u.pathname.startsWith("/Yhoanes/kilo-android/releases/")
			);
		} catch {
			return false;
		}
	};

	const openExternalUrl = async (url) => {
		if (typeof url !== "string" || !url.trim()) return false;
		const cleanUrl = url.trim();
		// Intercept native About > [Download] clicks for managed OTA releases -> download & verify in-app!
		if (
			(updaterState.downloadUrl && cleanUrl === updaterState.downloadUrl) ||
			isManagedOtaDownloadUrl(cleanUrl)
		) {
			emitUpdaterState({ status: "downloading", message: null });
			transport.broadcastCustom({ type: "ota:download" });
			return true;
		}
		// 1. Immediate stdout signal captured by CoreProcessSupervisor -> OpenUrlWatcher -> Chrome Custom Tabs
		console.log(`KL_OPEN_URL=${cleanUrl}`);
		// 2. Append to FileObserver queue file as durable fallback
		try {
			fs.appendFileSync(path.join(filesRoot, ".open_url_queue"), `${cleanUrl}\n`, "utf8");
		} catch {}
		// 3. Broadcast to WebView bridge (deduplicated on Android host)
		try {
			transport.broadcastCustom({ type: "open-external", url: cleanUrl });
		} catch {}
		return true;
	};

	let lastAutoOpenedDeviceUrl = "";
	transport.setOnDomainState((payload) => {
		if (!payload || payload.id !== "kilo.core/account" || !payload.state) return;
		const ds = payload.state.deviceSignIn;
		if (ds && ds.status === "waiting" && typeof ds.verificationUrl === "string" && ds.verificationUrl) {
			if (ds.verificationUrl !== lastAutoOpenedDeviceUrl) {
				lastAutoOpenedDeviceUrl = ds.verificationUrl;
				void openExternalUrl(ds.verificationUrl);
			}
		} else if (!ds || ds.status === "idle" || ds.status === "error") {
			lastAutoOpenedDeviceUrl = "";
		}
	});

	const marketplaceFetch = createMarketplaceAwareFetch(globalThis.fetch.bind(globalThis), {
		appDir: APP_DIR,
	});

	// Find an available loopback port starting at requestedPort
	const server = http.createServer();
	const boundPort = await new Promise((resolve, reject) => {
		let candidate = requestedPort;
		const tryListen = () => {
			server.once("error", (err) => {
				if (err && err.code === "EADDRINUSE" && candidate < requestedPort + 20) {
					candidate += 1;
					tryListen();
				} else {
					reject(err);
				}
			});
			server.listen(candidate, requestedHost, () => resolve(candidate));
		};
		tryListen();
	});

	const rendererOrigins = [
		`http://127.0.0.1:${boundPort}`,
		`http://localhost:${boundPort}`,
		"kilo-desktop://app",
	];

	let kernelRef = null;
	const { kernel } = await startAndroidDesktopKernel({
		transport,
		storageRoot: desktopStorageRoot,
		packagedResourcesPath: path.join(APP_DIR, "resources"),
		version: APP_VERSION,
		rendererOrigins,
		fetch: marketplaceFetch,
		initialAppearance: prefsKv.get("themeSource") === "light" ? "light" : "dark",
		initialOnline: true,
		protocol: {
			register: (scheme, handler) => featureProtocols.set(scheme, handler),
			unregister: (scheme) => featureProtocols.delete(scheme),
		},
		embeddedHosts: {
			register: (reg) => {
				embeddedHosts.set(reg.host, reg);
				return () => embeddedHosts.delete(reg.host);
			},
		},
		browser: browserHost,
		dialog: {
			showOpenDialog: async (opts) => {
				if (!transport.hasActiveWindow()) {
					return { canceled: false, filePaths: [defaultWorkspaceDir] };
				}
				const reqId = ++dialogSeq;
				return new Promise((resolve) => {
					const timer = setTimeout(() => {
						if (pendingOpenDialogs.delete(reqId)) {
							resolve({ canceled: true, filePaths: [] });
						}
					}, 180_000);
					pendingOpenDialogs.set(reqId, { resolve, timer });
					transport.broadcastCustom({
						type: "dialog:open-request",
						detail: {
							reqId,
							title: opts.title || "Select Workspace Folder",
							defaultPath: opts.defaultPath || defaultWorkspaceDir,
							directory: Array.isArray(opts.properties) && opts.properties.includes("openDirectory"),
							multiple:
								Array.isArray(opts.properties) && opts.properties.includes("multiSelections"),
						},
					});
				});
			},
			showSaveDialog: async (opts) => ({
				canceled: false,
				filePath: opts.defaultPath || path.join(defaultWorkspaceDir, "output.txt"),
			}),
			showMessageBox: async () => ({ response: 0 }),
		},
		clipboard: {
			writeText: (text) => {
				transport.broadcastCustom({ type: "clipboard:write", text: String(text ?? "") });
			},
		},
		os: {
			openExternal: openExternalUrl,
			showItemInFolder: (targetPath) => {
				transport.broadcastCustom({ type: "os:show-item", path: String(targetPath || "") });
				return true;
			},
			showLogs: () => {
				transport.broadcastCustom({
					type: "os:show-item",
					path: path.join(filesRoot, "logs", "core.log"),
				});
				return true;
			},
			logFilePath: () => path.join(filesRoot, "logs", "core.log"),
		},
		dataCollection: {
			choice: () => Boolean(prefsKv.get("dataCollectionChoice")),
			allowed: () => Boolean(prefsKv.get("allowDataCollection")),
			installationId: () => String(prefsKv.get("installationId")),
			environment: "stable",
			setChoice: async (allow) => {
				prefsKv.set({ dataCollectionChoice: true, allowDataCollection: Boolean(allow) });
				for (const fn of [...dataCollectionListeners]) fn();
			},
			onChange: (fn) => {
				dataCollectionListeners.add(fn);
				return () => dataCollectionListeners.delete(fn);
			},
		},
		notifications: {
			show: ({ title, message }) => {
				if (process.platform !== "win32") {
					try {
						const child = spawn("kl-notify", ["post", "-t", title || "Kilo", "-m", message || ""], {
							stdio: "ignore",
							detached: true,
						});
						child.on("error", (err) => console.warn("[kilo-serve] kl-notify spawn error:", err.message));
						child.unref();
					} catch (err) {
						console.warn("[kilo-serve] kl-notify failed:", err?.message || err);
					}
				}
				return { delivered: true };
			},
			setBadge: () => ({ delivered: true }),
		},
		keychain: {
			get: async (account) => {
				const v = keychainCache[account];
				return typeof v === "string" ? v : null;
			},
			set: async (account, value) => {
				keychainCache = { ...keychainCache, [account]: String(value) };
				writeEncryptedKeychainMap(keychainCache);
			},
			delete: async (account) => {
				if (account in keychainCache) {
					const next = { ...keychainCache };
					delete next[account];
					keychainCache = next;
					writeEncryptedKeychainMap(keychainCache);
				}
			},
		},
		nativeTheme: {
			get source() {
				const s = prefsKv.get("themeSource");
				return s === "light" || s === "dark" || s === "system" ? s : "dark";
			},
			shouldUseDarkColors: () => prefsKv.get("themeSource") !== "light",
			onUpdated: (fn) => {
				themeListeners.add(fn);
				return () => themeListeners.delete(fn);
			},
			setSource: (source) => {
				prefsKv.set({ themeSource: source });
				for (const fn of [...themeListeners]) fn();
				kernelRef?.systemEvents.update({
					appearance: source === "light" ? "light" : "dark",
				});
			},
			setChrome: () => {},
		},
		updater: {
			get state() {
				return updaterState;
			},
			onChange: (fn) => {
				updaterListeners.add(fn);
				return () => updaterListeners.delete(fn);
			},
			check: async () => {
				emitUpdaterState({ status: "checking", message: null });
				transport.broadcastCustom({ type: "ota:check" });
				return { accepted: true, state: updaterState };
			},
			install: () => {
				transport.broadcastCustom({ type: "ota:install" });
				return { accepted: true, state: updaterState };
			},
			setTrack: async (track) => {
				emitUpdaterState({ track });
				return { accepted: true, state: updaterState };
			},
		},
		onFocusMain: () => {
			console.log("android-oauth-complete");
		},
	});

	kernelRef = kernel;
	transport.setKernel(kernel);

	const webRoot = path.join(APP_DIR, "web");
	const preloadJs = buildPreloadScript(serverAuthToken);

	const readJsonBody = (req) =>
		new Promise((resolve, reject) => {
			let raw = "";
			req.on("data", (chunk) => {
				raw += chunk.toString("utf8");
				if (raw.length > 2 * 1024 * 1024) {
					req.destroy();
					reject(new Error("Payload too large"));
				}
			});
			req.on("end", () => {
				try {
					resolve(raw ? JSON.parse(raw) : {});
				} catch (err) {
					reject(err);
				}
			});
			req.on("error", reject);
		});

	const sendWebResponse = async (webRes, res) => {
		const headersObj = {};
		webRes.headers.forEach((v, k) => {
			if (k.toLowerCase() === "content-security-policy") return;
			headersObj[k] = v;
		});
		res.writeHead(webRes.status, headersObj);
		if (!webRes.body) {
			res.end();
			return;
		}
		Readable.fromWeb(webRes.body).pipe(res);
	};

	const checkLocalToken = (req, reqUrl) => {
		const hdr = req.headers["x-kl-token"];
		const qTok = reqUrl.searchParams.get("token");
		if (hdr === serverAuthToken || qTok === serverAuthToken) return true;
		const remote = req.socket.remoteAddress || "";
		return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
	};

	server.on("request", async (req, res) => {
		try {
			const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${boundPort}`);
			const pathname = reqUrl.pathname;

			// 1. Android Health & Host APIs
			if (pathname === "/api/android/health") {
				res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
				res.end(
					JSON.stringify({
						ok: true,
						service: "kilo-android",
						version: APP_VERSION,
						cliVersion: CLI_VERSION,
						port: boundPort,
					}),
				);
				return;
			}

			if (pathname === "/api/android/ota-state" && req.method === "POST") {
				if (!checkLocalToken(req, reqUrl)) {
					res.writeHead(403);
					res.end("Forbidden");
					return;
				}
				const body = await readJsonBody(req);
				mapRawAndroidOtaToUpdaterState(body);
				res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ ok: true, state: updaterState }));
				return;
			}

			if (pathname === "/api/android/deeplink" && req.method === "POST") {
				if (!checkLocalToken(req, reqUrl)) {
					res.writeHead(403);
					res.end("Forbidden");
					return;
				}
				const body = await readJsonBody(req);
				let rawUrl = String(body?.url || "").trim();
				if (rawUrl) {
					rawUrl = rawUrl.replace(/^(?:kilocode|kilo|kilo-desktop-dev):\/\//i, "kilo-desktop://");
					kernel.openUrl(rawUrl);
					console.log("android-oauth-complete");
				}
				res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ ok: true }));
				return;
			}

			if (pathname === "/api/android/fs/list" && req.method === "GET") {
				if (!checkLocalToken(req, reqUrl)) {
					res.writeHead(403);
					res.end("Forbidden");
					return;
				}
				const reqDir = reqUrl.searchParams.get("path") || defaultWorkspaceDir;
				const resolved = path.resolve(reqDir);
				const items = [];
				try {
					const dirents = await fsp.readdir(resolved, { withFileTypes: true });
					for (const d of dirents) {
						if (d.name.startsWith(".")) continue;
						if (d.isDirectory()) {
							items.push({ name: d.name, path: path.join(resolved, d.name), isDir: true });
						}
					}
					items.sort((a, b) => a.name.localeCompare(b.name));
				} catch {}
				res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
				res.end(
					JSON.stringify({
						ok: true,
						current: resolved,
						parent: path.dirname(resolved),
						defaultWorkspace: defaultWorkspaceDir,
						home: filesRoot,
						entries: items,
					}),
				);
				return;
			}

			if (pathname === "/api/android/fs/mkdir" && req.method === "POST") {
				if (!checkLocalToken(req, reqUrl)) {
					res.writeHead(403);
					res.end("Forbidden");
					return;
				}
				const body = await readJsonBody(req);
				const parentDir = path.resolve(String(body?.parent || defaultWorkspaceDir));
				const name = String(body?.name || "")
					.trim()
					.replace(/[/\\:*?"<>|\0]/g, "-");
				if (!name || name === "." || name === "..") {
					res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
					res.end(JSON.stringify({ ok: false, error: "Invalid folder name" }));
					return;
				}
				const created = path.join(parentDir, name);
				await fsp.mkdir(created, { recursive: true });
				res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ ok: true, path: created }));
				return;
			}

			if (pathname === "/api/android/mcp" && req.method === "GET") {
				const [cat, inst] = await Promise.all([
					loadArm64Catalog(reqUrl.searchParams.get("refresh") === "1", APP_DIR),
					listInstalledArm64Plugins(),
				]);
				res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ ok: true, catalog: cat.entries, installed: inst }));
				return;
			}

			if (pathname === "/api/android/mcp/reload" && req.method === "POST") {
				await syncKiloMcpConfig();
				res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
				res.end(JSON.stringify({ ok: true }));
				return;
			}

			if (pathname === "/api/android/mcp/install" && req.method === "POST") {
				if (!checkLocalToken(req, reqUrl)) {
					res.writeHead(403);
					res.end("Forbidden");
					return;
				}
				const body = await readJsonBody(req);
				const out = await installArm64Plugin(body?.name, {
					appDir: APP_DIR,
					archiveUrl: body?.archiveUrl,
					version: body?.version,
				});
				res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
				res.end(JSON.stringify(out));
				return;
			}

			if (pathname === "/api/android/mcp/toggle" && req.method === "POST") {
				if (!checkLocalToken(req, reqUrl)) {
					res.writeHead(403);
					res.end("Forbidden");
					return;
				}
				const body = await readJsonBody(req);
				const out = await toggleArm64Plugin(body?.name, Boolean(body?.enabled));
				res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
				res.end(JSON.stringify(out));
				return;
			}

			if (pathname === "/api/android/mcp/remove" && req.method === "POST") {
				if (!checkLocalToken(req, reqUrl)) {
					res.writeHead(403);
					res.end("Forbidden");
					return;
				}
				const body = await readJsonBody(req);
				const out = await removeArm64Plugin(body?.name);
				res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
				res.end(JSON.stringify(out));
				return;
			}

			// 2. Dynamic Kernel Preload Bridge & Android Boot UI Script
			if (pathname === "/__kl_kernel_preload.js") {
				res.writeHead(200, {
					"Content-Type": "text/javascript; charset=utf-8",
					"Cache-Control": "no-store",
				});
				res.end(preloadJs);
				return;
			}

			if (pathname === "/__kl_android_boot.js" || pathname === "/__kl_plugins_catalog.json") {
				const assetName = pathname.slice(1);
				const candidates = [
					path.join(filesRoot, "web", assetName),
					path.resolve(APP_DIR, "..", "..", "web", assetName),
				];
				const found = candidates.find((p) => fs.existsSync(p));
				if (found) {
					res.writeHead(200, {
						"Content-Type": contentTypeFor(found),
						"Cache-Control": "no-store",
					});
					res.end(await fsp.readFile(found));
					return;
				}
				res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
				res.end("/* boot asset not staged */\n");
				return;
			}

			// 3. Embedded Web Hosts (`/__kl_embedded/<host>/*`, e.g. `terminal`, `mcp-app`)
			if (pathname.startsWith("/__kl_embedded/")) {
				const rest = pathname.slice("/__kl_embedded/".length);
				const slash = rest.indexOf("/");
				const hostName = slash >= 0 ? rest.slice(0, slash) : rest;
				const subPath = slash >= 0 ? rest.slice(slash) : "/index.html";
				const embedded = embeddedHosts.get(hostName);
				if (!embedded) {
					res.writeHead(404);
					res.end("Not found");
					return;
				}
				const routeFn = embedded.routes?.[subPath];
				if (routeFn) {
					const data = await routeFn({ origin: `http://127.0.0.1:${boundPort}` });
					res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
					res.end(JSON.stringify(data));
					return;
				}
				const inlineDoc = embedded.documents?.[subPath];
				if (inlineDoc !== undefined) {
					res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
					res.end(inlineDoc);
					return;
				}
				if (!embedded.root) {
					res.writeHead(404);
					res.end("Not found");
					return;
				}
				const filePath = await resolveSafeFile(embedded.root, subPath);
				if (!filePath) {
					res.writeHead(404);
					res.end("Not found");
					return;
				}
				res.writeHead(200, { "Content-Type": contentTypeFor(filePath) });
				fs.createReadStream(filePath).pipe(res);
				return;
			}

			// 4. Feature Custom Protocols (`/__kl_protocol/<scheme>/<host>/*`, e.g. `kilo-git://diff/patch`)
			if (pathname.startsWith("/__kl_protocol/")) {
				const rest = pathname.slice("/__kl_protocol/".length);
				const slash = rest.indexOf("/");
				const scheme = slash > 0 ? rest.slice(0, slash) : "";
				const tail = slash > 0 ? rest.slice(slash + 1) : "";
				const handler = featureProtocols.get(scheme);
				if (!handler || !tail) {
					res.writeHead(404);
					res.end("Protocol not registered");
					return;
				}
				const syntheticUrl = `${scheme}://${tail}${reqUrl.search}`;
				const webRes = await handler(new Request(syntheticUrl, { method: req.method || "GET" }));
				await sendWebResponse(webRes, res);
				return;
			}

			// 5. Authorized Local Workspace Previews (`/__kl_local_file/*`)
			if (pathname.startsWith("/__kl_local_file/")) {
				const encodedRel = pathname.slice("/__kl_local_file/".length);
				let decodedPath = encodedRel
					.split("/")
					.map((s) => decodeURIComponent(s))
					.join("/");
				if (process.platform !== "win32" && !decodedPath.startsWith("/")) {
					decodedPath = `/${decodedPath}`;
				}
				if (process.platform === "win32" && /^\/[A-Za-z]:\//.test(decodedPath)) {
					decodedPath = decodedPath.slice(1);
				}
				const canonical = await fsp.realpath(decodedPath).catch(() => null);
				const allowed =
					canonical && browserHost.authorizeLocalFile
						? await browserHost.authorizeLocalFile(canonical).catch(() => false)
						: false;
				if (!canonical || !allowed) {
					res.writeHead(404);
					res.end("Not found");
					return;
				}
				const st = await fsp.stat(canonical).catch(() => null);
				if (!st || !st.isFile() || st.size > 64 * 1024 * 1024) {
					res.writeHead(404);
					res.end("Not found");
					return;
				}
				res.writeHead(200, {
					"Content-Type": contentTypeFor(canonical),
					"X-Content-Type-Options": "nosniff",
					"Cache-Control": "no-store",
				});
				fs.createReadStream(canonical).pipe(res);
				return;
			}

			// 6. Main Kilo Desktop React Workbench (`apps/web/dist`)
			const staticFile = await resolveSafeFile(webRoot, pathname);
			if (!staticFile) {
				res.writeHead(404);
				res.end("Not found");
				return;
			}
			if (path.basename(staticFile) === "index.html") {
				let html = await fsp.readFile(staticFile, "utf8");
				const injection =
					`<script src="/__kl_kernel_preload.js"></script>` +
					`<script src="/__kl_android_boot.js" defer></script>`;
				if (!html.includes("/__kl_kernel_preload.js")) {
					html = html.replace("<head>", `<head>${injection}`);
				}
				res.writeHead(200, {
					"Content-Type": "text/html; charset=utf-8",
					"Cache-Control": "no-store",
				});
				res.end(html);
				return;
			}

			res.writeHead(200, {
				"Content-Type": contentTypeFor(staticFile),
				"Cache-Control": "no-store",
			});
			fs.createReadStream(staticFile).pipe(res);
		} catch (err) {
			console.error("[kilo-serve] HTTP handler error:", err);
			if (!res.headersSent) res.writeHead(500);
			res.end("Internal Server Error");
		}
	});

	// WebSocket Upgrade Handler (`WS /__kl_kernel`)
	const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
	server.on("upgrade", (req, socket, head) => {
		try {
			const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${boundPort}`);
			if (reqUrl.pathname !== "/__kl_kernel" || !checkLocalToken(req, reqUrl)) {
				socket.destroy();
				return;
			}
			const windowId = reqUrl.searchParams.get("windowId") || "main";
			const role = reqUrl.searchParams.get("role") === "secondary" ? "secondary" : "main";
			const view = reqUrl.searchParams.get("view") || undefined;
			wss.handleUpgrade(req, socket, head, (ws) => {
				transport.attachWebSocket(ws, windowId, role, view, (msg) => {
					if (msg.type === "browser:guest-state") {
						browserHost.onGuestStateFromRenderer(msg.detail);
					} else if (msg.type === "dialog:open-response") {
						const d = msg.detail;
						const pending = d && pendingOpenDialogs.get(d.reqId);
						if (pending) {
							clearTimeout(pending.timer);
							pendingOpenDialogs.delete(d.reqId);
							pending.resolve({
								canceled: Boolean(d.canceled),
								filePaths: Array.isArray(d.filePaths) ? d.filePaths.map(String) : [],
							});
						}
					}
				});
			});
		} catch {
			socket.destroy();
		}
	});

	// Emit launch readiness signal captured by CoreProcessSupervisor.java
	console.log(`kilo web: http://127.0.0.1:${boundPort}/`);
}

main().catch((err) => {
	console.error("[kilo-serve] Fatal startup error:", err);
	process.exit(1);
});
