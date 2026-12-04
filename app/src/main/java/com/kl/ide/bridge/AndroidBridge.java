package com.kl.ide.bridge;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.kl.ide.oauth.OAuthManager;
import com.kl.ide.runtime.RuntimeConfig;
import com.kl.ide.runtime.RuntimeManager;
import com.kl.ide.shell.ShizukuBridge;
import com.kl.ide.theme.ThemeManager;
import com.kl.ide.ui.MainActivity;
import com.kl.ide.ui.download.FileDownloader;
import com.kl.ide.ui.splash.LogExporter;
import com.kl.ide.update.AppUpdateManager;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;

/**
 * Capability-hardened JS bridge exposed to the WebView as {@code window.Android}.
 *
 * Security model:
 *  - Unauthenticated shell/password methods ({@code exec}, {@code shizuku}, {@code getCsrfToken})
 *    are NEVER exposed via {@code @JavascriptInterface}.
 *  - Every method requires {@code coreOriginActive == true} (verified by {@code KiloWebViewClient}).
 *  - Privileged plugin, config, OTA install, and directory actions additionally require a
 *    per-instance 256-bit capability token ({@code bridgeAuthToken}) captured inside
 *    {@code __kl_android_boot.js}'s private closure and deleted from {@code window} immediately.
 *  - Heavy plugin operations run asynchronously on background worker threads so {@code JavaBridge}
 *    never stalls UI messages.
 */
public final class AndroidBridge {

    private final Context appContext;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final UiBridge ui = new UiBridge();
    private final ThemeBridge themeBridge;
    private final EngineBridge engine;
    private final EngineConfigJson config;
    private final ExternalUrlBridge external;
    private final ShellBridge shell;
    private final NotificationBridge notification;
    private final String bridgeAuthToken;
    private final String rawInterfaceName;
    private volatile boolean coreOriginActive = false;

    public AndroidBridge(Context context, RuntimeManager runtime,
                         ShizukuBridge shizuku, OAuthManager oauth,
                         ThemeManager theme) {
        Context appContext = context.getApplicationContext();
        this.appContext = appContext;
        this.themeBridge = new ThemeBridge(theme);
        this.engine = new EngineBridge(runtime);
        this.config = new EngineConfigJson(appContext, runtime, engine, shizuku, themeBridge);
        this.external = new ExternalUrlBridge(appContext, oauth);
        this.shell = new ShellBridge(shizuku);
        this.notification = new NotificationBridge(appContext, shizuku);
        this.bridgeAuthToken = generateCapabilityToken();
        this.rawInterfaceName = generateRandomBindingName();
    }

    private static String generateCapabilityToken() {
        byte[] raw = new byte[32];
        new SecureRandom().nextBytes(raw);
        StringBuilder sb = new StringBuilder(64);
        for (byte b : raw) {
            sb.append(String.format("%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static String generateRandomBindingName() {
        byte[] raw = new byte[8];
        new SecureRandom().nextBytes(raw);
        StringBuilder sb = new StringBuilder("__kl_nb_");
        for (byte b : raw) {
            sb.append(String.format("%02x", b & 0xff));
        }
        return sb.toString();
    }

    /** Java-only accessor (never exposed to JS). */
    public String getBridgeAuthToken() {
        return bridgeAuthToken;
    }

    /** Java-only accessor (never exposed to JS). */
    public String getRawInterfaceName() {
        return rawInterfaceName;
    }

    /** Java-only accessor (never exposed to JS). */
    public void setCoreOriginActive(boolean active) {
        this.coreOriginActive = active;
    }

    /** Java-only accessor (never exposed to JS). */
    public boolean isCoreOriginActive() {
        return coreOriginActive;
    }

    /** Java-only accessor (never exposed to JS). */
    public String getInternalConfig() {
        return config.get();
    }

    /** Java-only accessor (never exposed to JS). */
    public String getInternalCsrfToken() {
        return engine.getCsrfToken();
    }

    private boolean isAuthorized(String token) {
        if (!coreOriginActive || token == null || token.length() != bridgeAuthToken.length()) {
            return false;
        }
        return MessageDigest.isEqual(
                token.getBytes(StandardCharsets.UTF_8),
                bridgeAuthToken.getBytes(StandardCharsets.UTF_8));
    }

    public void setActivity(MainActivity activity) {
        ui.setActivity(activity);
    }

    @JavascriptInterface
    public void onUiReady() {
        if (!coreOriginActive) return;
        ui.onUiReady();
    }

    @JavascriptInterface
    public void onUiError(final String errorMessage) {
        if (!coreOriginActive) return;
        ui.onUiError(errorMessage);
    }

    @JavascriptInterface
    public boolean setTheme(String mode) {
        if (!coreOriginActive) return false;
        return themeBridge.setTheme(mode);
    }

    @JavascriptInterface
    public boolean setThemeByUserAuth(final String authToken, final String mode) {
        if (!isAuthorized(authToken)) return false;
        return themeBridge.setThemeByUser(mode);
    }

    @JavascriptInterface
    public void onVisualThemeChanged(String visual) {
        if (!coreOriginActive) return;
        themeBridge.onVisualThemeChanged(visual);
    }

    @JavascriptInterface
    public String getTheme() {
        if (!coreOriginActive) return "system";
        return themeBridge.getTheme();
    }

    @JavascriptInterface
    public boolean isEngineReady() {
        if (!coreOriginActive) return false;
        return engine.isReady();
    }

    public int getEnginePort() {
        return engine.getPort();
    }

    public String getEngineBaseUrl() {
        return engine.getBaseUrl();
    }

    @JavascriptInterface
    public String getConfigAuth(String authToken) {
        if (!isAuthorized(authToken)) {
            return "{}";
        }
        return config.get();
    }

    @JavascriptInterface
    public void openUrlAuth(String authToken, String url) {
        if (!isAuthorized(authToken) || url == null) return;
        String trimmed = url.trim();
        if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) return;
        external.open(trimmed);
    }

    @JavascriptInterface
    public boolean copyClipboardAuth(final String authToken, final String text) {
        if (!isAuthorized(authToken) || text == null) return false;
        mainHandler.post(() -> {
            try {
                android.content.ClipboardManager cm = (android.content.ClipboardManager)
                        appContext.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(android.content.ClipData.newPlainText("Kilo", text));
                }
            } catch (Throwable ignored) {
            }
        });
        return true;
    }

    @JavascriptInterface
    public boolean shizukuAvailable() {
        if (!coreOriginActive) return false;
        return shell.available();
    }

    @JavascriptInterface
    public boolean postNotificationAuth(String authToken, String title, String message, String tag) {
        if (!isAuthorized(authToken)) return false;
        return notification.post(title, message, tag);
    }

    @JavascriptInterface
    public void saveBlobAuth(String authToken, String base64Data, String filename, String mimeType) {
        if (!isAuthorized(authToken) || base64Data == null || base64Data.length() > 180_000_000) {
            return;
        }
        if (MainActivity.activeActivity != null) {
            FileDownloader.handleBlobData(
                    MainActivity.activeActivity, base64Data, filename, mimeType);
        }
    }

    @JavascriptInterface
    public String getPluginsCatalogJson() {
        if (!coreOriginActive) return "{\"plugins\":[]}";
        return engine.getPluginsCatalogJson();
    }

    @JavascriptInterface
    public void fetchPluginsCatalogAsync(final String authToken,
                                         final String callbackId,
                                         final boolean forceRefresh) {
        if (!isAuthorized(authToken)) {
            emitPluginCallback(callbackId, "{\"plugins\":[],\"error\":\"Unauthorized\"}");
            return;
        }
        Thread worker = new Thread(() -> {
            String raw = engine.fetchLivePluginsCatalogJson(forceRefresh);
            emitPluginCallback(callbackId, raw);
        }, "KlCatalogFetch");
        worker.setDaemon(true);
        worker.start();
    }

    @JavascriptInterface
    public String listAndroidPluginsAuth(String authToken) {
        if (!isAuthorized(authToken)) {
            return "{}";
        }
        return engine.listAndroidPlugins();
    }

    private void emitPluginCallback(final String callbackId, final String resultJson) {
        if (callbackId == null || callbackId.isEmpty()) {
            return;
        }
        final String safeCb = JSONObject.quote(callbackId);
        final String safeRes = JSONObject.quote(resultJson != null ? resultJson : "{}");
        mainHandler.post(() -> {
            MainActivity act = MainActivity.activeActivity;
            WebView wv = act != null ? act.getWebView() : null;
            if (wv != null) {
                try {
                    wv.evaluateJavascript(
                            "(window.__klOnPluginOpDone||window.__klOnPluginOpDone)&&"
                                    + "(window.__klOnPluginOpDone||window.__klOnPluginOpDone)("
                                    + safeCb + "," + safeRes + ");",
                            null);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    @JavascriptInterface
    public void installMarketplacePluginAsync(final String authToken,
                                              final String callbackId,
                                              final String pluginName,
                                              final String archiveUrl,
                                              final String catalogId,
                                              final String marketplace,
                                              final String version) {
        if (!isAuthorized(authToken)) {
            emitPluginCallback(callbackId, "{\"ok\":false,\"error\":\"Unauthorized bridge request\"}");
            return;
        }
        Thread worker = new Thread(() -> {
            String raw = engine.installMarketplacePlugin(pluginName, archiveUrl, catalogId, marketplace, version);
            emitPluginCallback(callbackId, raw);
        }, "KlPluginInstall");
        worker.setDaemon(true);
        worker.start();
    }

    @JavascriptInterface
    public void toggleAndroidPluginAsync(final String authToken,
                                         final String callbackId,
                                         final String pluginName,
                                         final boolean enabled) {
        if (!isAuthorized(authToken)) {
            emitPluginCallback(callbackId, "{\"ok\":false,\"error\":\"Unauthorized bridge request\"}");
            return;
        }
        Thread worker = new Thread(() -> {
            String raw = engine.toggleAndroidPlugin(pluginName, enabled);
            emitPluginCallback(callbackId, raw);
        }, "KlPluginToggle");
        worker.setDaemon(true);
        worker.start();
    }

    @JavascriptInterface
    public void uninstallMarketplacePluginAsync(final String authToken,
                                                final String callbackId,
                                                final String pluginName) {
        if (!isAuthorized(authToken)) {
            emitPluginCallback(callbackId, "{\"ok\":false,\"error\":\"Unauthorized bridge request\"}");
            return;
        }
        Thread worker = new Thread(() -> {
            boolean ok = engine.uninstallMarketplacePlugin(pluginName);
            emitPluginCallback(callbackId, "{\"ok\":" + ok + "}");
        }, "KlPluginUninstall");
        worker.setDaemon(true);
        worker.start();
    }

    @JavascriptInterface
    public String getMicAccessStatus() {
        if (!coreOriginActive) return "denied";
        try {
            if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.M) {
                return "granted";
            }
            MainActivity act = MainActivity.activeActivity;
            Context ctx = act != null ? act : appContext;
            if (ctx != null && ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO)
                    == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                return "granted";
            }
            return "not-determined";
        } catch (Throwable t) {
            return "not-determined";
        }
    }

    @JavascriptInterface
    public void requestMicAccess(final String callbackId) {
        if (!coreOriginActive) return;
        MainActivity act = MainActivity.activeActivity;
        if (act != null) {
            act.requestMicAccessFromJs(callbackId);
        }
    }

    @JavascriptInterface
    public void openAppSettingsAuth(String authToken) {
        if (!isAuthorized(authToken)) return;
        try {
            MainActivity act = MainActivity.activeActivity;
            Context ctx = act != null ? act : appContext;
            if (ctx != null) {
                android.content.Intent intent = new android.content.Intent(
                        android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(android.net.Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            }
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public String getAppVersion() {
        if (!coreOriginActive) return RuntimeConfig.CORE_VERSION;
        try {
            return AppUpdateManager.getInstance(appContext).getInstalledVersion();
        } catch (Throwable t) {
            return RuntimeConfig.CORE_VERSION;
        }
    }

    @JavascriptInterface
    public String getUpdateStateJson() {
        if (!coreOriginActive) return "{\"type\":\"idle\"}";
        try {
            return AppUpdateManager.getInstance(appContext).getStateJson();
        } catch (Throwable t) {
            return "{\"type\":\"idle\"}";
        }
    }

    @JavascriptInterface
    public void checkForAppUpdates(boolean manual) {
        if (!coreOriginActive) return;
        try {
            AppUpdateManager.getInstance(appContext).checkForUpdates(manual);
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public void checkForAppUpdatesAsync(final String authToken, final String callbackId, final boolean manual) {
        if (!isAuthorized(authToken)) {
            if (callbackId != null && !callbackId.isEmpty()) {
                final String safeCb = JSONObject.quote(callbackId);
                mainHandler.post(() -> {
                    MainActivity act = MainActivity.activeActivity;
                    WebView wv = act != null ? act.getWebView() : null;
                    if (wv != null) {
                        try {
                            wv.evaluateJavascript(
                                    "window.__klOnUpdateCheckDone&&window.__klOnUpdateCheckDone("
                                            + safeCb + ",'{\"outcome\":\"error\",\"message\":\"Unauthorized\"}');",
                                    null);
                        } catch (Throwable ignored) {
                        }
                    }
                });
            }
            return;
        }
        try {
            AppUpdateManager.getInstance(appContext).checkForUpdatesAsync(manual, callbackId);
        } catch (Throwable t) {
            final String safeCb = JSONObject.quote(callbackId != null ? callbackId : "");
            final String safeErr = JSONObject.quote("{\"outcome\":\"error\",\"message\":"
                    + JSONObject.quote(t.getMessage() != null ? t.getMessage() : "Update check failed") + "}");
            mainHandler.post(() -> {
                MainActivity act = MainActivity.activeActivity;
                WebView wv = act != null ? act.getWebView() : null;
                if (wv != null) {
                    try {
                        wv.evaluateJavascript(
                                "window.__klOnUpdateCheckDone&&window.__klOnUpdateCheckDone("
                                        + safeCb + "," + safeErr + ");",
                                null);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }
    }

    @JavascriptInterface
    public void downloadAppUpdateAuth(String authToken) {
        if (!isAuthorized(authToken)) return;
        try {
            AppUpdateManager.getInstance(appContext).startDownload();
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public boolean getUpdateAutoDownload() {
        if (!coreOriginActive) return false;
        try {
            return AppUpdateManager.getInstance(appContext).getAutoDownload();
        } catch (Throwable ignored) {
            return false;
        }
    }

    @JavascriptInterface
    public void setUpdateAutoDownloadAuth(String authToken, boolean enabled) {
        if (!isAuthorized(authToken)) return;
        try {
            AppUpdateManager.getInstance(appContext).setAutoDownload(enabled);
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public boolean revealDiagnosticsFileAuth(final String authToken, final String targetPath) {
        if (!isAuthorized(authToken)) {
            return false;
        }
        mainHandler.post(() -> {
            try {
                String p = targetPath != null ? targetPath.trim() : "";
                if (p.isEmpty() || p.endsWith("core.log")) {
                    LogExporter.saveAndShare(appContext);
                    return;
                }
                java.io.File src = new java.io.File(p).getCanonicalFile();
                String filesRoot = appContext.getFilesDir().getCanonicalPath();
                if (!src.isFile() || !src.getPath().startsWith(filesRoot + java.io.File.separator)) {
                    LogExporter.saveAndShare(appContext);
                    return;
                }
                java.io.File dlDir = android.os.Environment.getExternalStoragePublicDirectory(
                        android.os.Environment.DIRECTORY_DOWNLOADS);
                if (dlDir == null) {
                    dlDir = new java.io.File("/storage/emulated/0/Download");
                }
                if (!dlDir.exists()) {
                    dlDir.mkdirs();
                }
                String baseName = src.getName();
                if (!baseName.startsWith("kilo-")) {
                    baseName = "kilo-" + baseName;
                }
                java.io.File dst = new java.io.File(dlDir, baseName);
                try (java.io.FileInputStream in = new java.io.FileInputStream(src);
                     java.io.FileOutputStream out = new java.io.FileOutputStream(dst)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                    }
                }
                android.widget.Toast.makeText(
                        appContext,
                        dst.getAbsolutePath(),
                        android.widget.Toast.LENGTH_LONG).show();
                android.content.Intent send = new android.content.Intent(android.content.Intent.ACTION_SEND);
                send.setType("text/plain");
                send.putExtra(android.content.Intent.EXTRA_SUBJECT, baseName);
                if (dst.length() < 250_000L) {
                    StringBuilder sb = new StringBuilder();
                    try (java.io.BufferedReader br = new java.io.BufferedReader(
                            new java.io.InputStreamReader(new java.io.FileInputStream(dst), StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) {
                            sb.append(line).append('\n');
                        }
                    }
                    send.putExtra(android.content.Intent.EXTRA_TEXT, sb.toString());
                }
                android.content.Intent chooser = android.content.Intent.createChooser(send, baseName);
                chooser.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
                appContext.startActivity(chooser);
            } catch (Throwable ignored) {
                LogExporter.saveAndShare(appContext);
            }
        });
        return true;
    }

    @JavascriptInterface
    public void applyAppUpdateAuth(String authToken) {
        if (!isAuthorized(authToken)) return;
        try {
            AppUpdateManager.getInstance(appContext).applyUpdate();
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public String getExternalStoragePath() {
        if (!coreOriginActive) return "/storage/emulated/0";
        try {
            java.io.File ext = android.os.Environment.getExternalStorageDirectory();
            if (ext != null) {
                return ext.getAbsolutePath();
            }
        } catch (Throwable ignored) {
        }
        return "/storage/emulated/0";
    }

    @JavascriptInterface
    public void pickProjectDirectoryAuth(final String authToken, final String callbackId) {
        MainActivity act = MainActivity.activeActivity;
        if (!isAuthorized(authToken) || act == null) {
            if (act != null && act.getWebView() != null && callbackId != null) {
                final String safeId = JSONObject.quote(callbackId);
                mainHandler.post(() -> {
                    try {
                        act.getWebView().evaluateJavascript(
                                "window.__klOnDirectoryPicked&&window.__klOnDirectoryPicked(" + safeId + ",'');", null);
                    } catch (Throwable ignored) {
                    }
                });
            }
            return;
        }
        act.pickProjectDirectoryFromJs(callbackId);
    }

    @JavascriptInterface
    public String createProjectDirectoryAuth(String authToken, String parentPath, String folderName) {
        if (!isAuthorized(authToken)) {
            return jsonError("Unauthorized bridge request");
        }
        try {
            if (folderName == null || folderName.trim().isEmpty()) {
                return jsonError("Empty folder name");
            }
            String cleanName = folderName.trim().replace('\\', '/');
            if (cleanName.contains("..") || cleanName.indexOf('/') >= 0 || cleanName.indexOf('\0') >= 0) {
                return jsonError("Invalid folder name");
            }
            String extRoot = getExternalStoragePath();
            String base = (parentPath == null || parentPath.trim().isEmpty())
                    ? extRoot + "/Documents"
                    : parentPath.trim();
            java.io.File target = new java.io.File(base, cleanName).getCanonicalFile();
            String canonTarget = target.getPath();
            String canonExt = new java.io.File(extRoot).getCanonicalPath();
            String canonInternalWs = new java.io.File(appContext.getFilesDir(), "workspace").getCanonicalPath();
            boolean allowed = canonTarget.startsWith(canonExt + java.io.File.separator)
                    || canonTarget.equals(canonInternalWs)
                    || canonTarget.startsWith(canonInternalWs + java.io.File.separator);
            if (!allowed) {
                return jsonError("Parent directory must reside inside shared storage or workspace");
            }
            if (!target.exists() && !target.mkdirs()) {
                return jsonError("Cannot create directory: " + target.getAbsolutePath());
            }
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("path", target.getAbsolutePath());
            return out.toString();
        } catch (Throwable t) {
            return jsonError(String.valueOf(t.getMessage()));
        }
    }

    private static String jsonError(String message) {
        try {
            JSONObject err = new JSONObject();
            err.put("ok", false);
            err.put("error", message != null ? message : "Unknown error");
            return err.toString();
        } catch (Exception ignored) {
            return "{\"ok\":false,\"error\":\"Bridge error\"}";
        }
    }
}
