package com.watchlogtracker.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.TimeUnit;

/**
 * The app's bridge to {@link EpisodeCheckWorker}. notifications.js calls configure() after every
 * notification refresh with the active profile's TMDB key and tracked shows (the worker can't
 * read the app's IndexedDB), and whether notifications are on. On: a daily background check is
 * kept scheduled. Off (disabled, no profile, permission refused): it's cancelled.
 *
 * The key is stored in this app's private SharedPreferences - the same protection as the
 * WebView's localStorage, where the app already keeps it.
 *
 * Also the update pop-up's native side (appUpdate.js): the installed version, and downloading and
 * installing a new one ({@link AppUpdater}).
 */
@CapacitorPlugin(name = "WatchlogBackground")
public class WatchlogBackgroundPlugin extends Plugin {
    static final String PREFS = "watchlog_background";
    static final String WORK_NAME = "watchlog-episode-check";

    @PluginMethod
    public void configure(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        JSArray shows = call.getArray("shows", new JSArray());

        SharedPreferences.Editor editor = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        editor.putBoolean("enabled", enabled);
        editor.putString("apiKey", enabled ? call.getString("apiKey", "") : "");
        // TMDB itself, or the Watchlog server's TMDB proxy for an online profile (same request shape).
        editor.putString("tmdbBaseUrl", enabled ? call.getString("tmdbBaseUrl", "") : "");
        editor.putInt("notifyHour", call.getInt("notifyHour", 18));
        editor.putString("smallIcon", call.getString("smallIcon"));
        editor.putString("shows", shows.toString());
        editor.apply();

        WorkManager workManager = WorkManager.getInstance(getContext());
        if (enabled) {
            Constraints constraints = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
            PeriodicWorkRequest work = new PeriodicWorkRequest.Builder(EpisodeCheckWorker.class, 24, TimeUnit.HOURS)
                .setConstraints(constraints)
                .build();
            // KEEP: re-configuring on every app open must not keep pushing the next run back.
            workManager.enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, work);
        } else {
            workManager.cancelUniqueWork(WORK_NAME);
        }
        call.resolve();
    }

    /** Runs one check right away (for testing the background path without waiting a day). */
    @PluginMethod
    public void runNow(PluginCall call) {
        WorkManager.getInstance(getContext()).enqueue(new OneTimeWorkRequest.Builder(EpisodeCheckWorker.class).build());
        JSObject result = new JSObject();
        result.put("queued", true);
        call.resolve(result);
    }

    // The installed version (versionName/versionCode from app/build.gradle), shown at the bottom of
    // Settings.
    @PluginMethod
    public void getAppInfo(PluginCall call) {
        JSObject result = new JSObject();
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            result.put("versionName", info.versionName);
            result.put("versionCode", info.versionCode);
        } catch (Exception e) {
            result.put("versionName", "");
        }
        call.resolve(result);
    }

    // Every app start deletes update files: the one just installed, or one left by a cancelled
    // install or download.
    @Override
    public void load() {
        AppUpdater.clear(getContext());
    }

    /** { supported, allowed }: can the app install an update itself, and has the person let it. */
    @PluginMethod
    public void getUpdateSupport(PluginCall call) {
        JSObject result = new JSObject();
        result.put("supported", AppUpdater.supported());
        result.put("allowed", AppUpdater.allowed(getContext()));
        call.resolve(result);
    }

    /** Android's "Install unknown apps" switch for Watchlog. */
    @PluginMethod
    public void openInstallSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            call.resolve();
            return;
        }
        try {
            getActivity().startActivity(new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            ));
            call.resolve();
        } catch (Exception e) {
            call.reject("Couldn't open the settings", "failed", e);
        }
    }

    /**
     * Downloads { url, version, sha256? } and checks it, sending "updateProgress" events
     * { received, total } (total is -1 when unknown). Rejects with code "cancelled" or "failed".
     */
    @PluginMethod
    public void downloadUpdate(PluginCall call) {
        String url = call.getString("url", "");
        if (!url.startsWith(AppUpdater.RELEASES_PREFIX)) {
            call.reject("Not a Watchlog release", "failed");
            return;
        }
        AppUpdater.download(getContext(), url, call.getString("sha256"), call.getString("version", ""), new AppUpdater.Listener() {
            @Override
            public void onProgress(long received, long total) {
                JSObject progress = new JSObject();
                progress.put("received", received);
                progress.put("total", total);
                notifyListeners("updateProgress", progress);
            }

            @Override
            public void onReady() {
                call.resolve();
            }

            @Override
            public void onFailed(String code, String message) {
                call.reject(message, code);
            }
        });
    }

    @PluginMethod
    public void cancelUpdate(PluginCall call) {
        AppUpdater.cancel();
        call.resolve();
    }

    /** Opens Android's installer on the downloaded file; the person confirms there. */
    @PluginMethod
    public void installUpdate(PluginCall call) {
        try {
            getActivity().startActivity(AppUpdater.installIntent(getContext()));
            call.resolve();
        } catch (Exception e) {
            call.reject("Couldn't open the installer", "failed", e);
        }
    }
}
