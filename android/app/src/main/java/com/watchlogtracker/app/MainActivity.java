package com.watchlogtracker.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.CookieManager;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The app's own plugin (daily background episode check) - must be registered before
        // super.onCreate() creates the bridge.
        registerPlugin(WatchlogBackgroundPlugin.class);
        super.onCreate(savedInstanceState);
        // The bot check before email codes (Cloudflare Turnstile) runs in a frame from
        // watchlogtracker.com (public/turnstile.html), which is third-party to the app's
        // https://localhost pages; Cloudflare asks for third-party cookies in Android WebViews.
        CookieManager.getInstance().setAcceptThirdPartyCookies(getBridge().getWebView(), true);
    }

    // The sign-in QR's link, https://watchlogtracker.com/approve#l=<id>&c=<code>, opened from a
    // camera app (Android App Links, AndroidManifest.xml). Capacitor doesn't follow links itself, so
    // open the app's own approve.html with the same #fragment. BridgeActivity calls this for the
    // launch intent too, after the start page began loading, so this load replaces it.
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        Uri link = intent == null ? null : intent.getData();
        if (getBridge() == null || link == null || !"https".equals(link.getScheme())
                || !"watchlogtracker.com".equals(link.getHost())) {
            return;
        }
        String path = link.getPath();
        if (!"/approve".equals(path) && !"/approve.html".equals(path)) return;
        String fragment = link.getEncodedFragment();
        String target = "https://localhost/approve.html" + (fragment == null ? "" : "#" + fragment);
        // Used once: a recreated activity mustn't open it again.
        setIntent(new Intent(intent).setData(null));
        getBridge().getWebView().post(() -> getBridge().getWebView().loadUrl(target));
    }

    // Capacitor's Bridge doesn't wire the hardware/gesture back button to WebView history by
    // default — without this override, Android's default behavior just closes the Activity.
    // The app is a real multi-page site (no SPA router), so WebView back-history is exactly
    // "the previous page", matching what the in-app back arrows already do.
    @Override
    public void onBackPressed() {
        if (getBridge().getWebView().canGoBack()) {
            getBridge().getWebView().goBack();
        } else {
            super.onBackPressed();
        }
    }
}
