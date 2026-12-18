package com.greeneatfood.babdaeri.counter;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

import javax.net.ssl.HttpsURLConnection;

/**
 * Updates this app from the counter web site, because it is not installed from a store.
 *
 * https://greeneatgo.vercel.app/counter/app/version.json names the newest build, its file,
 * size and SHA-256. A newer build is downloaded from the same folder, checked against that
 * hash and handed to the system installer. Android itself refuses a file that is not signed
 * with this app's key. Nothing the web page says chooses the address: both are fixed here.
 *
 * The system shows its own "update?" screen; on Android 12+ an app updating itself may be
 * installed without it once "install unknown apps" was allowed for this app.
 */
final class Updater {
    static final String HOST = "greeneatgo.vercel.app";
    static final String BASE = "https://" + HOST + "/counter/app/";
    static final String ACTION_STATUS = "com.greeneatfood.babdaeri.counter.UPDATE_STATUS";
    private static final Pattern FILE_NAME = Pattern.compile("^[A-Za-z0-9._-]{1,80}\\.apk$");
    private static final Pattern SHA256 = Pattern.compile("^[0-9a-f]{64}$");
    private static final long MAX_APK_BYTES = 40L * 1024 * 1024;
    private static final int MAX_JSON_BYTES = 16 * 1024;
    private static final int TIMEOUT_MS = 15000;

    interface Listener {
        void onState(String json);
    }

    private static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private static volatile Listener listener;
    private static volatile JSONObject newest;      // last version.json that named a newer build
    private static volatile boolean installing;

    private Updater() {}

    static void listen(Listener next) {
        listener = next;
    }

    static String info() {
        return base("idle").toString();
    }

    private static JSONObject base(String state) {
        JSONObject out = new JSONObject();
        try {
            out.put("state", state);
            out.put("build", BuildConfig.VERSION_CODE);
            out.put("version", BuildConfig.VERSION_NAME);
            JSONObject next = newest;
            if (next != null) {
                out.put("latestBuild", next.optInt("build"));
                out.put("latestVersion", next.optString("version"));
            }
        } catch (JSONException impossible) {
            // Only fixed keys and plain values are put.
        }
        return out;
    }

    static void emit(JSONObject state) {
        Listener current = listener;
        if (current != null) current.onState(state.toString());
    }

    private static void fail(String message) {
        JSONObject out = base("failed");
        try {
            out.put("message", message);
        } catch (JSONException impossible) {
            // A plain string.
        }
        emit(out);
    }

    /** Ask the site which build is newest. */
    static void check() {
        if (installing) return;
        worker.execute(() -> {
            emit(base("checking"));
            try {
                JSONObject version = fetchVersion();
                newest = version.getInt("build") > BuildConfig.VERSION_CODE ? version : null;
                emit(base(newest != null ? "available" : "latest"));
            } catch (Exception problem) {
                fail("새 버전을 확인하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.");
            }
        });
    }

    /** Download the newer build, check it, and hand it to the system installer. */
    static void install(Context context) {
        final Context app = context.getApplicationContext();
        if (installing) return;
        installing = true;
        worker.execute(() -> {
            PackageInstaller.Session session = null;
            try {
                JSONObject version = fetchVersion();            // never trust a stale answer
                if (version.getInt("build") <= BuildConfig.VERSION_CODE) {
                    newest = null;
                    emit(base("latest"));
                    return;
                }
                newest = version;
                String file = version.getString("file"), expected = version.getString("sha256");
                if (!FILE_NAME.matcher(file).matches() || !SHA256.matcher(expected).matches()) {
                    throw new IOException("bad version file");
                }
                PackageInstaller installer = app.getPackageManager().getPackageInstaller();
                PackageInstaller.SessionParams params =
                        new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(app.getPackageName());
                if (Build.VERSION.SDK_INT >= 31) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
                }
                int id = installer.createSession(params);
                session = installer.openSession(id);
                String actual = download(file, session);
                if (!expected.equals(actual)) throw new IOException("hash mismatch");

                Intent status = new Intent(app, StatusReceiver.class).setAction(ACTION_STATUS);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                session.commit(PendingIntent.getBroadcast(app, id, status, flags).getIntentSender());
                session.close();
                session = null;
                emit(base("installing"));
            } catch (Exception problem) {
                fail("새 버전을 받지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.");
            } finally {
                if (session != null) {
                    try {
                        session.abandon();
                    } catch (RuntimeException ignored) {
                        // Already gone.
                    }
                }
                installing = false;
            }
        });
    }

    private static HttpsURLConnection open(String name) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(BASE + name).openConnection();
        connection.setConnectTimeout(TIMEOUT_MS);
        connection.setReadTimeout(TIMEOUT_MS);
        connection.setInstanceFollowRedirects(false);       // the file lives on this host only
        connection.setUseCaches(false);
        connection.setRequestProperty("Cache-Control", "no-cache");
        if (connection.getResponseCode() != 200) {
            connection.disconnect();
            throw new IOException("HTTP " + connection.getResponseCode());
        }
        return connection;
    }

    private static JSONObject fetchVersion() throws IOException, JSONException {
        HttpsURLConnection connection = open("version.json");
        try (InputStream in = connection.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] chunk = new byte[4096];
            int read;
            while ((read = in.read(chunk)) != -1) {
                out.write(chunk, 0, read);
                if (out.size() > MAX_JSON_BYTES) throw new IOException("version file too large");
            }
            return new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
        } finally {
            connection.disconnect();
        }
    }

    /** Streams the file into the install session and returns its SHA-256. */
    private static String download(String file, PackageInstaller.Session session) throws Exception {
        HttpsURLConnection connection = open(file);
        long total = connection.getContentLengthLong();
        if (total > MAX_APK_BYTES) {
            connection.disconnect();
            throw new IOException("file too large");
        }
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        long done = 0;
        int shown = -1;
        try (InputStream in = connection.getInputStream();
             OutputStream out = session.openWrite("base.apk", 0, total > 0 ? total : -1)) {
            byte[] chunk = new byte[64 * 1024];
            int read;
            while ((read = in.read(chunk)) != -1) {
                done += read;
                if (done > MAX_APK_BYTES) throw new IOException("file too large");
                digest.update(chunk, 0, read);
                out.write(chunk, 0, read);
                int percent = total > 0 ? (int) (done * 100 / total) : 0;
                if (percent != shown) {
                    shown = percent;
                    JSONObject state = base("downloading");
                    state.put("percent", percent);
                    emit(state);
                }
            }
            session.fsync(out);
        } finally {
            connection.disconnect();
        }
        StringBuilder hex = new StringBuilder(64);
        for (byte b : digest.digest()) hex.append(String.format("%02x", b));
        return hex.toString();
    }

    /** What the system installer answers: ask the person, done, or refused. */
    public static final class StatusReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                emit(base("confirm"));
                if (confirm == null) return;
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    context.startActivity(confirm);
                } catch (RuntimeException refused) {
                    fail("설치 화면을 열지 못했어요. TV 설정에서 '알 수 없는 앱 설치'를 허용한 뒤 다시 눌러 주세요.");
                }
            } else if (status == PackageInstaller.STATUS_SUCCESS) {
                newest = null;
                emit(base("latest"));
            } else if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
                fail("설치를 취소했어요. 다시 하려면 업데이트를 눌러 주세요.");
            } else {
                fail("설치하지 못했어요. TV 설정에서 '알 수 없는 앱 설치'를 허용했는지 확인해 주세요.");
            }
        }
    }

    /** This app was just replaced by a newer build: open the counter again. */
    public static final class ReplacedReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
            AutoStart.startWakeService(context);
            AutoStart.openCounter(context);
        }
    }
}
