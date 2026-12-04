import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig, loadEnv } from "vite";

import {
	createViteEnvironmentDefinitions,
	requireViteEnvironmentVariable,
} from "./config/build-environment.js";
import { getUpdatePublishUrls } from "./config/release.js";
import { sentryReleaseName } from "./config/sentry-release.js";
import appInfo from "./package.json";

const root = path.dirname(fileURLToPath(import.meta.url));

const NATIVE_EXTERNALS = [
	"electron",
	"better-sqlite3",
	"node-pty",
	"@parcel/watcher",
	"@github/keytar",
	"@vscode/windows-ca-certs",
	"fsevents",
];

export default defineConfig(() => {
	const track = "stable" as const;
	const viteEnvironment = {
		...loadEnv(track, root, "VITE_"),
		...(process.env.VITE_AUTH_CLIENT_ID
			? { VITE_AUTH_CLIENT_ID: process.env.VITE_AUTH_CLIENT_ID }
			: {}),
	};
	requireViteEnvironmentVariable(track, viteEnvironment, "VITE_AUTH_CLIENT_ID");
	const sentryRelease = sentryReleaseName(appInfo.version);

	const external: Array<string | RegExp> = [
		...NATIVE_EXTERNALS,
		new RegExp(
			`^(${NATIVE_EXTERNALS.map((s) => s.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")).join("|")})/.+`,
		),
		...builtinModules,
		...builtinModules.map((b) => `node:${b}`),
	];

	return {
		define: {
			...createViteEnvironmentDefinitions(viteEnvironment),
			RELEASE_TRACK: JSON.stringify(track),
			SENTRY_RELEASE_NAME: JSON.stringify(sentryRelease),
			UPDATE_PUBLISH_URLS: JSON.stringify(getUpdatePublishUrls(process.env, track)),
		},
		resolve: {
			alias: {
				$config: path.resolve(root, "config"),
			},
			conditions: ["node"],
			mainFields: ["module", "jsnext:main", "jsnext"],
		},
		build: {
			sourcemap: false,
			outDir: ".vite/android-build",
			emptyOutDir: true,
			lib: {
				entry: { "android-kernel": "src/main/android-kernel-entry.ts" },
				formats: ["es"],
				fileName: (_format, name) => `${name}.mjs`,
			},
			rollupOptions: {
				platform: "node",
				external,
			},
		},
	};
});
