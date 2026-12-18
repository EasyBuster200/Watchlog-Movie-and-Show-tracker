package com.watchlogtracker.app;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The update pop-up's native half (appUpdate.js, through {@link WatchlogBackgroundPlugin}):
 * downloads a release's APK into the app's private cache, checks it, and opens Android's installer
 * on it. Nothing goes to the phone's Downloads folder, so the app can delete the file itself: every
 * app start clears the folder, which covers the start right after an update, a cancelled install
 * and a half-finished download.
 */
final class AppUpdater {
    static final String RELEASES_PREFIX =
        "https://github.com/EasyBuster200/Watchlog-Movie-and-Show-tracker/releases/";
    private static final String APK_TYPE = "application/vnd.android.package-archive";
    private static final int TIMEOUT_MS = 20_000;
    private static final long PROGRESS_EVERY_MS = 150;

    // One thread for downloading and clearing, so a clear never runs in the middle of a download.
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    // Set to true to stop the download in progress; each download has its own.
    private static AtomicBoolean current = new AtomicBoolean();

    interface Listener {
        void onProgress(long received, long total);
        void onReady();
        void onFailed(String code, String message);
    }

    private AppUpdater() {}

    private static File folder(Context context) {
        return new File(context.getCacheDir(), "updates");
    }

    private static File apk(Context context) {
        return new File(folder(context), "Watchlog.apk");
    }

    /** Android's installer reads a FileProvider content:// URI only from Android 7. */
    static boolean supported() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.N;
    }

    /** Whether "Install unknown apps" is on for Watchlog (a per-app switch from Android 8). */
    static boolean allowed(Context context) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O
            || context.getPackageManager().canRequestPackageInstalls();
    }

    static synchronized void cancel() {
        current.set(true);
    }

    private static synchronized AtomicBoolean begin() {
        current.set(true);
        current = new AtomicBoolean();
        return current;
    }

    /** Stops any download and deletes every downloaded file. */
    static void clear(Context context) {
        cancel();
        EXECUTOR.execute(() -> deleteFiles(context));
    }

    private static void deleteFiles(Context context) {
        File[] files = folder(context).listFiles();
        if (files == null) return;
        for (File file : files) Log.i("WatchlogUpdate", file.getName() + (file.delete() ? " deleted" : " not deleted"));
    }

    static void download(Context context, String url, String sha256, String version, Listener listener) {
        AtomicBoolean cancelled = begin();
        EXECUTOR.execute(() -> {
            try {
                deleteFiles(context);
                File file = apk(context);
                fetch(url, sha256, file, cancelled, listener);
                if (!cancelled.get()) check(context, file, version);
                if (cancelled.get()) {
                    deleteFiles(context);
                    listener.onFailed("cancelled", "Cancelled");
                } else {
                    listener.onReady();
                }
            } catch (Exception e) {
                deleteFiles(context);
                listener.onFailed(cancelled.get() ? "cancelled" : "failed", String.valueOf(e.getMessage()));
            }
        });
    }

    private static void fetch(String url, String sha256, File file, AtomicBoolean cancelled, Listener listener)
            throws Exception {
        if (!file.getParentFile().isDirectory() && !file.getParentFile().mkdirs()) {
            throw new IOException("No room for the update");
        }
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        try {
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
            // Uncompressed, so Content-Length is the file's size.
            connection.setRequestProperty("Accept-Encoding", "identity");
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) throw new IOException("GitHub answered " + status);
            long total = connection.getContentLength();
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long received = 0;
            long reportedAt = 0;
            try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(file)) {
                byte[] buffer = new byte[32 * 1024];
                int read;
                while ((read = in.read(buffer)) != -1) {
                    if (cancelled.get()) return;
                    out.write(buffer, 0, read);
                    digest.update(buffer, 0, read);
                    received += read;
                    long now = System.currentTimeMillis();
                    if (now - reportedAt >= PROGRESS_EVERY_MS) {
                        reportedAt = now;
                        listener.onProgress(received, total);
                    }
                }
            }
            if (total > 0 && received != total) throw new IOException("The download stopped early");
            listener.onProgress(received, total > 0 ? total : received);
            if (sha256 != null && !sha256.isEmpty() && !sha256.equalsIgnoreCase(hex(digest.digest()))) {
                throw new IOException("The download doesn't match the release");
            }
        } finally {
            connection.disconnect();
        }
    }

    // The file must be this app, the release's own version, and not older than what's installed.
    // (Android itself refuses one signed with another key.)
    private static void check(Context context, File file, String version) throws Exception {
        PackageManager packages = context.getPackageManager();
        PackageInfo downloaded = packages.getPackageArchiveInfo(file.getPath(), 0);
        if (downloaded == null || !context.getPackageName().equals(downloaded.packageName)) {
            throw new IOException("The download isn't Watchlog");
        }
        PackageInfo installed = packages.getPackageInfo(context.getPackageName(), 0);
        if (!version.equals(downloaded.versionName)
                || PackageInfoCompat.getLongVersionCode(downloaded) < PackageInfoCompat.getLongVersionCode(installed)) {
            throw new IOException("The download isn't the new version");
        }
    }

    private static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder();
        for (byte b : bytes) text.append(String.format(Locale.ROOT, "%02x", b));
        return text.toString();
    }

    /** Android's "Update this app?" screen for the downloaded file. */
    static Intent installIntent(Context context) throws IOException {
        File file = apk(context);
        if (!file.isFile()) throw new IOException("Nothing downloaded");
        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
        return new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, APK_TYPE)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }
}
