import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
	adaptPort,
	KernelError,
	runRequestHandler,
	type AppMenuNode,
	type EmbeddedHostRegistration,
	type HostBrowser,
	type KernelLogger,
	type KernelTransport,
	type KvStore,
	type KvStoreOptions,
} from "@kilo-desktop/kernel";
import { createMainKernel, type MainKernel, type WindowOpenRequest } from "@kilo-desktop/kernel/main";

import { parseFlagOverrides } from "./kernel/flag-overrides.js";
import {
	provideHostPrimitives,
	type HostPrimitiveDeps,
	type NativeChrome,
} from "./kernel/host-primitives.js";
import { createHostServices } from "./kernel/host-services.js";
import { bundledWebPluginIds, mainRegistrations } from "./kernel/plugins.js";
import { featureFsSandboxDir, featureStorageDir } from "./platform/featureStorage.js";
import { ScopedFsService } from "./platform/ScopedFsService.js";

export { adaptPort, KernelError, runRequestHandler };

const KV_NAMESPACE_PATTERN = /^[A-Za-z0-9._-]+$/;

function stripUndefined<T extends Record<string, unknown>>(patch: Partial<T>): Partial<T> {
	const result: Partial<T> = {};
	for (const key of Object.keys(patch) as Array<keyof T>) {
		const value = patch[key];
		if (value !== undefined) {
			result[key] = value;
		}
	}
	return result;
}

/**
 * Pure Node atomic JSON KV store matching `featureKvStore.ts` without
 * importing `electron-store` or `electron`.
 */
export function createAndroidKvStoreFactory(storageDir: string) {
	return <T extends Record<string, unknown>>(options: KvStoreOptions<T>): KvStore<T> => {
		const namespace = options.namespace ?? "kv";
		if (!KV_NAMESPACE_PATTERN.test(namespace)) {
			throw new Error(`[androidKvStore] Invalid KV namespace "${namespace}".`);
		}
		const filePath = path.join(storageDir, `${namespace}.json`);

		const readCurrent = (): T => {
			try {
				const raw = readFileSync(filePath, "utf8");
				const parsed = JSON.parse(raw) as unknown;
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
					return { ...options.defaults, ...(parsed as Record<string, unknown>) } as T;
				}
			} catch {
				// Missing or corrupt file: fall back to defaults (`clearInvalidConfig: true`).
			}
			return { ...options.defaults };
		};

		const writeAtomic = (next: T): void => {
			mkdirSync(storageDir, { recursive: true });
			const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
			writeFileSync(tmpPath, `${JSON.stringify(next, null, "\t")}\n`, "utf8");
			renameSync(tmpPath, filePath);
		};

		let state: T = readCurrent();

		return {
			snapshot: () => ({ ...state }),
			get: (key) => state[key],
			set: (patch) => {
				const next = { ...state, ...stripUndefined(patch) } as T;
				writeAtomic(next);
				state = next;
				return { ...next };
			},
			clear: () => {
				state = { ...options.defaults };
				try {
					rmSync(filePath, { force: true });
				} catch {
					// Ignore missing file.
				}
			},
		};
	};
}

export interface AndroidDesktopKernelOptions {
	readonly transport: KernelTransport;
	readonly storageRoot: string;
	readonly packagedResourcesPath: string;
	readonly version: string;
	readonly rendererOrigins: readonly string[];
	readonly fetch: typeof globalThis.fetch;
	readonly environmentReady?: Promise<unknown>;
	readonly initialAppearance?: "dark" | "light";
	readonly initialOnline?: boolean;
	readonly flagOverrides?: string;
	readonly logger?: KernelLogger;
	readonly protocol: {
		register(scheme: string, handler: (request: Request) => Response | Promise<Response>): void;
		unregister(scheme: string): void;
	};
	readonly embeddedHosts: {
		register(registration: EmbeddedHostRegistration): () => void;
	};
	readonly browser?: HostBrowser;
	readonly dialog: {
		showOpenDialog(options: {
			title?: string;
			defaultPath?: string;
			filters?: ReadonlyArray<{ name: string; extensions: string[] }>;
			properties?: readonly string[];
		}): Promise<{ canceled: boolean; filePaths: string[] }>;
		showSaveDialog(options: {
			title?: string;
			defaultPath?: string;
			filters?: ReadonlyArray<{ name: string; extensions: string[] }>;
		}): Promise<{ canceled: boolean; filePath?: string }>;
		showMessageBox(options: {
			type?: string;
			message: string;
			detail?: string;
			buttons: readonly string[];
			defaultId?: number;
			cancelId?: number;
		}): Promise<{ response: number }>;
	};
	readonly clipboard: {
		writeText(text: string): void | Promise<void>;
	};
	readonly os: {
		openExternal(url: string): Promise<boolean>;
		showItemInFolder(path: string): boolean;
		showLogs(): boolean;
		logFilePath(): string;
	};
	readonly dataCollection: HostPrimitiveDeps["dataCollection"];
	readonly notifications: HostPrimitiveDeps["notifications"];
	readonly keychain: HostPrimitiveDeps["keychain"];
	readonly appMenu?: (windowId: string, menus: readonly AppMenuNode[]) => void;
	readonly refreshAppMenu?: () => void;
	readonly nativeTheme: {
		readonly source: "system" | "light" | "dark";
		shouldUseDarkColors(): boolean;
		onUpdated(listener: () => void): () => void;
		setSource(source: "system" | "light" | "dark"): void;
		setChrome(chrome: NativeChrome): void;
	};
	readonly updater?: HostPrimitiveDeps["updater"];
	readonly onSecondaryWindowOpen?: (request: WindowOpenRequest) => Promise<string>;
	readonly onFocusMain?: () => void;
	readonly onQuit?: () => void;
	readonly onRelaunch?: (safeMode: boolean) => void;
}

const defaultLogger: KernelLogger = {
	debug: () => {},
	info: (msg, ...rest) => console.log(`[kilo-kernel] ${msg}`, ...rest),
	warn: (msg, ...rest) => console.warn(`[kilo-kernel] ${msg}`, ...rest),
	error: (msg, ...rest) => console.error(`[kilo-kernel] ${msg}`, ...rest),
};

export async function startAndroidDesktopKernel(
	options: AndroidDesktopKernelOptions,
): Promise<{ kernel: MainKernel }> {
	const logger = options.logger ?? defaultLogger;
	const kernelStore = createAndroidKvStoreFactory(path.join(options.storageRoot, "kernel"));
	const keybindingsStore = kernelStore({
		defaults: { overrides: {} as Record<string, string | null> },
		namespace: "keybindings",
	});
	const pluginsStore = kernelStore({
		defaults: { disabled: [] as string[] },
		namespace: "plugins",
	});
	const fs = new ScopedFsService((pluginId) => featureFsSandboxDir(options.storageRoot, pluginId));
	let secondarySeq = 0;

	const kernel = createMainKernel({
		registrations: mainRegistrations(),
		webPlugins: bundledWebPluginIds(),
		transport: options.transport,
		logger,
		host: {
			platform: "linux",
			version: options.version,
			rendererOrigins: [...options.rendererOrigins],
			safeMode: false,
			flagOverrides: parseFlagOverrides(options.flagOverrides),
			initialSystem: {
				appearance: options.initialAppearance ?? "dark",
				online: options.initialOnline ?? true,
			},
			confirm: async () => true,
			quit: () => options.onQuit?.(),
			relaunch: ({ safeMode }) => options.onRelaunch?.(safeMode),
			windows: {
				open: async (request) => {
					if (options.onSecondaryWindowOpen) {
						return options.onSecondaryWindowOpen(request);
					}
					secondarySeq += 1;
					return `w${secondarySeq}`;
				},
				focus: () => {},
				close: () => {},
				setHidden: () => {},
				focusMain: () => options.onFocusMain?.(),
			},
			keybindings: {
				load: () => keybindingsStore.get("overrides"),
				save: (overrides) => void keybindingsStore.set({ overrides: { ...overrides } }),
			},
			plugins: {
				loadDisabled: () => {
					const disabled: unknown = pluginsStore.get("disabled");
					return Array.isArray(disabled) ? disabled.filter((id) => typeof id === "string") : [];
				},
				saveDisabled: (disabled) => void pluginsStore.set({ disabled: [...disabled] }),
			},
		},
		hostServices: (pluginId, manifest) =>
			createHostServices(
				{
					storageDir: (id) => featureStorageDir(options.storageRoot, id),
					kv: (dir) => createAndroidKvStoreFactory(dir),
					fs,
					fetch: options.fetch,
					environmentReady: options.environmentReady ?? Promise.resolve(),
					protocol: options.protocol,
					embeddedHosts: options.embeddedHosts,
					...(options.browser ? { browser: options.browser } : {}),
					assets: {
						packagedResourcesPath: options.packagedResourcesPath,
						pluginRoot: () => undefined,
					},
				},
				pluginId,
				manifest,
			),
	});

	provideHostPrimitives(kernel.kernelSdk, {
		focusedWindow: () => undefined,
		dialog: {
			showOpenDialog: (_win, opts) => options.dialog.showOpenDialog(opts),
			showSaveDialog: (_win, opts) => options.dialog.showSaveDialog(opts),
			showMessageBox: (_win, opts) => options.dialog.showMessageBox(opts),
		},
		clipboard: options.clipboard,
		os: options.os,
		dataCollection: options.dataCollection,
		notifications: options.notifications,
		keychain: options.keychain,
		appMenu: options.appMenu ?? (() => {}),
		...(options.refreshAppMenu ? { refreshAppMenu: options.refreshAppMenu } : {}),
		nativeTheme: options.nativeTheme,
		...(options.updater ? { updater: options.updater } : {}),
	});

	await kernel.start({ environmentReady: options.environmentReady ?? Promise.resolve() });
	return { kernel };
}
