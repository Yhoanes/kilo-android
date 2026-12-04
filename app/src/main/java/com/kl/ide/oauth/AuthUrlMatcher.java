package com.kl.ide.oauth;

import android.net.Uri;

import java.util.Locale;

/** Recognizes Kilo (kilo.ai / kilocode.ai) and third-party OAuth URLs that must open in Chrome Custom Tabs. */
public final class AuthUrlMatcher {

    public boolean isAuthUrl(String url) {
        if (url == null) {
            return false;
        }
        Uri uri;
        try {
            uri = Uri.parse(url);
        } catch (Exception e) {
            return false;
        }
        String scheme = uri.getScheme();
        if (scheme == null
                || (!scheme.equalsIgnoreCase("http") && !scheme.equalsIgnoreCase("https"))) {
            return false;
        }
        String host = uri.getHost();
        if (host == null) {
            return false;
        }
        host = host.toLowerCase(Locale.US);
        String path = uri.getPath();
        if (path == null) {
            path = "";
        }

        // Kilo Cloud & Clerk OAuth / Device Authorization / Login endpoints
        if (host.equals("kilo.ai") || host.endsWith(".kilo.ai")
                || host.equals("kilocode.ai") || host.endsWith(".kilocode.ai")
                || host.endsWith(".clerk.accounts.dev")) {
            return path.contains("oauth") || path.contains("login") || path.contains("authorize")
                    || path.contains("auth") || path.contains("device") || path.contains("verify")
                    || path.contains("sign-in") || path.contains("sso") || path.contains("cli");
        }
        if (host.equals("accounts.google.com") || host.endsWith(".accounts.google.com")
                || host.equals("accounts.googleusercontent.com")
                || host.equals("oauth2.googleapis.com")
                || host.equals("auth.openai.com")
                || host.equals("login.microsoftonline.com")
                || host.endsWith(".feishu.cn")
                || host.endsWith(".larksuite.com")) {
            return true;
        }
        if ((host.equals("google.com") || host.endsWith(".google.com"))
                && path.contains("/o/oauth2")) {
            return true;
        }
        if (host.equals("github.com") && path.startsWith("/login/")) {
            return true;
        }
        return false;
    }
}
