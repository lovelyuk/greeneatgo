package com.greeneatfood.babdaeri.counter;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.provider.Settings;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import android.widget.Toast;

/**
 * 밥대리 카운터 for Google TV / Android TV.
 *
 * One screen: the counter web page, full screen. No address bar, the screen
 * stays on, the scan chime plays without a tap, and a lost connection retries
 * by itself. The page is the live web page, so web changes need no new APK.
 *
 * A TV mounted upright: Google TV never turns the picture, so the app turns its own
 * screen. Hold the remote's OK button (or press MENU) to turn it a quarter each time;
 * the choice is remembered. The page then sees an upright screen and lays itself out for it.
 *
 * The page's settings popup talks to the app through {@code window.BapdaeriTv}: the installed
 * version, "check for an update", "install it" (see Updater) and "turn the screen".
 */
public class MainActivity extends Activity {
    static final String COUNTER_URL = "https://greeneatgo.vercel.app/counter";
    private static final String HOME_HOST = "greeneatgo.vercel.app";
    private static final long RETRY_MS = 8000;
    private static final long EXIT_WINDOW_MS = 2500;
    private static final String PREF_ROTATION = "rotation";
    private static final int HOLD_REPEATS = 18;          // about 1.5 s of a held OK button
    private static final long HINT_MS = 5000;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private FrameLayout stage;      // everything shown; this is what gets turned
    private WebView web;
    private TextView notice;
    private TextView hint;
    private int rotation;           // 0, 90, 180 or 270 degrees clockwise
    private final Runnable hideHint = () -> { if (hint != null) hint.setVisibility(View.GONE); };
    private boolean failed;
    private long lastBackAt;

    private final Runnable retry = () -> {
        if (web != null) {
            failed = false;
            web.loadUrl(COUNTER_URL);
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(10, 13, 20));
        setContentView(root);
        stage = new FrameLayout(this);
        root.addView(stage, match());
        rotation = quarter(getSharedPreferences("counter", MODE_PRIVATE).getInt(PREF_ROTATION, 0));
        rotation = quarter(getIntent().getIntExtra(PREF_ROTATION, rotation));
        root.addOnLayoutChangeListener((view, l, t, r, b, ol, ot, or, ob) -> {
            if (r - l != or - ol || b - t != ob - ot) applyRotation();
        });

        notice = new TextView(this);
        notice.setTextColor(Color.WHITE);
        notice.setTextSize(22);
        notice.setGravity(Gravity.CENTER);
        notice.setLineSpacing(0, 1.4f);
        notice.setBackgroundColor(Color.rgb(10, 13, 20));
        notice.setVisibility(View.GONE);

        hint = new TextView(this);
        hint.setTextColor(Color.WHITE);
        hint.setTextSize(18);
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(36, 20, 36, 20);
        hint.setBackgroundColor(Color.argb(220, 10, 13, 20));
        hint.setVisibility(View.GONE);

        createWebView();
        stage.addView(notice, match());
        stage.addView(hint, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL));
        applyRotation();
        if (state == null || web.restoreState(state) == null) {
            web.loadUrl(COUNTER_URL);
        }
        AutoStart.startWakeService(this);
        askAutoStartOnce();
        // Update progress goes to the page, which shows it in its settings popup.
        Updater.listen(json -> handler.post(() -> {
            if (web != null) {
                web.evaluateJavascript("window.dispatchEvent(new CustomEvent('bapdaeri-tv',{detail:" + json + "}))", null);
            }
        }));
    }

    /** Called by the counter page. Every method does one fixed thing: the page cannot pass an address or a file. */
    private final class Bridge {
        @JavascriptInterface
        public String info() {
            return Updater.info();
        }

        @JavascriptInterface
        public void checkUpdate() {
            Updater.check();
        }

        @JavascriptInterface
        public void installUpdate() {
            Updater.install(MainActivity.this);
        }

        @JavascriptInterface
        public void rotate() {
            handler.post(MainActivity.this::turnScreen);
        }
    }

    /**
     * Opening by itself when the TV is switched on needs the "다른 앱 위에 표시"
     * permission. Asked once; the counter works the same without it.
     */
    private void askAutoStartOnce() {
        if (AutoStart.allowed(this)) return;
        final SharedPreferences prefs = getSharedPreferences("counter", MODE_PRIVATE);
        if (prefs.getBoolean("autostart_asked", false)) return;
        prefs.edit().putBoolean("autostart_asked", true).apply();
        new AlertDialog.Builder(this)
                .setTitle("TV를 켜면 자동으로 열까요?")
                .setMessage("다음 화면에서 '밥대리 카운터'의 '다른 앱 위에 표시'를 허용하면, TV를 켤 때 카운터가 바로 열려요.\n\n"
                        + "나중에 하려면: TV 설정 → 앱 → 특수 앱 액세스 → 다른 앱 위에 표시")
                .setPositiveButton("설정 열기", (dialog, which) -> openOverlaySettings())
                .setNegativeButton("나중에", null)
                .show();
    }

    private void openOverlaySettings() {
        Intent[] candidates = {
                new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName())),
                new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION),
                new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())),
        };
        for (Intent intent : candidates) {
            try {
                startActivity(intent);
                return;
            } catch (RuntimeException notOnThisDevice) {
                // Try the next screen: TV builds do not all have the same settings pages.
            }
        }
        Toast.makeText(this, "TV 설정 → 앱 → 특수 앱 액세스 → 다른 앱 위에 표시에서 허용해 주세요", Toast.LENGTH_LONG).show();
    }

    private static int quarter(int degrees) {
        int turned = ((degrees % 360) + 360) % 360;
        return turned == 90 || turned == 180 || turned == 270 ? turned : 0;
    }

    /**
     * Turn the whole screen. Sideways, the stage takes the screen's height as its width (and the
     * reverse) and is turned about the centre, so it covers the screen exactly and the page inside
     * measures an upright screen.
     */
    private void applyRotation() {
        if (stage == null || root == null) return;
        int width = root.getWidth(), height = root.getHeight();
        boolean sideways = rotation == 90 || rotation == 270;
        FrameLayout.LayoutParams params = sideways && width > 0 && height > 0
                ? new FrameLayout.LayoutParams(height, width, Gravity.CENTER)
                : match();
        stage.setLayoutParams(params);
        stage.setRotation(rotation);
    }

    private void turnScreen() {
        rotation = quarter(rotation + 90);
        getSharedPreferences("counter", MODE_PRIVATE).edit().putInt(PREF_ROTATION, rotation).apply();
        applyRotation();
        hint.setText(rotation == 0 ? "화면 방향: 가로 (기본)\nOK 버튼을 길게 누르면 다시 돌아가요"
                : "화면 방향: " + rotation + "° 돌림\nOK 버튼을 길게 누르면 다시 돌아가요");
        hint.setVisibility(View.VISIBLE);
        handler.removeCallbacks(hideHint);
        handler.postDelayed(hideHint, HINT_MS);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent != null && intent.hasExtra(PREF_ROTATION)) {
            rotation = quarter(intent.getIntExtra(PREF_ROTATION, rotation) - 90);
            turnScreen();
        }
    }

    /** The page has focus and would swallow the keys, so the turn keys are caught here first. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int key = event.getKeyCode();
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            if (key == KeyEvent.KEYCODE_MENU && event.getRepeatCount() == 0) {
                turnScreen();
                return true;
            }
            // The scanner types digits and Enter, never the remote's OK button.
            if (key == KeyEvent.KEYCODE_DPAD_CENTER && event.getRepeatCount() == HOLD_REPEATS) {
                turnScreen();
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    private static FrameLayout.LayoutParams match() {
        return new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void createWebView() {
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(10, 13, 20));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);          // keeps the counter login
        settings.setMediaPlaybackRequiresUserGesture(false);  // scan chime without a tap
        settings.setSupportMultipleWindows(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        // Lets the page know it runs inside this app (screen is kept on natively).
        settings.setUserAgentString(settings.getUserAgentString() + " BapdaeriCounterTV/" + BuildConfig.VERSION_NAME);
        web.addJavascriptInterface(new Bridge(), "BapdaeriTv");
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                // Stay on the counter site over https; nothing else opens in this app.
                return !("https".equals(uri.getScheme()) && HOME_HOST.equals(uri.getHost()));
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                failed = false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!failed) {
                    notice.setVisibility(View.GONE);
                    view.requestFocus();
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame()) return;
                failed = true;
                showNotice("인터넷에 연결하지 못했어요\n연결되면 자동으로 다시 열려요");
                handler.removeCallbacks(retry);
                handler.postDelayed(retry, RETRY_MS);
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // The page's process was killed (low memory): rebuild it instead of crashing.
                stage.removeView(web);
                web.destroy();
                createWebView();
                web.loadUrl(COUNTER_URL);
                return true;
            }
        });
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        stage.addView(web, 0, match());
        web.requestFocus();
    }

    private void showNotice(String text) {
        notice.setText(text);
        notice.setVisibility(View.VISIBLE);
    }

    private void immersive() {
        View decor = getWindow().getDecorView();
        decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            immersive();
            if (web != null) web.requestFocus();   // scanner keys go to the page
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) {
            web.onResume();
            web.resumeTimers();
        }
    }

    @Override
    protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null) web.saveState(out);
    }

    @Override
    protected void onDestroy() {
        Updater.listen(null);
        handler.removeCallbacksAndMessages(null);
        if (web != null) {
            stage.removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    /** Back never leaves by accident: twice within a moment to close the app. */
    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            long now = System.currentTimeMillis();
            if (now - lastBackAt < EXIT_WINDOW_MS) {
                finish();
            } else {
                lastBackAt = now;
                Toast.makeText(this, "한 번 더 누르면 카운터를 닫아요", Toast.LENGTH_SHORT).show();
            }
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }
}
