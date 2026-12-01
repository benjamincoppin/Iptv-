package com.iptvplus.player;

import android.app.Activity;
import android.app.UiModeManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {

    private static final String UA = "IPTVPlus/1.0 (Linux; Android)";

    private FrameLayout root;
    private FrameLayout videoBox;
    private NativePlayer player;
    private WebView web;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newFixedThreadPool(4);

    private volatile boolean prepared = false;
    private volatile boolean buffering = false;
    private volatile int lastPos = 0;
    private volatile int lastDur = 0;
    private volatile boolean lastPlaying = false;
    private volatile String tracksJson = "[]";
    private String currentUrl = null;
    private boolean isTv = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Diag.init(this);
        isTv = detectTv();

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        videoBox = new FrameLayout(this);
        videoBox.setBackgroundColor(Color.BLACK);
        videoBox.setVisibility(View.INVISIBLE);
        root.addView(videoBox, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        setContentView(root);
        Diag.log("Démarrage IPTV+ " + appVersion() + (isTv ? " (TV)" : " (téléphone)"));

        setupVideo();
        setupWeb();
        hideSystemUi();
        pendingLink = linkOf(getIntent());
        new Thread(new Runnable() { @Override public void run() { try { RecStore.reschedule(MainActivity.this); } catch (Throwable t) { Diag.log("Reprogrammation : " + t); } } }).start();
    }

    private boolean detectTv() {
        try {
            UiModeManager m = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
            if (m != null && m.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) return true;
            PackageManager pm = getPackageManager();
            if (pm.hasSystemFeature("android.software.leanback")) return true;
            if (!pm.hasSystemFeature("android.hardware.touchscreen")) return true;
        } catch (Exception ignored) { }
        return false;
    }

    private void setupVideo() {
        player = new NativePlayer(this, videoBox, new NativePlayer.Listener() {
            @Override public void onPlayerEvent(String type, String json) {
                if ("prepared".equals(type)) { prepared = true; buffering = false; }
                else if ("buffering".equals(type)) buffering = true;
                else if ("buffered".equals(type) || "rendering".equals(type)) buffering = false;
                else if ("error".equals(type)) prepared = false;
                emit(type, json);
            }
        });
        // Poll player state so JS can read it synchronously without touching the UI thread.
        ui.post(new Runnable() {
            @Override public void run() {
                try {
                    if (currentUrl != null) {
                        prepared = player.isPrepared();
                        lastPos = player.position();
                        lastDur = player.duration();
                        lastPlaying = player.isPlaying();
                    }
                } catch (Exception ignored) { }
                ui.postDelayed(this, 500);
            }
        });
    }

    private String appVersion() {
        try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return "?"; }
    }

    private void setupWeb() {
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        root.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setTextZoom(100);
        if (Build.VERSION.SDK_INT >= 21) s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        web.addJavascriptInterface(new Bridge(), "Native");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, String url) { return !url.startsWith("file:"); }

            // The interface's browser engine crashed (often out of memory): rebuild it instead of closing the app.
            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                Diag.log("Moteur d'affichage arrêté" + (Build.VERSION.SDK_INT >= 26 && detail.didCrash() ? " (plantage)" : " (mémoire)") + " : redémarrage de l'interface");
                if (view != web) return true;
                try { player.stop(); } catch (Throwable ignored) { }
                currentUrl = null;
                root.removeView(web);
                try { web.destroy(); } catch (Throwable ignored) { }
                web = null;
                ui.post(new Runnable() { @Override public void run() { setupWeb(); } });
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage m) {
                if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Diag.log("JS: " + m.message() + " @" + m.sourceId().replaceAll(".*/", "") + ":" + m.lineNumber());
                return true;
            }
        });
        if (Build.VERSION.SDK_INT >= 19 && (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        web.loadUrl("file:///android_asset/www/index.html");
        web.requestFocus();
    }

    private void emit(final String type, final String data) {
        ui.post(new Runnable() {
            @Override public void run() {
                String js = "window.NativeEvents&&NativeEvents.player(" + JSONObject.quote(type) + "," + (data == null ? "null" : data) + ")";
                if (web != null) web.evaluateJavascript(js, null);
            }
        });
    }

    private void cacheDone(int id, boolean ok, String result, String err) {
        js("window.NativeCache&&NativeCache.done(" + id + "," + ok + "," + JSONObject.quote(result) + "," + JSONObject.quote(err) + ")");
    }

    private void js(final String code) {
        ui.post(new Runnable() { @Override public void run() { if (web != null) web.evaluateJavascript(code, null); } });
    }

    private void hideSystemUi() {
        if (Build.VERSION.SDK_INT >= 19) {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    @Override public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemUi();
    }

    // ---------- deep links (iptvplus://play?…, iptvplus://recordings) ----------
    private volatile String pendingLink = null;

    private static String linkOf(Intent i) {
        if (i == null || i.getData() == null) return null;
        String d = i.getData().toString();
        return d.startsWith("iptvplus://") ? d : null;
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String l = linkOf(intent);
        if (l != null) js("window.App&&App.deepLink&&App.deepLink(" + JSONObject.quote(l) + ")");
    }

    // ---------- recording folder picker ----------
    private static final int PICK_FOLDER = 7101;

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != PICK_FOLDER) return;
        boolean ok = false;
        if (resultCode == RESULT_OK && data != null && data.getData() != null) {
            try {
                getContentResolver().takePersistableUriPermission(data.getData(), Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                RecStore.setFolder(this, data.getData().toString());
                ok = true;
            } catch (Throwable t) { Diag.log("Dossier d'enregistrement : " + t); }
        }
        js("window.App&&App.recFolderPicked&&App.recFolderPicked(" + ok + "," + JSONObject.quote(RecStorage.describe(this)) + ")");
    }

    // ---------- phone orientation for the live TV page ----------
    private android.view.OrientationEventListener orientListener;
    private int releaseWhen = -1; // 0: when held upright, 1: when held sideways

    private boolean rotationLocked() {
        try { return android.provider.Settings.System.getInt(getContentResolver(), android.provider.Settings.System.ACCELEROMETER_ROTATION, 1) == 0; }
        catch (Throwable t) { return false; }
    }

    private void applyOrientation(String mode) {
        releaseWhen = -1;
        if ("landscape".equals(mode)) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
            releaseWhen = 1;
        } else if ("portrait".equals(mode)) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
            releaseWhen = 0;
        } else if ("auto".equals(mode)) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_USER);
        } else {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }
        if (releaseWhen >= 0) {
            if (orientListener == null) {
                orientListener = new android.view.OrientationEventListener(this) {
                    @Override public void onOrientationChanged(int deg) {
                        if (deg == ORIENTATION_UNKNOWN || releaseWhen < 0) return;
                        boolean side = (deg > 60 && deg < 120) || (deg > 240 && deg < 300);
                        boolean up = deg < 30 || deg > 330;
                        if ((releaseWhen == 1 && side) || (releaseWhen == 0 && up)) {
                            releaseWhen = -1;
                            disable();
                            // with the phone's rotation lock on, keep the orientation the button chose
                            if (!rotationLocked()) setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_USER);
                        }
                    }
                };
            }
            if (orientListener.canDetectOrientation()) orientListener.enable();
        } else if (orientListener != null) orientListener.disable();
    }

    @Override public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        hideSystemUi();
        if (player != null) player.refreshLayout();
    }

    @Override protected void onStart() {
        super.onStart();
        Diag.setAlive(true);
        player.onForeground();
    }

    @Override protected void onStop() {
        Diag.setAlive(false);
        js("window.App&&App.onAppPause&&App.onAppPause()");
        player.onBackground();
        super.onStop();
    }

    @Override protected void onPause() {
        super.onPause();
        player.pause();
    }

    @Override protected void onResume() {
        super.onResume();
        hideSystemUi();
        js("window.App&&App.onAppResume&&App.onAppResume()");
    }

    @Override protected void onDestroy() {
        Diag.setAlive(false);
        player.release();
        pool.shutdownNow();
        if (web != null) { try { web.destroy(); } catch (Throwable ignored) { } }
        super.onDestroy();
    }

    @Override public void onBackPressed() {
        if (web == null) return;
        // Only an explicit "false" from the interface closes the app (a JS error must never quit)
        web.evaluateJavascript("(function(){try{return (window.App&&App.back)?App.back():true;}catch(e){return true;}})()", new android.webkit.ValueCallback<String>() {
            @Override public void onReceiveValue(String v) {
                if ("false".equals(v)) finish();
            }
        });
    }

    @Override public boolean dispatchKeyEvent(KeyEvent e) {
        int k = e.getKeyCode();
        String name = null;
        switch (k) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: case KeyEvent.KEYCODE_HEADSETHOOK: name = "playpause"; break;
            case KeyEvent.KEYCODE_MEDIA_PLAY: name = "play"; break;
            case KeyEvent.KEYCODE_MEDIA_PAUSE: name = "pause"; break;
            case KeyEvent.KEYCODE_MEDIA_STOP: name = "stop"; break;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: name = "ff"; break;
            case KeyEvent.KEYCODE_MEDIA_REWIND: name = "rew"; break;
            case KeyEvent.KEYCODE_MEDIA_NEXT: name = "next"; break;
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS: name = "prev"; break;
            case KeyEvent.KEYCODE_CHANNEL_UP: case KeyEvent.KEYCODE_PAGE_UP: name = "chup"; break;
            case KeyEvent.KEYCODE_CHANNEL_DOWN: case KeyEvent.KEYCODE_PAGE_DOWN: name = "chdown"; break;
            case KeyEvent.KEYCODE_MENU: name = "menu"; break;
            case KeyEvent.KEYCODE_INFO: name = "info"; break;
            case KeyEvent.KEYCODE_GUIDE: name = "guide"; break;
            case KeyEvent.KEYCODE_PROG_RED: name = "red"; break;
            case KeyEvent.KEYCODE_PROG_GREEN: name = "green"; break;
            case KeyEvent.KEYCODE_PROG_YELLOW: name = "yellow"; break;
            case KeyEvent.KEYCODE_PROG_BLUE: name = "blue"; break;
            default: break;
        }
        if (name != null) {
            if (e.getAction() == KeyEvent.ACTION_DOWN) js("window.App&&App.mediaKey&&App.mediaKey(" + JSONObject.quote(name) + ")");
            return true;
        }
        if (web != null && !web.hasFocus()) web.requestFocus();
        return super.dispatchKeyEvent(e);
    }

    private static Map<String, String> headers() {
        Map<String, String> h = new HashMap<String, String>();
        h.put("User-Agent", UA);
        return h;
    }

    /** Methods exposed to the web UI as window.Native */
    public class Bridge {

        @JavascriptInterface public boolean isTv() { return isTv; }

        @JavascriptInterface public String sha256(String text) {
            try {
                byte[] d = java.security.MessageDigest.getInstance("SHA-256").digest(text.getBytes("UTF-8"));
                StringBuilder b = new StringBuilder();
                for (byte x : d) b.append(String.format("%02x", x & 0xff));
                return b.toString();
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface public String lastCrash() { return Diag.takeCrash(); }

        @JavascriptInterface public String journal() { return Diag.journal(); }

        @JavascriptInterface public void log(String msg) { Diag.log("JS: " + msg); }

        @JavascriptInterface public void share(final String text) {
            ui.post(new Runnable() {
                @Override public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_SEND);
                        i.setType("text/plain");
                        i.putExtra(Intent.EXTRA_SUBJECT, "Rapport IPTV+");
                        i.putExtra(Intent.EXTRA_TEXT, text);
                        startActivity(Intent.createChooser(i, "Envoyer le rapport"));
                    } catch (Throwable t) {
                        try {
                            android.content.ClipboardManager cm = (android.content.ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                            cm.setPrimaryClip(android.content.ClipData.newPlainText("Rapport IPTV+", text));
                        } catch (Throwable ignored) { }
                    }
                }
            });
        }

        @JavascriptInterface public String version() {
            try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return "?"; }
        }

        @JavascriptInterface public void play(final String url, final int startMs) {
            ui.post(new Runnable() {
                @Override public void run() {
                    prepared = false;
                    buffering = true;
                    lastPos = 0; lastDur = 0; lastPlaying = false;
                    tracksJson = "[]";
                    currentUrl = url;
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    player.play(url, startMs, headers());
                }
            });
        }

        @JavascriptInterface public void stop() {
            ui.post(new Runnable() {
                @Override public void run() {
                    prepared = false;
                    currentUrl = null;
                    player.stop();
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }

        @JavascriptInterface public void pause() {
            ui.post(new Runnable() { @Override public void run() { player.pause(); lastPlaying = false; } });
        }

        @JavascriptInterface public void resume() {
            ui.post(new Runnable() { @Override public void run() { player.resume(); lastPlaying = true; } });
        }

        @JavascriptInterface public void seekTo(final int ms) {
            ui.post(new Runnable() { @Override public void run() { player.seekTo(ms); lastPos = ms; } });
        }

        @JavascriptInterface public String state() {
            JSONObject o = new JSONObject();
            try {
                o.put("prepared", prepared);
                o.put("playing", lastPlaying);
                o.put("buffering", buffering);
                o.put("pos", lastPos);
                o.put("dur", lastDur);
            } catch (Exception ignored) { }
            return o.toString();
        }

        @JavascriptInterface public String audioTracks() { return player.audioTracks(); }

        @JavascriptInterface public void selectAudio(final int index) {
            ui.post(new Runnable() {
                @Override public void run() {
                    player.selectAudio(index);
                }
            });
        }

        @JavascriptInterface public String subTracks() { return player.subTracks(); }

        @JavascriptInterface public void selectSub(final int id) {
            ui.post(new Runnable() { @Override public void run() { player.selectSub(id); } });
        }

        @JavascriptInterface public void setSubtitleStyle(final String size, final String color) {
            ui.post(new Runnable() { @Override public void run() { player.setSubtitleStyle(size, color); } });
        }

        /** Opens a web page / YouTube video in the matching app */
        @JavascriptInterface public boolean openUrl(String url) {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
                return true;
            } catch (Throwable t) { return false; }
        }

        @JavascriptInterface public void installUpdate(final String url) { Updater.install(MainActivity.this, url, new Updater.Progress() {
            @Override public void on(String state, int pct, String msg) {
                js("window.App&&App.updateProgress&&App.updateProgress(" + JSONObject.quote(state) + "," + pct + "," + JSONObject.quote(msg == null ? "" : msg) + ")");
            }
        }); }

        // ---------- catalogue / guide cache ----------
        @JavascriptInterface public String cacheInfo(String key) { return CatalogCache.info(MainActivity.this, key); }

        @JavascriptInterface public void cacheClear(String prefix) { CatalogCache.clear(MainActivity.this, prefix.length() == 0 ? null : prefix); }

        @JavascriptInterface public void cacheDownload(final int id, final String url, final String key) {
            pool.execute(new Runnable() {
                @Override public void run() {
                    try { String path = CatalogCache.download(MainActivity.this, url, key); cacheDone(id, true, path, ""); }
                    catch (Throwable t) { cacheDone(id, false, "", String.valueOf(t.getMessage())); }
                }
            });
        }

        @JavascriptInterface public void guideBuild(final int id, final String url, final String key) {
            pool.execute(new Runnable() {
                @Override public void run() {
                    try { String info = CatalogCache.buildGuide(MainActivity.this, url, key); Diag.log("Guide XMLTV : " + info.substring(info.indexOf('|') + 1)); cacheDone(id, true, info, ""); }
                    catch (Throwable t) { Diag.log("Guide XMLTV indisponible : " + t.getMessage()); cacheDone(id, false, "", String.valueOf(t.getMessage())); }
                }
            });
        }

        // ---------- Android TV home: "Continuer à regarder" ----------
        @JavascriptInterface public boolean watchNextSupported() { return WatchNext.supported(MainActivity.this); }

        @JavascriptInterface public void watchNext(final String json) {
            pool.execute(new Runnable() { @Override public void run() { WatchNext.sync(MainActivity.this, json); } });
        }

        @JavascriptInterface public String takeDeepLink() { String l = pendingLink; pendingLink = null; return l == null ? "" : l; }

        // ---------- recordings ----------
        @JavascriptInterface public String recList() {
            org.json.JSONArray a = RecStore.all(MainActivity.this);
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.optJSONObject(i);
                if (o != null && "done".equals(o.optString("status")) && o.optString("file").length() > 0) {
                    try { o.put("exists", o.optString("file").startsWith("smb://") || RecStorage.exists(MainActivity.this, o.optString("file"))); } catch (Exception ignored) { }
                }
                if (o != null) { try { o.put("active", RecordingService.isActive(o.optString("id"))); } catch (Exception ignored) { } }
            }
            return a.toString();
        }

        @JavascriptInterface public String recAdd(String json) {
            try {
                JSONObject o = new JSONObject(json);
                if (!o.has("id")) o.put("id", Long.toString(System.currentTimeMillis(), 36) + Integer.toString((int) (Math.random() * 1000), 36));
                if (!o.has("status")) o.put("status", "scheduled");
                if (!o.has("mode")) o.put("mode", "live");
                o.put("created", System.currentTimeMillis());
                RecStore.put(MainActivity.this, o);
                RecStore.reschedule(MainActivity.this);
                return o.getString("id");
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface public void recStop(String id) {
            RecordingService.stop(MainActivity.this, id);
            RecStore.disarm(MainActivity.this, id);
            JSONObject o = RecStore.get(MainActivity.this, id);
            if (o != null && "scheduled".equals(o.optString("status"))) RecStore.update(MainActivity.this, id, "status", "cancelled");
        }

        @JavascriptInterface public void recDelete(String id, boolean withFile) {
            RecordingService.stop(MainActivity.this, id);
            RecStore.disarm(MainActivity.this, id);
            JSONObject o = RecStore.get(MainActivity.this, id);
            if (o != null && withFile && o.optString("file").length() > 0) RecStorage.delete(MainActivity.this, o.optString("file"));
            RecStore.remove(MainActivity.this, id);
        }

        @JavascriptInterface public void recCheck() {
            pool.execute(new Runnable() { @Override public void run() { RecStore.reschedule(MainActivity.this); } });
        }

        @JavascriptInterface public String recSettings() {
            JSONObject o = new JSONObject();
            try {
                o.put("before", RecStore.marginBefore(MainActivity.this));
                o.put("after", RecStore.marginAfter(MainActivity.this));
                o.put("planB", RecStore.planB(MainActivity.this));
                o.put("folder", RecStorage.describe(MainActivity.this));
            } catch (Exception ignored) { }
            return o.toString();
        }

        @JavascriptInterface public void recSetSettings(String json) { RecStore.setSettings(MainActivity.this, json); }

        @JavascriptInterface public String recVolumes() { return RecStorage.volumes(MainActivity.this); }

        @JavascriptInterface public String recProgress() { return RecordingService.progressJson(); }

        /** Checks what the server answers for a stream the player could not open. */
        @JavascriptInterface public void probe(final int id, final String url, final String unused) {
            pool.execute(new Runnable() {
                @Override public void run() {
                    JSONObject o = new JSONObject();
                    Net.Response r = null;
                    try {
                        r = Net.open(url, 10000, 15000, "bytes=0-1023");
                        o.put("code", r.code);
                        String ct = r.conn.getContentType();
                        o.put("type", ct == null ? "" : ct);
                        o.put("length", r.length);
                        if (r.body != null && (ct == null || ct.startsWith("text") || ct.contains("json") || ct.contains("html"))) {
                            byte[] b = new byte[300]; int n = r.body.read(b);
                            o.put("text", n > 0 ? new String(b, 0, n, "UTF-8") : "");
                        }
                    } catch (Throwable t) {
                        try { o.put("code", 0); o.put("err", String.valueOf(t.getMessage())); } catch (Exception ignored) { }
                    } finally { if (r != null) r.close(); }
                    try { o.put("busy", RecordingService.progressJson().length() > 2); } catch (Exception ignored) { }
                    Diag.log("Diagnostic lecture : " + o);
                    cacheDone(id, true, o.toString(), "");
                }
            });
        }

        // ---------- films / episodes downloads ----------
        /** Adds a download to the queue (or returns the existing one for the same film / episode). */
        @JavascriptInterface public String dlAdd(String json) {
            try {
                JSONObject o = new JSONObject(json);
                String key = o.optString("vodKey");
                org.json.JSONArray a = RecStore.all(MainActivity.this);
                for (int i = 0; i < a.length(); i++) {
                    JSONObject x = a.optJSONObject(i);
                    if (x != null && key.length() > 0 && key.equals(x.optString("vodKey")) && !"cancelled".equals(x.optString("status"))) {
                        if ("failed".equals(x.optString("status")) || "paused".equals(x.optString("status"))) { RecStore.update(MainActivity.this, x.optString("id"), "status", "queued"); RecStore.reschedule(MainActivity.this); }
                        return x.optString("id");
                    }
                }
                o.put("id", "d" + Long.toString(System.currentTimeMillis(), 36) + Integer.toString((int) (Math.random() * 1000), 36));
                o.put("mode", "vod");
                o.put("status", "queued");
                o.put("created", System.currentTimeMillis());
                if (!o.has("start")) o.put("start", System.currentTimeMillis());
                RecStore.put(MainActivity.this, o);
                RecStore.reschedule(MainActivity.this);
                return o.getString("id");
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface public void dlPause(String id) {
            RecStore.update(MainActivity.this, id, "status", "paused");
            RecordingService.stop(MainActivity.this, id);
        }

        @JavascriptInterface public void dlResume(String id) {
            RecStore.update(MainActivity.this, id, "status", "queued");
            RecStore.update(MainActivity.this, id, "error", "");
            RecStore.reschedule(MainActivity.this);
        }

        @JavascriptInterface public String recPlayUrl(String id) {
            JSONObject o = RecStore.get(MainActivity.this, id);
            return o == null ? "" : RecStorage.playUrl(MainActivity.this, o.optString("file"));
        }

        // ---------- computer / NAS shared folder ----------
        @JavascriptInterface public String smbConfig() { return Smb.publicConfig(MainActivity.this); }

        /** Saves the settings, tests them, and uses the folder when the test works. Answer through NativeCache.done. */
        @JavascriptInterface public void smbSave(final int id, final String json) {
            pool.execute(new Runnable() {
                @Override public void run() {
                    try {
                        String dir = Smb.save(MainActivity.this, new JSONObject(json));
                        String err = Smb.test(MainActivity.this);
                        if (err != null) { cacheDone(id, false, "", err); return; }
                        RecStore.setFolder(MainActivity.this, dir);
                        cacheDone(id, true, Smb.describe(dir), "");
                    } catch (Throwable t) { cacheDone(id, false, "", String.valueOf(t.getMessage())); }
                }
            });
        }

        // ---------- local network share ----------
        @JavascriptInterface public String shareStart() {
            try { return ShareService.start(MainActivity.this); }
            catch (Throwable t) {
                JSONObject o = new JSONObject();
                try { o.put("running", false); o.put("error", String.valueOf(t.getMessage())); } catch (Exception ignored) { }
                return o.toString();
            }
        }

        @JavascriptInterface public void shareStop() { ShareService.stop(MainActivity.this); }

        @JavascriptInterface public String shareState() { return ShareServer.state(); }

        @JavascriptInterface public void recSetFolder(String spec) { RecStore.setFolder(MainActivity.this, spec); }

        @JavascriptInterface public boolean recPickFolder() {
            try {
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                if (i.resolveActivity(getPackageManager()) == null) return false;
                startActivityForResult(i, PICK_FOLDER);
                return true;
            } catch (Throwable t) { return false; }
        }

        @JavascriptInterface public void requestNotifications() {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
                ui.post(new Runnable() { @Override public void run() { requestPermissions(new String[]{ "android.permission.POST_NOTIFICATIONS" }, 7102); } });
            }
        }

        /** auto | 16:9 | 4:3 | fill (étirer) | zoom (remplir en rognant) */
        @JavascriptInterface public void setAspect(final String mode) {
            ui.post(new Runnable() { @Override public void run() { player.setAspect(mode); } });
        }

        @JavascriptInterface public boolean openExternal(String url, String title) {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(Uri.parse(url), "video/*");
                i.putExtra("title", title);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(Intent.createChooser(i, "Ouvrir avec"));
                return true;
            } catch (ActivityNotFoundException e) {
                return false;
            } catch (Exception e) {
                return false;
            }
        }

        /**
         * auto: follow the phone (portrait or landscape), landscape / portrait: forced by a button,
         * then the phone's own rotation takes over again once it is held that way. free: app default.
         */
        @JavascriptInterface public void setOrientation(final String mode) {
            ui.post(new Runnable() {
                @Override public void run() {
                    if (isTv) return;
                    applyOrientation(mode);
                }
            });
        }

        /** Places the video in a band at the top of the screen (CSS px), or full screen when height <= 0. */
        @JavascriptInterface public void setVideoBox(final int top, final int height) {
            ui.post(new Runnable() {
                @Override public void run() {
                    float d = getResources().getDisplayMetrics().density;
                    FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT,
                            height > 0 ? Math.round(height * d) : FrameLayout.LayoutParams.MATCH_PARENT, android.view.Gravity.TOP);
                    lp.topMargin = height > 0 ? Math.round(top * d) : 0;
                    videoBox.setLayoutParams(lp);
                    videoBox.setClipChildren(true);
                    player.setBandWidth(height > 0 ? root.getWidth() : 0);
                }
            });
        }

        @JavascriptInterface public void setLandscape(final boolean on) {
            ui.post(new Runnable() {
                @Override public void run() {
                    if (isTv) return;
                    setRequestedOrientation(on ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                            : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                }
            });
        }

        @JavascriptInterface public void exit() {
            ui.post(new Runnable() { @Override public void run() { finish(); } });
        }

        /** Native HTTP GET used when the WebView cannot reach the server directly. */
        @JavascriptInterface public void http(final int id, final String url) {
            pool.execute(new Runnable() {
                @Override public void run() {
                    int status = 0;
                    String body = "";
                    HttpURLConnection c = null;
                    try {
                        String target = url;
                        for (int hop = 0; hop < 5; hop++) {
                            c = (HttpURLConnection) new URL(target).openConnection();
                            c.setInstanceFollowRedirects(false);
                            c.setConnectTimeout(15000);
                            c.setReadTimeout(60000);
                            c.setRequestProperty("User-Agent", UA);
                            c.setRequestProperty("Accept", "*/*");
                            status = c.getResponseCode();
                            if (status >= 300 && status < 400 && c.getHeaderField("Location") != null) {
                                target = new URL(new URL(target), c.getHeaderField("Location")).toString();
                                c.disconnect();
                                continue;
                            }
                            break;
                        }
                        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                        if (in != null) {
                            ByteArrayOutputStream out = new ByteArrayOutputStream();
                            byte[] buf = new byte[65536];
                            int n;
                            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                            in.close();
                            body = out.toString("UTF-8");
                        }
                    } catch (Exception e) {
                        status = 0;
                        body = String.valueOf(e.getMessage());
                    } finally {
                        if (c != null) c.disconnect();
                    }
                    js("window.NativeHttp&&NativeHttp.done(" + id + "," + status + "," + JSONObject.quote(body) + ")");
                }
            });
        }
    }
}
