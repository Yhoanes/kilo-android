package com.kl.ide.core;

import com.kl.ide.install.EnvInstaller;
import com.kl.ide.runtime.RuntimeManager;
import com.kl.ide.security.SecretStore;

import java.io.File;
import java.util.Map;

/** Builds the clean Android ARM64 ProcessBuilder environment for Kilo Host. */
public final class CoreEnvironment {

    private CoreEnvironment() {
    }

    public static void apply(RuntimeManager runtime, ProcessBuilder pb) {
        Map<String, String> env = pb.environment();
        File filesDir = runtime.appContext().getFilesDir();
        File bin = runtime.getBinDir();
        File cert = runtime.getCertFile();
        File kiloDir = runtime.getKiloDir();
        File appData = runtime.getKiloDataDir();
        File prefix = EnvInstaller.prefix(runtime.appContext());
        File prefixBin = new File(prefix, "bin");
        File tmpDir = new File(prefix, "tmp");
        if (!tmpDir.isDirectory()) {
            tmpDir.mkdirs();
        }
        File localBin = new File(filesDir, ".local/bin");
        if (!localBin.isDirectory()) {
            localBin.mkdirs();
        }

        env.put("HOME", filesDir.getAbsolutePath());
        env.put("PREFIX", prefix.getAbsolutePath());
        env.put("TMPDIR", tmpDir.getAbsolutePath());
        env.put("KILO_DATA_DIR", kiloDir.getAbsolutePath());
        env.put("KL_APP_VERSION", com.kl.ide.BuildConfig.VERSION_NAME);
        env.put("KL_ANDROID_LAUNCH_SIGNAL", "1");
        env.put("KL_ANDROID_PKG", runtime.appContext().getPackageName());
        env.put("KL_OAUTH_SCHEME", com.kl.ide.BuildConfig.OAUTH_SCHEME);
        env.put("KL_SERVER_AUTH_TOKEN", runtime.getCsrfToken());
        File kiloBinShim = new File(bin, "kilo");
        File kiloCli = new File(runtime.getRuntimeDir(), "kilo-cli/kilo");
        if (!kiloCli.isFile()) {
            kiloCli = new File(runtime.getRuntimeDir(), "kilo-cli/bin/kilo");
        }
        if (kiloBinShim.isFile() && kiloCli.isFile()) {
            env.put("KILO_CODE_CLI_PATH", kiloBinShim.getAbsolutePath());
        } else if (kiloCli.isFile()) {
            env.put("KILO_CODE_CLI_PATH", kiloCli.getAbsolutePath());
        }

        // Hardware-backed Android Keystore AES-256-GCM master secret
        String credentialSecret = SecretStore.getOrCreateCredentialSecret(runtime.appContext());
        if (credentialSecret != null && credentialSecret.length() >= 32) {
            env.put("KL_CREDENTIAL_SECRET", credentialSecret);
        }

        File defaultWs = runtime.getDefaultWorkspaceDir();
        if (defaultWs != null && defaultWs.isDirectory()) {
            env.put("KL_SERVER_WORKSPACE", defaultWs.getAbsolutePath());
        }

        env.put("XDG_CONFIG_HOME", new File(filesDir, ".config").getAbsolutePath());
        env.put("XDG_DATA_HOME", new File(filesDir, ".local/share").getAbsolutePath());
        env.put("XDG_STATE_HOME", new File(filesDir, ".local/state").getAbsolutePath());
        File cacheRoot = new File(filesDir, ".cache");
        File v8CacheDir = new File(cacheRoot, "v8-compile-cache");
        if (!v8CacheDir.isDirectory()) {
            v8CacheDir.mkdirs();
        }
        env.put("XDG_CACHE_HOME", cacheRoot.getAbsolutePath());
        env.put("NODE_COMPILE_CACHE", v8CacheDir.getAbsolutePath());
        env.put("KILO_APP_DATA_DIR", appData.getAbsolutePath());
        env.put("GHIDRA_HEADLESS_MAXMEM", "768M");

        env.put("SSL_CERT_FILE", cert.getAbsolutePath());
        env.put("SSL_CERT_DIR", cert.getParentFile().getAbsolutePath());
        env.put("CURL_CA_BUNDLE", cert.getAbsolutePath());
        env.put("GIT_SSL_CAINFO", cert.getAbsolutePath());
        env.put("NODE_EXTRA_CA_CERTS", cert.getAbsolutePath());
        env.put("GIT_CONFIG_NOSYSTEM", "1");
        File gitCore = new File(prefix, "libexec/git-core");
        if (gitCore.isDirectory()) {
            env.put("GIT_EXEC_PATH", gitCore.getAbsolutePath());
        }

        File opensslCnf = new File(prefix, "etc/tls/openssl.cnf");
        if (opensslCnf.isFile()) {
            env.put("OPENSSL_CONF", opensslCnf.getAbsolutePath());
        }

        String sysPath = env.get("PATH");
        // runtime/bin precedes usr/bin for processes launched from glibc node.elf (LD_LIBRARY_PATH unset)
        // so Bionic tools resolve through kl-box / runtime/bin bridges that restore LD_LIBRARY_PATH=$PREFIX/lib.
        String basePath = bin.getAbsolutePath()
                + File.pathSeparator + prefixBin.getAbsolutePath()
                + File.pathSeparator + localBin.getAbsolutePath();
        env.put("PATH", (sysPath == null || sysPath.isEmpty())
                ? basePath + ":/system/bin"
                : basePath + File.pathSeparator + sysPath);

        File bashBridge = new File(bin, "bash");
        env.put("SHELL", bashBridge.getAbsolutePath());
        env.put("KL_SHELL_PATH", bashBridge.getAbsolutePath());
        env.put("BROWSER", new File(bin, "xdg-open").getAbsolutePath());
        String chromeShim = new File(bin, "chrome").getAbsolutePath();
        env.put("CHROME_PATH", chromeShim);
        env.put("PUPPETEER_EXECUTABLE_PATH", chromeShim);
        env.put("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH", chromeShim);
        env.put("TERM", "xterm-256color");
        env.put("COLORTERM", "truecolor");
        env.put("LANG", "C.UTF-8");
        env.put("LC_ALL", "C.UTF-8");
        env.put("JDK_JAVA_OPTIONS", "-Duser.home=" + filesDir.getAbsolutePath()
                + " -Djava.io.tmpdir=" + tmpDir.getAbsolutePath());

        env.remove("LD_LIBRARY_PATH");
        env.remove("LD_PRELOAD");
        env.remove("NODE_OPTIONS");
    }
}
