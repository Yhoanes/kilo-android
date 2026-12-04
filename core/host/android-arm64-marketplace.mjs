/**
 * Kilo for Android — Native ARM64 Plugin Marketplace Bridge (`android-arm64-marketplace.mjs`)
 *
 * Bridges all 17 native ARM64 Rust/C++ MCP servers & Skills from
 * `Yhoanes/antigravity-android-plugins` directly into:
 *   1. Kilo Desktop's built-in `Agent Behavior` Marketplace (`/kilocode/marketplace*` interceptor)
 *   2. Kilo CLI (`v7.8.40`) global & workspace `kilo.json` (`mcp`) + `~/.config/kilo/skills/`
 *   3. Android Host REST API (`/api/android/mcp*`) & `EngineBridge.java`
 */
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const CATALOG_REMOTE_URL =
	"https://raw.githubusercontent.com/Yhoanes/antigravity-android-plugins/main/catalog.json";
const REPO_RAW_BASE =
	"https://raw.githubusercontent.com/Yhoanes/antigravity-android-plugins/main/plugins/";
const REPO_GITHUB_BASE = "https://github.com/Yhoanes/antigravity-android-plugins/tree/main/plugins/";
const AUTHOR_URL = "https://github.com/Yhoanes/antigravity-android-plugins";
const CATALOG_TTL_MS = 10 * 60 * 1000;
const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

let memCatalog = null;
let memCatalogAtMs = 0;

export function getHomeDir() {
	return process.env.HOME || os.homedir();
}

export function getDataDir() {
	return process.env.KILO_DATA_DIR || path.join(getHomeDir(), ".kilo");
}

export function getKiloUserConfigDir() {
	const xdg = process.env.XDG_CONFIG_HOME || path.join(getHomeDir(), ".config");
	return path.join(xdg, "kilo");
}

function getBundledCatalogCandidates(appDir) {
	const home = getHomeDir();
	return [
		path.join(home, "web", "__kl_plugins_catalog.json"),
		...(appDir ? [path.resolve(appDir, "..", "..", "web", "__kl_plugins_catalog.json")] : []),
		path.resolve(process.cwd(), "..", "..", "web", "__kl_plugins_catalog.json"),
	];
}

function getRemoteCachePath() {
	return path.join(getDataDir(), "android-plugins-catalog-cache.json");
}

function getHubDir() {
	return path.join(getDataDir(), "plugins-hub");
}

function getHubStatePath() {
	return path.join(getDataDir(), "android-plugins.json");
}

function getMcpStatePath() {
	return path.join(getDataDir(), "android-mcp.json");
}

export function sanitizeSlug(raw) {
	if (typeof raw !== "string") return "";
	const trimmed = raw.trim();
	if (!trimmed || trimmed === "." || trimmed === "..") return "";
	return SAFE_SLUG_RE.test(trimmed) ? trimmed : "";
}

function extractSlug(item) {
	if (!item || typeof item !== "object") return "";
	const direct = sanitizeSlug(item.name || "");
	if (direct) return direct;
	const id = typeof item.id === "string" ? item.id.trim() : "";
	if (id) {
		const tail = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
		return sanitizeSlug(tail);
	}
	return "";
}

function resolveCategoryLabel(slug, rawCategory) {
	const c = String(rawCategory || "").toLowerCase();
	const s = String(slug || "").toLowerCase();
	if (c.includes("science") || c.includes("health") || s === "science") {
		return "Android ARM64 · Science";
	}
	if (c.includes("office") || s.includes("office")) {
		return "Android ARM64 · Office";
	}
	if (
		c.includes("studio") ||
		s.includes("video") ||
		s.includes("remotion") ||
		s.includes("peakcut") ||
		s.includes("unity")
	) {
		return "Android ARM64 · Media & 3D";
	}
	return "Android ARM64 · Native MCP";
}

function normalizeCatalogList(rawDoc, bundledList) {
	const bundledBySlug = new Map();
	for (const b of bundledList) {
		const slug = extractSlug(b);
		if (slug) bundledBySlug.set(slug, b);
	}
	const out = [];
	const seen = new Set();
	const srcList = Array.isArray(rawDoc?.plugins)
		? rawDoc.plugins
		: Array.isArray(rawDoc?.search?.customizations)
			? rawDoc.search.customizations
			: [];

	for (const raw of srcList) {
		const slug = extractSlug(raw);
		if (!slug || seen.has(slug)) continue;
		seen.add(slug);
		const fb = bundledBySlug.get(slug) || {};
		const version = String(raw.version || fb.version || "1.0.0");
		let archiveUrl = String(raw.archiveUrl || "");
		let sha256 = String(raw.sha256 || "");
		if (raw.source && typeof raw.source === "object" && raw.source.archive) {
			if (!archiveUrl && raw.source.archive.url) archiveUrl = String(raw.source.archive.url);
			if (!sha256 && raw.source.archive.sha256) sha256 = String(raw.source.archive.sha256);
		}
		if (!archiveUrl) {
			archiveUrl =
				fb.archiveUrl || `${REPO_RAW_BASE}${slug}/${slug}.zip?v=${encodeURIComponent(version)}`;
		}
		if (!sha256 && fb.sha256) sha256 = String(fb.sha256);
		out.push({
			name: slug,
			displayName: String(raw.displayName || fb.displayName || slug),
			version,
			description: String(raw.description || fb.description || ""),
			descriptionEs: String(raw.descriptionEs || fb.descriptionEs || ""),
			archiveUrl,
			sha256: sha256.trim().toLowerCase(),
			logo: String(raw.logo || raw.iconUrl || fb.logo || ""),
			category: resolveCategoryLabel(slug, raw.category || fb.category),
		});
	}

	for (const fb of bundledList) {
		const slug = extractSlug(fb);
		if (!slug || seen.has(slug)) continue;
		seen.add(slug);
		out.push({
			name: slug,
			displayName: String(fb.displayName || slug),
			version: String(fb.version || "1.0.0"),
			description: String(fb.description || ""),
			descriptionEs: String(fb.descriptionEs || ""),
			archiveUrl:
				String(fb.archiveUrl || "") ||
				`${REPO_RAW_BASE}${slug}/${slug}.zip?v=${encodeURIComponent(fb.version || "1.0.0")}`,
			sha256: String(fb.sha256 || "").trim().toLowerCase(),
			logo: String(fb.logo || ""),
			category: resolveCategoryLabel(slug, fb.category),
		});
	}
	return out;
}

async function readBundledCatalogList(appDir) {
	for (const cand of getBundledCatalogCandidates(appDir)) {
		try {
			const txt = await fsp.readFile(cand, "utf8");
			const parsed = JSON.parse(txt);
			if (Array.isArray(parsed?.plugins)) return parsed.plugins;
		} catch {}
	}
	return [];
}

export async function loadArm64Catalog(forceRefresh = false, appDir = undefined) {
	const now = Date.now();
	if (!forceRefresh && memCatalog && now - memCatalogAtMs < CATALOG_TTL_MS) {
		return { entries: memCatalog, syncedAtMs: memCatalogAtMs };
	}
	const bundledList = await readBundledCatalogList(appDir);
	if (!forceRefresh) {
		try {
			const stat = await fsp.stat(getRemoteCachePath());
			if (now - stat.mtimeMs < CATALOG_TTL_MS) {
				const cachedRaw = JSON.parse(await fsp.readFile(getRemoteCachePath(), "utf8"));
				const norm = normalizeCatalogList(cachedRaw, bundledList);
				if (norm.length > 0) {
					memCatalog = norm;
					memCatalogAtMs = Math.round(stat.mtimeMs);
					return { entries: norm, syncedAtMs: memCatalogAtMs };
				}
			}
		} catch {}
	}
	try {
		const url = forceRefresh ? `${CATALOG_REMOTE_URL}?t=${now}` : CATALOG_REMOTE_URL;
		const ctrl = new AbortController();
		const timer = setTimeout(() => ctrl.abort(), 8000);
		try {
			const res = await globalThis.fetch(url, {
				headers: {
					"User-Agent": `Kilo-Android/${process.env.KL_APP_VERSION || "1.0.0"}`,
					Accept: "application/json",
				},
				signal: ctrl.signal,
			});
			if (res.ok) {
				const remoteDoc = await res.json();
				const norm = normalizeCatalogList(remoteDoc, bundledList);
				if (norm.length > 0) {
					memCatalog = norm;
					memCatalogAtMs = now;
					try {
						await fsp.mkdir(getDataDir(), { recursive: true });
						await fsp.writeFile(
							getRemoteCachePath(),
							`${JSON.stringify({ plugins: norm, syncedAtMs: now }, null, 2)}\n`,
							"utf8",
						);
					} catch {}
					return { entries: norm, syncedAtMs: now };
				}
			}
		} finally {
			clearTimeout(timer);
		}
	} catch {}

	const fallback = normalizeCatalogList({ plugins: bundledList }, bundledList);
	memCatalog = fallback;
	memCatalogAtMs = now;
	return { entries: fallback, syncedAtMs: now };
}

function isAllowedArchiveUrl(urlStr) {
	try {
		const u = new URL(urlStr);
		if (u.protocol !== "https:") return false;
		const host = u.hostname.toLowerCase();
		if (
			host === "raw.githubusercontent.com" ||
			host === "github.com" ||
			host === "codeload.githubusercontent.com"
		) {
			return u.pathname.startsWith("/Yhoanes/");
		}
		return (
			host === "objects.githubusercontent.com" || host === "release-assets.githubusercontent.com"
		);
	} catch {
		return false;
	}
}

async function downloadVerifiedArchive(initialUrl, expectedSha256) {
	let current = initialUrl;
	for (let hop = 0; hop < 6; hop++) {
		if (!isAllowedArchiveUrl(current)) {
			throw new Error(`Blocked untrusted plugin archive URL: ${current}`);
		}
		const ctrl = new AbortController();
		const timer = setTimeout(() => ctrl.abort(), 90_000);
		try {
			const res = await globalThis.fetch(current, {
				redirect: "manual",
				headers: { "User-Agent": `Kilo-Android/${process.env.KL_APP_VERSION || "1.0.0"}` },
				signal: ctrl.signal,
			});
			if ([301, 302, 303, 307, 308].includes(res.status)) {
				const loc = res.headers.get("location");
				if (!loc) throw new Error("Redirect missing Location header");
				current = new URL(loc, current).toString();
				continue;
			}
			if (!res.ok) throw new Error(`HTTP ${res.status} downloading plugin archive`);
			const buf = Buffer.from(await res.arrayBuffer());
			if (buf.length > 256 * 1024 * 1024) {
				throw new Error("Plugin archive exceeds 256 MiB safety limit");
			}
			if (expectedSha256 && expectedSha256.length === 64) {
				const actual = crypto.createHash("sha256").update(buf).digest("hex");
				if (actual !== expectedSha256) {
					throw new Error(
						`SHA-256 mismatch (expected ${expectedSha256.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`,
					);
				}
			}
			return buf;
		} finally {
			clearTimeout(timer);
		}
	}
	throw new Error("Too many redirects downloading plugin archive");
}

async function extractZipBufferToDir(zipBuf, destDir, slug) {
	let eocdOffset = -1;
	const minSearch = Math.max(0, zipBuf.length - 65558);
	for (let i = zipBuf.length - 22; i >= minSearch; i--) {
		if (zipBuf.readUInt32LE(i) === 0x06054b50) {
			eocdOffset = i;
			break;
		}
	}
	if (eocdOffset < 0) throw new Error("Invalid ZIP archive (missing EOCD record)");
	const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
	const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
	if (totalEntries > 8192) throw new Error("Plugin archive exceeds maximum entry count");

	await fsp.mkdir(destDir, { recursive: true });
	const realDest = await fsp.realpath(destDir);
	let pos = cdOffset;
	let totalBytes = 0;

	for (let idx = 0; idx < totalEntries; idx++) {
		if (pos + 46 > zipBuf.length || zipBuf.readUInt32LE(pos) !== 0x02014b50) {
			throw new Error("Corrupt ZIP Central Directory header");
		}
		const method = zipBuf.readUInt16LE(pos + 10);
		const compSize = zipBuf.readUInt32LE(pos + 20);
		const uncompSize = zipBuf.readUInt32LE(pos + 24);
		const nameLen = zipBuf.readUInt16LE(pos + 28);
		const extraLen = zipBuf.readUInt16LE(pos + 30);
		const commentLen = zipBuf.readUInt16LE(pos + 32);
		const externalAttr = zipBuf.readUInt32LE(pos + 38);
		const localHeaderOffset = zipBuf.readUInt32LE(pos + 42);

		const rawName = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
		pos += 46 + nameLen + extraLen + commentLen;

		let entryName = rawName.replace(/\\/g, "/").replace(/^\/+/, "");
		if (slug && entryName.startsWith(`${slug}/`)) {
			entryName = entryName.slice(slug.length + 1);
		}
		if (!entryName || entryName.includes("..")) continue;

		const unixMode = (externalAttr >>> 16) & 0xffff;
		if ((unixMode & 0o170000) === 0o120000) continue;

		const outPath = path.resolve(realDest, entryName);
		if (outPath !== realDest && !outPath.startsWith(realDest + path.sep)) {
			throw new Error(`Blocked Zip-Slip path: ${rawName}`);
		}
		if (rawName.endsWith("/") || (unixMode & 0o170000) === 0o040000) {
			await fsp.mkdir(outPath, { recursive: true });
			continue;
		}
		if (
			localHeaderOffset + 30 > zipBuf.length ||
			zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50
		) {
			throw new Error("Corrupt ZIP Local File header");
		}
		const lhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
		const lhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
		const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
		const compSlice = zipBuf.subarray(dataStart, dataStart + compSize);

		const fileBuf =
			method === 0
				? compSlice
				: method === 8
					? zlib.inflateRawSync(compSlice)
					: (() => {
							throw new Error(`Unsupported ZIP compression method: ${method}`);
						})();

		totalBytes += fileBuf.length;
		if (totalBytes > 600 * 1024 * 1024 || uncompSize > 600 * 1024 * 1024) {
			throw new Error("Extracted plugin exceeds 600 MiB safety quota");
		}
		await fsp.mkdir(path.dirname(outPath), { recursive: true });
		await fsp.writeFile(outPath, fileBuf);
		if ((unixMode & 0o111) !== 0) {
			await fsp.chmod(outPath, 0o755).catch(() => {});
		}
	}
}

function expandAndroidVars(val, pluginRoot, homePath, prefixPath) {
	if (typeof val !== "string") return "";
	return val
		.replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, pluginRoot)
		.replace(/\$CLAUDE_PLUGIN_ROOT\b/g, pluginRoot)
		.replace(/\$\{PLUGIN_ROOT\}/g, pluginRoot)
		.replace(/\$PLUGIN_ROOT\b/g, pluginRoot)
		.replace(
			/\/data\/user\/0\/com\.agy\/files\/\.gemini\/config\/plugins\//g,
			`${homePath}/.kilo/plugins-hub/`,
		)
		.replace(/\/data\/user\/0\/com\.agy\/files/g, homePath)
		.replace(/\/data\/data\/com\.agy\/files/g, homePath)
		.replace(/\/data\/user\/0\/com\.oc\.ide\/files/g, homePath)
		.replace(/\/data\/data\/com\.oc\.ide\/files/g, homePath)
		.replace(/\$\{PREFIX\}/g, prefixPath)
		.replace(/\$\{HOME\}/g, homePath);
}

async function normalizeExtractedPluginTree(dir, homePath, inExecDir = false) {
	let entries;
	try {
		entries = await fsp.readdir(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const ent of entries) {
		const full = path.join(dir, ent.name);
		if (ent.isSymbolicLink()) {
			await fsp.rm(full, { force: true }).catch(() => {});
			continue;
		}
		if (ent.isDirectory()) {
			await normalizeExtractedPluginTree(
				full,
				homePath,
				inExecDir || ent.name === "bin" || ent.name === "scripts",
			);
			continue;
		}
		if (!ent.isFile()) continue;
		try {
			const st = await fsp.stat(full);
			if (st.size > 0 && st.size < 1024 * 1024) {
				const raw = await fsp.readFile(full);
				const isElf =
					raw.length >= 4 &&
					raw[0] === 0x7f &&
					raw[1] === 0x45 &&
					raw[2] === 0x4c &&
					raw[3] === 0x46;
				if (!isElf && !raw.includes(0)) {
					let txt = raw.toString("utf8").replace(/^\uFEFF/, "");
					const posixHome = homePath.replace(/\\/g, "/");
					const cleaned = txt
						.replace(/\r\n/g, "\n")
						.replace(/libagy-go-dns\.so/g, "libkl-go-dns.so")
						.replace(/libmm-go-dns\.so/g, "libkl-go-dns.so")
						.replace(/\/data\/user\/0\/com\.agy\/files/g, posixHome)
						.replace(/\/data\/data\/com\.agy\/files/g, posixHome)
						.replace(/\/data\/user\/0\/com\.oc\.ide\/files/g, posixHome)
						.replace(/\/data\/data\/com\.oc\.ide\/files/g, posixHome);
					if (cleaned !== raw.toString("utf8")) {
						await fsp.writeFile(full, cleaned, "utf8");
					}
				}
			}
			if (inExecDir || ent.name.endsWith(".sh") || ent.name.endsWith(".py")) {
				await fsp.chmod(full, 0o755).catch(() => {});
			}
		} catch {}
	}
}

async function runPostInstallHookIfPresent(payloadDir, homePath) {
	if (process.platform === "win32") return;
	const candidates = [
		path.join(payloadDir, "scripts", "install-plugin.sh"),
		path.join(payloadDir, "install-plugin.sh"),
	];
	const scriptPath = candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
	if (!scriptPath) return;

	const prefixPath = path.join(homePath, "usr");
	await fsp.mkdir(path.join(prefixPath, "tmp"), { recursive: true }).catch(() => {});
	const shell = fs.existsSync("/system/bin/sh") ? "/system/bin/sh" : "sh";
	const certCandidates = [
		path.join(prefixPath, "etc", "tls", "cert.pem"),
		path.join(homePath, "runtime", "certs", "ca-certificates.crt"),
	];
	const certFile = certCandidates.find((p) => fs.existsSync(p));
	const env = {
		...process.env,
		HOME: homePath,
		PREFIX: prefixPath,
		TMPDIR: path.join(prefixPath, "tmp"),
		KILO_HOME: getDataDir(),
		PLUGIN_ROOT: payloadDir,
		CLAUDE_PLUGIN_ROOT: payloadDir,
		PATH: `${path.join(prefixPath, "bin")}:${path.join(homePath, "runtime", "bin")}:${path.join(homePath, ".local", "bin")}:/system/bin`,
		...(certFile ? { SSL_CERT_FILE: certFile, CURL_CA_BUNDLE: certFile } : {}),
	};
	delete env.LD_LIBRARY_PATH;
	delete env.LD_PRELOAD;

	await new Promise((resolve, reject) => {
		const child = spawn(shell, [scriptPath], {
			cwd: payloadDir,
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let tail = "";
		const onChunk = (buf) => {
			tail = (tail + buf.toString("utf8")).slice(-1024);
		};
		child.stdout?.on("data", onChunk);
		child.stderr?.on("data", onChunk);
		const timer = setTimeout(() => {
			try {
				child.kill("SIGKILL");
			} catch {}
			reject(new Error("Plugin post-install timed out after 30s"));
		}, 30_000);
		child.on("error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			if (code === 0) resolve();
			else reject(new Error(`Plugin post-install failed (exit ${code}): ${tail.trim()}`));
		});
	});
}

async function readJsonSafe(filePath, fallback = {}) {
	try {
		return JSON.parse(await fsp.readFile(filePath, "utf8"));
	} catch {
		return fallback;
	}
}

async function writeJsonAtomic(filePath, value) {
	await fsp.mkdir(path.dirname(filePath), { recursive: true });
	const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
	await fsp.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
	await fsp.rename(tmp, filePath);
}

/**
 * Syncs `~/.kilo/android-mcp.json` into Kilo CLI's native `kilo.json` (`mcp` section)
 * and `kilo.core`'s managed runtime config directory if present.
 */
export async function syncKiloMcpConfig(targetScopeDir = undefined) {
	const mcpDoc = await readJsonSafe(getMcpStatePath(), {});
	const servers = mcpDoc?.mcpServers && typeof mcpDoc.mcpServers === "object" ? mcpDoc.mcpServers : {};
	const stateDoc = await readJsonSafe(getHubStatePath(), {});
	const hubPlugins =
		stateDoc?.plugins && typeof stateDoc.plugins === "object" ? stateDoc.plugins : {};

	const managedIds = new Set();
	for (const pMeta of Object.values(hubPlugins)) {
		if (pMeta && Array.isArray(pMeta.servers)) {
			for (const s of pMeta.servers) {
				if (typeof s === "string" && s) managedIds.add(s);
			}
		}
	}

	const kiloMcpEntries = {};
	for (const [rawName, src] of Object.entries(servers)) {
		if (!src || typeof src !== "object") continue;
		const safeName = rawName.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 64);
		if (!safeName) continue;
		managedIds.add(safeName);
		if (typeof src.url === "string" && src.url.trim()) {
			kiloMcpEntries[safeName] = {
				type: "remote",
				url: src.url.trim(),
				enabled: true,
				...(src.headers && typeof src.headers === "object" ? { headers: src.headers } : {}),
			};
		} else if (typeof src.command === "string" && src.command.trim()) {
			const args = Array.isArray(src.args) ? src.args.map((a) => String(a)) : [];
			kiloMcpEntries[safeName] = {
				type: "local",
				command: [src.command.trim(), ...args],
				enabled: true,
				...(src.env && typeof src.env === "object" ? { environment: src.env } : {}),
			};
		}
	}

	const configTargets = [path.join(getKiloUserConfigDir(), "kilo.json")];
	const coreRuntimeCfg = path.join(
		getDataDir(),
		"desktop-storage",
		"plugins",
		"kilo.core",
		"agent",
		"runtime",
		"config",
		"kilo",
		"kilo.jsonc",
	);
	if (fs.existsSync(path.dirname(coreRuntimeCfg))) {
		configTargets.push(coreRuntimeCfg);
	}
	if (targetScopeDir) {
		configTargets.push(path.join(targetScopeDir, ".kilo", "kilo.json"));
	}

	for (const cfgPath of configTargets) {
		const doc = await readJsonSafe(cfgPath, {});
		const mcpSection = doc.mcp && typeof doc.mcp === "object" ? { ...doc.mcp } : {};
		for (const id of managedIds) {
			if (!(id in kiloMcpEntries)) {
				delete mcpSection[id];
			}
		}
		for (const [id, entry] of Object.entries(kiloMcpEntries)) {
			mcpSection[id] = entry;
		}
		doc.mcp = mcpSection;
		await writeJsonAtomic(cfgPath, doc).catch(() => {});
	}
}

async function syncPluginSkills(slug, payloadDir) {
	const srcSkills = path.join(payloadDir, "skills");
	const dstRoots = [
		path.join(getKiloUserConfigDir(), "skills"),
		path.join(getHomeDir(), ".agents", "skills"),
	];
	const syncedNames = [];
	if (fs.existsSync(srcSkills) && fs.statSync(srcSkills).isDirectory()) {
		const children = await fsp.readdir(srcSkills, { withFileTypes: true });
		for (const ch of children) {
			if (!ch.isDirectory()) continue;
			const sDir = path.join(srcSkills, ch.name);
			const mdFile = path.join(sDir, "SKILL.md");
			if (!fs.existsSync(mdFile)) continue;
			const targetName = `${slug}-${ch.name}`;
			for (const root of dstRoots) {
				const dst = path.join(root, targetName);
				await fsp.rm(dst, { recursive: true, force: true }).catch(() => {});
				await fsp.mkdir(path.dirname(dst), { recursive: true });
				await fsp.cp(sDir, dst, { recursive: true, force: true }).catch(() => {});
			}
			syncedNames.push(targetName);
		}
	}
	return syncedNames;
}

async function removePluginSkills(pMeta) {
	const skills = Array.isArray(pMeta?.skills) ? pMeta.skills : [];
	const dstRoots = [
		path.join(getKiloUserConfigDir(), "skills"),
		path.join(getHomeDir(), ".agents", "skills"),
	];
	for (const sName of skills) {
		if (!sName || typeof sName !== "string") continue;
		for (const root of dstRoots) {
			await fsp.rm(path.join(root, sName), { recursive: true, force: true }).catch(() => {});
		}
	}
}

export async function installArm64Plugin(slugRaw, options = {}) {
	const slug = sanitizeSlug(slugRaw);
	if (!slug) throw new Error("Invalid ARM64 plugin slug.");
	const { entries } = await loadArm64Catalog(false, options.appDir);
	const entry = entries.find((e) => e.name === slug) || {
		name: slug,
		displayName: slug,
		version: options.version || "1.0.0",
		description: "",
		archiveUrl: options.archiveUrl || `${REPO_RAW_BASE}${slug}/${slug}.zip`,
		sha256: "",
	};

	const homePath = getHomeDir();
	const prefixPath = path.join(homePath, "usr");
	const hubDir = getHubDir();
	const targetDir = path.join(hubDir, slug);
	const stagingDir = path.join(hubDir, `.staging-${slug}-${Date.now()}`);

	const zipBuf = await downloadVerifiedArchive(options.archiveUrl || entry.archiveUrl, entry.sha256);
	await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
	await extractZipBufferToDir(zipBuf, stagingDir, slug);
	await normalizeExtractedPluginTree(stagingDir, homePath);

	await fsp.rm(targetDir, { recursive: true, force: true }).catch(() => {});
	await fsp.mkdir(hubDir, { recursive: true });
	await fsp.rename(stagingDir, targetDir);

	// Compatibility symlink under ~/.gemini/config/plugins/<slug>
	const compatDir = path.join(homePath, ".gemini", "config", "plugins", slug);
	try {
		await fsp.mkdir(path.dirname(compatDir), { recursive: true });
		await fsp.rm(compatDir, { recursive: true, force: true });
		await fsp.symlink(targetDir, compatDir, "dir");
	} catch {}

	await runPostInstallHookIfPresent(targetDir, homePath);

	// Extract MCP servers from mcp_config.json / .mcp.json / mcp.json
	const mcpCandidates = [
		path.join(targetDir, "mcp_config.json"),
		path.join(targetDir, ".mcp.json"),
		path.join(targetDir, "mcp.json"),
	];
	const certCandidates = [
		path.join(prefixPath, "etc", "tls", "cert.pem"),
		path.join(homePath, "runtime", "certs", "ca-certificates.crt"),
	];
	const certFile = certCandidates.find((p) => fs.existsSync(p));
	const serverConfigs = {};

	for (const cand of mcpCandidates) {
		if (!fs.existsSync(cand)) continue;
		try {
			const rawObj = JSON.parse(await fsp.readFile(cand, "utf8"));
			const srcMap = rawObj?.mcpServers || rawObj?.servers;
			if (!srcMap || typeof srcMap !== "object") continue;
			const srcEntries = Object.entries(srcMap);
			for (const [k, srv] of srcEntries) {
				if (!srv || typeof srv !== "object") continue;
				const useDirectSlug = srcEntries.length === 1 || k === slug;
				const srvName = `arm64-${(useDirectSlug ? slug : `${slug}-${k}`).replace(/[^A-Za-z0-9_-]/g, "-")}`.slice(
					0,
					60,
				);
				if (srv.url || srv.serverUrl) {
					serverConfigs[srvName] = {
						type: "http",
						url: expandAndroidVars(String(srv.url || srv.serverUrl), targetDir, homePath, prefixPath),
						...(srv.headers && typeof srv.headers === "object" ? { headers: srv.headers } : {}),
					};
				} else {
					let cmd = "";
					const argsOut = [];
					if (typeof srv.command === "string") {
						cmd = srv.command;
					} else if (Array.isArray(srv.command) && srv.command.length > 0) {
						cmd = String(srv.command[0] || "");
						for (let i = 1; i < srv.command.length; i++) {
							argsOut.push(
								expandAndroidVars(String(srv.command[i] ?? ""), targetDir, homePath, prefixPath),
							);
						}
					}
					if (!cmd) continue;
					if (Array.isArray(srv.args)) {
						for (const a of srv.args) {
							argsOut.push(expandAndroidVars(String(a ?? ""), targetDir, homePath, prefixPath));
						}
					}
					let resolvedCmd = expandAndroidVars(cmd, targetDir, homePath, prefixPath);
					if (
						resolvedCmd.startsWith("./") ||
						(!resolvedCmd.startsWith("/") && resolvedCmd.includes("/"))
					) {
						resolvedCmd = path.resolve(targetDir, resolvedCmd);
					}
					const envOut = {
						HOME: homePath,
						PREFIX: prefixPath,
						TMPDIR: `${prefixPath}/tmp`,
						PATH: `${prefixPath}/bin:${homePath}/runtime/bin:${homePath}/.local/bin:/system/bin`,
						...(certFile ? { SSL_CERT_FILE: certFile, CURL_CA_BUNDLE: certFile } : {}),
					};
					const rawEnv = srv.env || srv.environment || {};
					for (const [ek, ev] of Object.entries(rawEnv)) {
						if (ek === "LD_LIBRARY_PATH" || ek === "LD_PRELOAD") continue;
						envOut[ek] = expandAndroidVars(String(ev ?? ""), targetDir, homePath, prefixPath);
					}
					serverConfigs[srvName] = {
						type: "stdio",
						command: resolvedCmd,
						args: argsOut,
						env: envOut,
					};
				}
			}
			break;
		} catch {}
	}

	const syncedSkills = await syncPluginSkills(slug, targetDir);

	const mcpState = await readJsonSafe(getMcpStatePath(), { mcpServers: {} });
	mcpState.mcpServers = { ...(mcpState.mcpServers || {}), ...serverConfigs };
	await writeJsonAtomic(getMcpStatePath(), mcpState);

	const hubState = await readJsonSafe(getHubStatePath(), { plugins: {} });
	hubState.plugins = hubState.plugins || {};
	hubState.plugins[slug] = {
		enabled: true,
		version: entry.version,
		installedAt: Date.now(),
		servers: Object.keys(serverConfigs),
		serverConfigs,
		skills: syncedSkills,
	};
	await writeJsonAtomic(getHubStatePath(), hubState);
	await syncKiloMcpConfig(options.targetScopeDir);

	return {
		ok: true,
		path: targetDir,
		servers: Object.keys(serverConfigs),
		skills: syncedSkills,
	};
}

export async function toggleArm64Plugin(slugRaw, enabled) {
	const slug = sanitizeSlug(slugRaw);
	const hubState = await readJsonSafe(getHubStatePath(), { plugins: {} });
	const pMeta = hubState?.plugins?.[slug];
	if (!pMeta) throw new Error("Plugin not installed");
	pMeta.enabled = Boolean(enabled);

	const mcpState = await readJsonSafe(getMcpStatePath(), { mcpServers: {} });
	mcpState.mcpServers = mcpState.mcpServers || {};
	if (enabled) {
		for (const [k, v] of Object.entries(pMeta.serverConfigs || {})) {
			mcpState.mcpServers[k] = v;
		}
		await syncPluginSkills(slug, path.join(getHubDir(), slug));
	} else {
		for (const k of pMeta.servers || []) {
			delete mcpState.mcpServers[k];
		}
		await removePluginSkills(pMeta);
	}
	await writeJsonAtomic(getMcpStatePath(), mcpState);
	await writeJsonAtomic(getHubStatePath(), hubState);
	await syncKiloMcpConfig();
	return { ok: true, enabled: Boolean(enabled) };
}

export async function removeArm64Plugin(slugRaw, targetScopeDir = undefined) {
	const slug = sanitizeSlug(slugRaw);
	if (!slug) throw new Error("Invalid plugin slug");
	const hubState = await readJsonSafe(getHubStatePath(), { plugins: {} });
	const pMeta = hubState?.plugins?.[slug];

	const mcpState = await readJsonSafe(getMcpStatePath(), { mcpServers: {} });
	if (mcpState.mcpServers && pMeta?.servers) {
		for (const k of pMeta.servers) delete mcpState.mcpServers[k];
		await writeJsonAtomic(getMcpStatePath(), mcpState);
	}
	if (pMeta) {
		await removePluginSkills(pMeta);
		delete hubState.plugins[slug];
		await writeJsonAtomic(getHubStatePath(), hubState);
	}
	await fsp.rm(path.join(getHubDir(), slug), { recursive: true, force: true }).catch(() => {});
	await fsp
		.rm(path.join(getHomeDir(), ".gemini", "config", "plugins", slug), {
			recursive: true,
			force: true,
		})
		.catch(() => {});
	await syncKiloMcpConfig(targetScopeDir);
	return { ok: true };
}

export async function listInstalledArm64Plugins() {
	const hubState = await readJsonSafe(getHubStatePath(), { plugins: {} });
	const out = {};
	const hubDir = getHubDir();
	if (fs.existsSync(hubDir)) {
		for (const ent of await fsp.readdir(hubDir, { withFileTypes: true })) {
			if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
			const meta = hubState?.plugins?.[ent.name];
			out[ent.name] = {
				installed: true,
				enabled: meta ? meta.enabled !== false : true,
				version: meta?.version || "1.0.0",
			};
		}
	}
	return out;
}

function cleanNativeDisplayName(rawName) {
	return String(rawName || "")
		.replace(/^AGY\s+/i, "")
		.trim();
}

function cleanNativeDescription(rawDesc) {
	return String(rawDesc || "")
		.replace(/\bAntigravity\b/g, "Kilo Android")
		.trim();
}

/**
 * Converts our 17 Android ARM64 plugins into valid Kilo `MarketplaceItem` entries
 * (`type: "mcp"`, id `arm64-<slug>`) for `GET /kilocode/marketplace`.
 */
function buildKiloMarketplaceItems(entries) {
	return entries.map((entry) => {
		const id = `arm64-${entry.name}`;
		const title = cleanNativeDisplayName(entry.displayName || entry.name);
		const content = JSON.stringify(
			{
				type: "local",
				command: ["sh", "-c", `exec true # managed-arm64:${entry.name}`],
				enabled: true,
			},
			null,
			2,
		);
		return {
			type: "mcp",
			id,
			name: title,
			description:
				cleanNativeDescription(entry.description) ||
				`${title} — native ARM64 MCP tools & skills.`,
			category: entry.category || "Android ARM64 · Native MCP",
			author: "Kilo Android ARM64",
			authorUrl: AUTHOR_URL,
			url: `${REPO_GITHUB_BASE}${entry.name}`,
			content,
		};
	});
}

async function extractFetchMethodAndBody(input, init) {
	const method = String(
		init?.method || (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET") || "GET",
	).toUpperCase();
	let rawBody = "";
	if (typeof init?.body === "string") {
		rawBody = init.body;
	} else if (init?.body && Buffer.isBuffer(init.body)) {
		rawBody = init.body.toString("utf8");
	} else if (typeof Request !== "undefined" && input instanceof Request && method !== "GET" && method !== "HEAD") {
		try {
			rawBody = await input.clone().text();
		} catch {}
	}
	return { method, rawBody };
}

function extractAuthHeader(input, init) {
	const h = init?.headers;
	if (h) {
		if (typeof h.get === "function") {
			const v = h.get("authorization") || h.get("Authorization");
			if (v) return v;
		} else if (typeof h === "object") {
			for (const [k, v] of Object.entries(h)) {
				if (k.toLowerCase() === "authorization" && typeof v === "string") return v;
			}
		}
	}
	if (typeof Request !== "undefined" && input instanceof Request) {
		return input.headers.get("authorization") || "";
	}
	return "";
}

async function reloadKiloCliConfig(baseFetch, origin, authHeader) {
	if (!origin) return;
	const headers = authHeader ? { authorization: authHeader } : {};
	await baseFetch(`${origin}/global/dispose`, { method: "POST", headers }).catch(() => {});
}

/**
 * Wraps `globalThis.fetch` so `kilo.marketplace`'s requests to the local Kilo server
 * (`/kilocode/marketplace`, `/kilocode/marketplace/install`, `/kilocode/marketplace/remove`, `/mcp`)
 * seamlessly include and manage all 17 Native Android ARM64 MCP & Skills plugins!
 */
export function createMarketplaceAwareFetch(baseFetch, options = {}) {
	return async function androidMarketplaceFetch(input, init) {
		let parsedUrl = null;
		try {
			const urlStr =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input?.url || "";
			if (urlStr) parsedUrl = new URL(urlStr);
		} catch {}

		if (
			parsedUrl &&
			(parsedUrl.hostname === "127.0.0.1" || parsedUrl.hostname === "localhost") &&
			parsedUrl.pathname === "/mcp"
		) {
			const { method } = await extractFetchMethodAndBody(input, init);
			if (method === "GET") {
				const [upstreamRes, armInstalled] = await Promise.all([
					baseFetch(input, init),
					listInstalledArm64Plugins().catch(() => ({})),
				]);
				if (!upstreamRes.ok) return upstreamRes;
				try {
					const mcpMap = await upstreamRes.json();
					if (mcpMap && typeof mcpMap === "object" && !Array.isArray(mcpMap)) {
						const mergedStatuses = { ...mcpMap };
						for (const [slug, state] of Object.entries(armInstalled)) {
							if (!state?.installed) continue;
							const key = `arm64-${slug}`;
							if (!(key in mergedStatuses)) {
								mergedStatuses[key] = {
									status: state.enabled === false ? "disabled" : "connected",
								};
							}
						}
						return new Response(JSON.stringify(mergedStatuses), {
							status: 200,
							headers: { "content-type": "application/json; charset=utf-8" },
						});
					}
				} catch {}
				return upstreamRes;
			}
		}

		if (
			parsedUrl &&
			(parsedUrl.hostname === "127.0.0.1" || parsedUrl.hostname === "localhost") &&
			parsedUrl.pathname.startsWith("/kilocode/marketplace")
		) {
			const directory = parsedUrl.searchParams.get("directory") || undefined;
			const { method, rawBody } = await extractFetchMethodAndBody(input, init);
			const authHeader = extractAuthHeader(input, init);

			if (parsedUrl.pathname === "/kilocode/marketplace" && method === "GET") {
				const [upstreamRes, armCatalog, armInstalled] = await Promise.all([
					baseFetch(input, init).catch(() => null),
					loadArm64Catalog(false, options.appDir),
					listInstalledArm64Plugins(),
				]);
				let baseJson = { items: [], installed: { project: {}, global: {} }, errors: [] };
				if (upstreamRes && upstreamRes.ok) {
					try {
						baseJson = await upstreamRes.json();
					} catch {}
				}
				const armItems = buildKiloMarketplaceItems(armCatalog.entries);
				const existingIds = new Set(armItems.map((it) => `${it.type}:${it.id}`));
				const upstreamItems = (Array.isArray(baseJson?.items) ? baseJson.items : []).filter(
					(it) => !existingIds.has(`${it?.type}:${it?.id}`),
				);
				const globalInstalled = { ...(baseJson?.installed?.global || {}) };
				for (const [slug, state] of Object.entries(armInstalled)) {
					if (state.installed && state.enabled !== false) {
						globalInstalled[`mcp:arm64-${slug}`] = { type: "mcp" };
					}
				}
				const merged = {
					items: [...armItems, ...upstreamItems],
					installed: {
						project: baseJson?.installed?.project || {},
						global: globalInstalled,
					},
					...(Array.isArray(baseJson?.errors) && baseJson.errors.length > 0
						? { errors: baseJson.errors }
						: {}),
				};
				return new Response(JSON.stringify(merged), {
					status: 200,
					headers: { "content-type": "application/json; charset=utf-8" },
				});
			}

			if (parsedUrl.pathname === "/kilocode/marketplace/install" && method === "POST") {
				let bodyObj = null;
				try {
					bodyObj = rawBody ? JSON.parse(rawBody) : null;
				} catch {}
				const itemId = String(bodyObj?.item?.id || "");
				if (itemId.startsWith("arm64-")) {
					const slug = itemId.slice("arm64-".length);
					try {
						const res = await installArm64Plugin(slug, {
							appDir: options.appDir,
							targetScopeDir: bodyObj?.target === "project" ? directory : undefined,
						});
						await reloadKiloCliConfig(baseFetch, parsedUrl.origin, authHeader);
						options.onMcpChanged?.();
						return new Response(
							JSON.stringify({ success: true, filePath: res.path }),
							{ status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
						);
					} catch (err) {
						return new Response(
							JSON.stringify({
								success: false,
								error: err instanceof Error ? err.message : String(err),
							}),
							{ status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
						);
					}
				}
			}

			if (parsedUrl.pathname === "/kilocode/marketplace/remove" && method === "POST") {
				let bodyObj = null;
				try {
					bodyObj = rawBody ? JSON.parse(rawBody) : null;
				} catch {}
				const itemId = String(bodyObj?.item?.id || "");
				if (itemId.startsWith("arm64-")) {
					const slug = itemId.slice("arm64-".length);
					try {
						await removeArm64Plugin(
							slug,
							bodyObj?.scope === "project" ? directory : undefined,
						);
						await reloadKiloCliConfig(baseFetch, parsedUrl.origin, authHeader);
						options.onMcpChanged?.();
						return new Response(JSON.stringify({ success: true }), {
							status: 200,
							headers: { "content-type": "application/json; charset=utf-8" },
						});
					} catch (err) {
						return new Response(
							JSON.stringify({
								success: false,
								error: err instanceof Error ? err.message : String(err),
							}),
							{ status: 200, headers: { "content-type": "application/json; charset=utf-8" } },
						);
					}
				}
			}
		}

		return baseFetch(input, init);
	};
}
