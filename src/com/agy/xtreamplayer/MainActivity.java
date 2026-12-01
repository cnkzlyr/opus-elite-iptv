package com.agy.xtreamplayer;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.PictureInPictureParams;
import android.app.UiModeManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.media.AudioManager;
import android.media.MediaScannerConnection;
import android.provider.Settings;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.StrictMode;
import android.os.Vibrator;
import android.os.VibrationEffect;
import android.util.Log;
import android.util.Rational;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import com.agy.telemetry.CrashReporter;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends Activity {

    private static final String TAG = "IPTVElite";
    private WebView webView;
    private boolean isPlaying = false;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;

    // Native Stream Recorder State
    private final AtomicBoolean isRecording = new AtomicBoolean(false);
    private Thread recordingThread = null;
    private File currentRecordingFile = null;
    private long recordingStartTime = 0;
    private long recordedBytes = 0;

    private boolean isImmersiveMode = false;

    @SuppressLint({"SetJavaScriptEnabled", "ClickableViewAccessibility"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Kilit ekranı üzerindeyken de gösterilmesine izin ver
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        }

        // CrashReporter telemetri başlatıcı
        CrashReporter.install(this);

        // FileUriExposedException engelini kaldır
        try {
            StrictMode.VmPolicy.Builder builder = new StrictMode.VmPolicy.Builder();
            StrictMode.setVmPolicy(builder.build());
        } catch (Exception ignored) {}

        requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED, WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            getWindow().setStatusBarColor(0xFF0A0B10);
            getWindow().setNavigationBarColor(0xFF0A0B10);
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            getWindow().getAttributes().layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }

        setContentView(R.layout.activity_main);
        applySystemBars();

        webView = findViewById(R.id.webView);
        webView.setBackgroundColor(0xFF0A0B10);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        configureWebView();

        webView.loadUrl("file:///android_asset/index.html");
    }

    public void setImmersiveMode(boolean enable) {
        isImmersiveMode = enable;
        applySystemBars();
    }

    public void applySystemBars() {
        runOnUiThread(() -> {
            try {
                if (isImmersiveMode) {
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        WindowInsetsController insetsController = getWindow().getInsetsController();
                        if (insetsController != null) {
                            insetsController.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                            insetsController.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                        }
                    } else {
                        View decorView = getWindow().getDecorView();
                        int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                                | View.SYSTEM_UI_FLAG_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
                        decorView.setSystemUiVisibility(flags);
                    }
                } else {
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        WindowInsetsController insetsController = getWindow().getInsetsController();
                        if (insetsController != null) {
                            insetsController.show(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                        }
                    } else {
                        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
                    }
                }
            } catch (Exception ignored) {}
        });
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applySystemBars();
            if (webView != null) {
                webView.evaluateJavascript("if(window.checkClipboardForIPTV) { window.checkClipboardForIPTV(); }", null);
            }
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        boolean isLandscape = newConfig.orientation == Configuration.ORIENTATION_LANDSCAPE;
        if (webView != null) {
            webView.evaluateJavascript("if(window.onOrientationChanged) { window.onOrientationChanged(" + isLandscape + "); }", null);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        applySystemBars();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        stopActiveRecording();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);

        // HTTP ve HTTPS karışık içeriklere (IPTV yayınları genellikle HTTP olur) tam izin ver
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setRenderPriority(WebSettings.RenderPriority.HIGH);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.requestFocus();
        settings.setUserAgentString("Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 IPTVSmarters/1.0.0 VLC/3.0.18");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                if (cm.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    String msg = cm.message();
                    if (msg != null && (msg.contains("AbortError") || msg.contains("interrupted by a call to pause") || msg.contains("navigator.vibrate"))) {
                        Log.d(TAG, "Benign video/vibrate log: " + msg);
                    } else {
                        Log.e(TAG, "JS Error: " + msg + " [" + cm.sourceId() + ":" + cm.lineNumber() + "]");
                        CrashReporter.reportCustom(getPackageName(), "JavaScriptError", msg, cm.sourceId() + ":" + cm.lineNumber());
                    }
                }
                return super.onConsoleMessage(cm);
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                FrameLayout decor = (FrameLayout) getWindow().getDecorView();
                decor.addView(customView, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
                webView.setVisibility(View.GONE);
            }

            @Override
            public void onHideCustomView() {
                if (customView == null) return;
                FrameLayout decor = (FrameLayout) getWindow().getDecorView();
                decor.removeView(customView);
                customView = null;
                if (customViewCallback != null) {
                    customViewCallback.onCustomViewHidden();
                }
                webView.setVisibility(View.VISIBLE);
            }
        });

        webView.setWebViewClient(new WebViewClient());
        webView.addJavascriptInterface(new WebAppInterface(this), "Android");
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        // Kullanıcı ana ekrana döndüğünde veya uygulamadan ayrıldığında ve yayın oynatılıyorsa otomatik PiP'e geç
        if (isPlaying && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            enterPictureInPicture();
        }
    }

    public void updatePipParams(boolean playing) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder();
                Rational aspectRatio = new Rational(16, 9);
                builder.setAspectRatio(aspectRatio);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    builder.setAutoEnterEnabled(playing);
                    builder.setSeamlessResizeEnabled(true);
                }
                setPictureInPictureParams(builder.build());
            } catch (Exception ignored) {}
        }
    }

    public void enterPictureInPicture() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder();
                Rational aspectRatio = new Rational(16, 9);
                builder.setAspectRatio(aspectRatio);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    builder.setAutoEnterEnabled(true);
                    builder.setSeamlessResizeEnabled(true);
                }
                enterPictureInPictureMode(builder.build());
            } catch (Exception e) {
                Log.e(TAG, "PiP başlatılamadı", e);
            }
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        if (webView != null) {
            webView.evaluateJavascript("if(window.onPipChanged) { window.onPipChanged(" + isInPictureInPictureMode + "); }", null);
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            String keyName = null;
            switch (code) {
                case KeyEvent.KEYCODE_DPAD_UP: keyName = "Up"; break;
                case KeyEvent.KEYCODE_DPAD_DOWN: keyName = "Down"; break;
                case KeyEvent.KEYCODE_DPAD_LEFT: keyName = "Left"; break;
                case KeyEvent.KEYCODE_DPAD_RIGHT: keyName = "Right"; break;
                case KeyEvent.KEYCODE_DPAD_CENTER:
                case KeyEvent.KEYCODE_ENTER:
                case KeyEvent.KEYCODE_NUMPAD_ENTER: keyName = "Enter"; break;

                case KeyEvent.KEYCODE_BACK:
                case KeyEvent.KEYCODE_ESCAPE:
                case KeyEvent.KEYCODE_APP_SWITCH: keyName = "Back"; break;

                case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                case KeyEvent.KEYCODE_MEDIA_PLAY:
                case KeyEvent.KEYCODE_MEDIA_PAUSE: keyName = "PlayPause"; break;
                case KeyEvent.KEYCODE_MEDIA_STOP: keyName = "Stop"; break;
                case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                case KeyEvent.KEYCODE_MEDIA_STEP_FORWARD: keyName = "Forward"; break;
                case KeyEvent.KEYCODE_MEDIA_REWIND:
                case KeyEvent.KEYCODE_MEDIA_STEP_BACKWARD: keyName = "Rewind"; break;
                case KeyEvent.KEYCODE_MEDIA_NEXT: keyName = "NextTrack"; break;
                case KeyEvent.KEYCODE_MEDIA_PREVIOUS: keyName = "PrevTrack"; break;
                case KeyEvent.KEYCODE_MEDIA_RECORD: keyName = "Record"; break;

                case KeyEvent.KEYCODE_CHANNEL_UP:
                case KeyEvent.KEYCODE_PAGE_UP: keyName = "ChannelUp"; break;
                case KeyEvent.KEYCODE_CHANNEL_DOWN:
                case KeyEvent.KEYCODE_PAGE_DOWN: keyName = "ChannelDown"; break;

                case KeyEvent.KEYCODE_INFO: keyName = "Info"; break;
                case KeyEvent.KEYCODE_GUIDE:
                case KeyEvent.KEYCODE_TV_INPUT:
                case KeyEvent.KEYCODE_TV_CONTENTS_MENU: keyName = "Guide"; break;
                case KeyEvent.KEYCODE_MENU: keyName = "Menu"; break;
                case KeyEvent.KEYCODE_WINDOW:
                case KeyEvent.KEYCODE_TV_ZOOM_MODE:
                    enterPictureInPicture();
                    return true;
            }

            if (keyName != null && webView != null) {
                if ("Back".equals(keyName)) {
                    onBackPressed();
                    return true;
                }
                webView.evaluateJavascript("if(window.handleRemoteKey) { window.handleRemoteKey('" + keyName + "'); } else if(window.onTvKeyEvent) { window.onTvKeyEvent('" + keyName + "'); }", null);
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onBackPressed() {
        if (webView != null) {
            webView.evaluateJavascript("if(window.onBackRequested) { window.onBackRequested(); } else { 'back'; }", new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if ("\"handled\"".equals(value) || "handled".equals(value)) {
                        // Menü veya oynatıcı kapatıldı
                    } else if (webView.canGoBack()) {
                        webView.goBack();
                    } else {
                        MainActivity.super.onBackPressed();
                    }
                }
            });
        } else {
            super.onBackPressed();
        }
    }

    private synchronized void stopActiveRecording() {
        if (isRecording.getAndSet(false)) {
            if (recordingThread != null) {
                recordingThread.interrupt();
                recordingThread = null;
            }
            if (currentRecordingFile != null && currentRecordingFile.exists()) {
                MediaScannerConnection.scanFile(this, new String[]{currentRecordingFile.getAbsolutePath()}, null, null);
            }
        }
    }

    public class WebAppInterface {
        private final MainActivity activity;

        public WebAppInterface(MainActivity activity) {
            this.activity = activity;
        }

        @JavascriptInterface
        public void setPlaybackState(boolean playing) {
            isPlaying = playing;
            activity.runOnUiThread(() -> {
                if (playing) {
                    activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
                activity.updatePipParams(playing);
            });
        }

        @JavascriptInterface
        public void triggerPiP() {
            Log.d(TAG, "triggerPiP requested from JS");
            activity.runOnUiThread(() -> enterPictureInPicture());
        }

        @JavascriptInterface
        public void enterPipMode() {
            activity.runOnUiThread(() -> enterPictureInPicture());
        }

        @JavascriptInterface
        public void setOrientation(String mode) {
            activity.runOnUiThread(() -> {
                if ("landscape".equalsIgnoreCase(mode)) {
                    activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                } else if ("portrait".equalsIgnoreCase(mode)) {
                    activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
                } else {
                    activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                }
            });
        }

        @JavascriptInterface
        public void setImmersiveFullscreen(boolean enable) {
            activity.setImmersiveMode(enable);
        }

        // --- GERÇEK DONANIM SES & PARLAKLIK KONTROLÜ (YouTube / Netflix / Opus Tarzı) ---
        @JavascriptInterface
        public int getVolumePercent() {
            try {
                AudioManager am = (AudioManager) activity.getSystemService(Context.AUDIO_SERVICE);
                if (am != null) {
                    int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                    int cur = am.getStreamVolume(AudioManager.STREAM_MUSIC);
                    return max > 0 ? Math.round((cur * 100f) / max) : 100;
                }
            } catch (Exception ignored) {}
            return 100;
        }

        @JavascriptInterface
        public int setVolumePercent(int percent) {
            int clamped = Math.max(0, Math.min(100, percent));
            try {
                AudioManager am = (AudioManager) activity.getSystemService(Context.AUDIO_SERVICE);
                if (am != null) {
                    int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                    int target = Math.round((clamped / 100f) * max);
                    am.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0);
                }
            } catch (Exception ignored) {}
            return clamped;
        }

        @JavascriptInterface
        public int getBrightnessPercent() {
            try {
                WindowManager.LayoutParams lp = activity.getWindow().getAttributes();
                if (lp.screenBrightness >= 0f) {
                    return Math.round(lp.screenBrightness * 100f);
                }
                int sysBright = Settings.System.getInt(activity.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, 128);
                return Math.round((sysBright / 255f) * 100f);
            } catch (Exception ignored) {}
            return 60;
        }

        @JavascriptInterface
        public int setBrightnessPercent(int percent) {
            int clamped = Math.max(2, Math.min(100, percent));
            activity.runOnUiThread(() -> {
                try {
                    WindowManager.LayoutParams lp = activity.getWindow().getAttributes();
                    lp.screenBrightness = clamped / 100f;
                    activity.getWindow().setAttributes(lp);
                } catch (Exception ignored) {}
            });
            return clamped;
        }

        // --- NATIVE CANLI YAYIN KAYDEDİCİ (TS Stream Recorder) ---
        @JavascriptInterface
        public boolean startRecording(String streamUrl, String channelName) {
            if (isRecording.get()) {
                stopActiveRecording();
            }

            try {
                File downloadDir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "IPTV_Recordings");
                if (!downloadDir.exists()) downloadDir.mkdirs();

                String safeChannel = channelName.replaceAll("[^a-zA-Z0-9_-]", "_");
                if (safeChannel.isEmpty()) safeChannel = "IPTV_Stream";
                String timestamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
                String fileName = safeChannel + "_" + timestamp + ".ts";
                currentRecordingFile = new File(downloadDir, fileName);

                recordingStartTime = System.currentTimeMillis();
                recordedBytes = 0;
                isRecording.set(true);

                recordingThread = new Thread(() -> {
                    FileOutputStream fos = null;
                    InputStream in = null;
                    HttpURLConnection conn = null;
                    try {
                        String recordUrl = streamUrl;
                        if (recordUrl.endsWith(".m3u8")) {
                            recordUrl = recordUrl.substring(0, recordUrl.length() - 5) + ".ts";
                        }
                        URL url = new URL(recordUrl);
                        conn = (HttpURLConnection) url.openConnection();
                        conn.setRequestMethod("GET");
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(20000);
                        conn.setRequestProperty("User-Agent", "IPTVSmarters/1.0.0 VLC/3.0.18");
                        conn.setInstanceFollowRedirects(true);

                        int code = conn.getResponseCode();
                        if (code >= 200 && code < 400) {
                            in = conn.getInputStream();
                            fos = new FileOutputStream(currentRecordingFile);
                            byte[] buffer = new byte[65536]; // 64KB yüksek performans tamponu
                            int bytesRead;

                            while (isRecording.get() && (bytesRead = in.read(buffer)) != -1) {
                                fos.write(buffer, 0, bytesRead);
                                recordedBytes += bytesRead;
                            }
                            fos.flush();
                        }
                    } catch (Exception e) {
                        Log.e(TAG, "Kayıt akışı hatası", e);
                    } finally {
                        try { if (fos != null) fos.close(); } catch (Exception ignored) {}
                        try { if (in != null) in.close(); } catch (Exception ignored) {}
                        try { if (conn != null) conn.disconnect(); } catch (Exception ignored) {}

                        if (currentRecordingFile != null && currentRecordingFile.exists()) {
                            MediaScannerConnection.scanFile(activity, new String[]{currentRecordingFile.getAbsolutePath()}, null, null);
                        }
                    }
                });
                recordingThread.setName("IPTV-Stream-Recorder");
                recordingThread.start();

                activity.runOnUiThread(() -> Toast.makeText(activity, "🔴 Canlı Kayıt Başlatıldı: " + currentRecordingFile.getName(), Toast.LENGTH_SHORT).show());
                return true;
            } catch (Exception e) {
                Log.e(TAG, "Kayıt başlatılamadı", e);
                activity.runOnUiThread(() -> Toast.makeText(activity, "Kayıt başlatılamadı: " + e.getMessage(), Toast.LENGTH_LONG).show());
                return false;
            }
        }

        @JavascriptInterface
        public String stopRecording() {
            if (!isRecording.get()) {
                return "{\"status\": \"not_recording\"}";
            }

            stopActiveRecording();
            long durationSec = (System.currentTimeMillis() - recordingStartTime) / 1000;
            double sizeMb = recordedBytes / (1024.0 * 1024.0);

            String filePath = currentRecordingFile != null ? currentRecordingFile.getAbsolutePath() : "";
            String fileName = currentRecordingFile != null ? currentRecordingFile.getName() : "";

            activity.runOnUiThread(() -> {
                String msg = String.format(Locale.getDefault(), "✓ Kayıt Tamamlandı: %s (%.1f MB, %d sn)", fileName, sizeMb, durationSec);
                Toast.makeText(activity, msg, Toast.LENGTH_LONG).show();
            });

            try {
                JSONObject res = new JSONObject();
                res.put("status", "success");
                res.put("path", filePath);
                res.put("name", fileName);
                res.put("sizeBytes", recordedBytes);
                res.put("durationSec", durationSec);
                return res.toString();
            } catch (Exception ignored) {
                return "{\"status\": \"success\"}";
            }
        }

        @JavascriptInterface
        public boolean isRecordingActive() {
            return isRecording.get();
        }

        @JavascriptInterface
        public String getRecordingsJson() {
            try {
                File downloadDir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "IPTV_Recordings");
                JSONArray arr = new JSONArray();
                if (downloadDir.exists() && downloadDir.isDirectory()) {
                    File[] files = downloadDir.listFiles((dir, name) -> name.endsWith(".ts") || name.endsWith(".mp4") || name.endsWith(".mkv"));
                    if (files != null) {
                        for (File f : files) {
                            JSONObject obj = new JSONObject();
                            obj.put("name", f.getName());
                            obj.put("path", f.getAbsolutePath());
                            obj.put("sizeBytes", f.length());
                            obj.put("lastModified", f.lastModified());
                            arr.put(obj);
                        }
                    }
                }
                return arr.toString();
            } catch (Exception e) {
                return "[]";
            }
        }

        @JavascriptInterface
        public boolean deleteRecording(String path) {
            try {
                File f = new File(path);
                if (f.exists() && f.delete()) {
                    MediaScannerConnection.scanFile(activity, new String[]{path}, null, null);
                    activity.runOnUiThread(() -> Toast.makeText(activity, "Kayıt silindi: " + f.getName(), Toast.LENGTH_SHORT).show());
                    return true;
                }
            } catch (Exception ignored) {}
            return false;
        }

        // --- AKIŞ SAĞLIK VE TEPKİ SÜRESİ TESTİ (Probe Stream) ---
        @JavascriptInterface
        public int probeStream(String urlString) {
            long start = System.currentTimeMillis();
            try {
                URL url = new URL(urlString);
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("HEAD");
                conn.setConnectTimeout(3000);
                conn.setReadTimeout(3000);
                conn.setRequestProperty("User-Agent", "IPTVSmarters/1.0.0 VLC/3.0.18");
                conn.setInstanceFollowRedirects(true);
                int code = conn.getResponseCode();
                conn.disconnect();
                if (code >= 200 && code < 400) {
                    return (int) (System.currentTimeMillis() - start);
                }
                // Bazı Xtream sunucuları HEAD desteklemez (405/400/501) -> GET ile dene
                if (code == 405 || code == 400 || code == 501) {
                    start = System.currentTimeMillis();
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setRequestMethod("GET");
                    conn.setConnectTimeout(3500);
                    conn.setReadTimeout(3500);
                    conn.setRequestProperty("User-Agent", "IPTVSmarters/1.0.0 VLC/3.0.18");
                    conn.setRequestProperty("Range", "bytes=0-1024");
                    conn.setInstanceFollowRedirects(true);
                    code = conn.getResponseCode();
                    conn.disconnect();
                    if (code >= 200 && code < 400) {
                        return (int) (System.currentTimeMillis() - start);
                    }
                }
                return -code;
            } catch (Exception e) {
                return -1;
            }
        }

        @JavascriptInterface
        public String getClipboardText() {
            try {
                ClipboardManager clipboard = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
                if (clipboard != null && clipboard.hasPrimaryClip()) {
                    ClipData.Item item = clipboard.getPrimaryClip().getItemAt(0);
                    CharSequence text = item.getText();
                    return text != null ? text.toString() : "";
                }
            } catch (Exception ignored) {}
            return "";
        }

        @JavascriptInterface
        public boolean isTv() {
            UiModeManager uiModeManager = (UiModeManager) activity.getSystemService(Context.UI_MODE_SERVICE);
            return uiModeManager != null && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
        }

        @JavascriptInterface
        public void vibrate(long ms) {
            try {
                Vibrator v = (Vibrator) activity.getSystemService(Context.VIBRATOR_SERVICE);
                if (v != null && v.hasVibrator()) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
                    } else {
                        v.vibrate(ms);
                    }
                }
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void showToast(String message) {
            activity.runOnUiThread(() -> Toast.makeText(activity, message, Toast.LENGTH_SHORT).show());
        }

        @JavascriptInterface
        public String httpGet(String urlString) {
            try {
                URL url = new URL(urlString);
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(60000);
                conn.setRequestProperty("User-Agent", "IPTVSmarters/1.0.0 (Linux; Android 14)");
                conn.setInstanceFollowRedirects(true);
                int code = conn.getResponseCode();
                if (code >= 200 && code < 400) {
                    BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream(), "UTF-8"), 65536);
                    StringBuilder sb = new StringBuilder();
                    char[] buf = new char[32768];
                    int read;
                    while ((read = reader.read(buf)) != -1) {
                        sb.append(buf, 0, read);
                    }
                    reader.close();
                    return sb.toString();
                } else {
                    return "ERROR: HTTP " + code;
                }
            } catch (Exception e) {
                return "ERROR: " + e.getMessage();
            }
        }
    }
}
