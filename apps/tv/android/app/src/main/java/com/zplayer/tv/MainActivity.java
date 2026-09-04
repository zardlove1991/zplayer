package com.zplayer.tv;

import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.KeyEvent;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

import org.json.JSONObject;

import java.util.concurrent.atomic.AtomicInteger;

public class MainActivity extends BridgeActivity {

    private static final String TAG = "ZPlayerTvKey";
    private static final String JS_BRIDGE_NAME = "ZPlayerTvNative";
    private static final long REMOTE_ACK_TIMEOUT_MS = 300L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private volatile boolean webEditing;
    private volatile boolean remoteReady;
    private boolean letWebViewHandleMappedKey;
    private final AtomicInteger remoteSequence = new AtomicInteger();
    private final AtomicInteger remoteAckSequence = new AtomicInteger();

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 必须在 super.onCreate 创建 Capacitor Bridge 前注册自定义原生插件。
        registerPlugin(TvPairingPlugin.class);
        super.onCreate(savedInstanceState);
        if (bridge != null && bridge.getWebView() != null) {
            WebView webView = bridge.getWebView();
            boolean isTv = detectTelevision();
            Log.i(TAG, "Android TV environment: " + isTv);

            // 遥控器输入要求 WebView 自身持有焦点；部分 TV 启动器会在启动后抢走焦点。
            webView.setFocusable(true);
            webView.setFocusableInTouchMode(true);
            webView.requestFocus();

            // 只暴露遥控桥需要的最小原生能力，避免大而全接口。
            webView.addJavascriptInterface(new TvWebBridge(), JS_BRIDGE_NAME);

            TVWebViewClient client = new TVWebViewClient(
                    bridge,
                    buildBootstrapScript(isTv)
            );
            webView.setWebViewClient(client);
            client.injectBootstrap(webView);

            // 音乐自动连播（onended → 下一首链式 play()）会被 WebView 手势策略拦截，TV 场景放开
            webView.getSettings().setMediaPlaybackRequiresUserGesture(false);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().requestFocus();
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int action = event.getAction();
        int keyCode = event.getKeyCode();
        if (action == KeyEvent.ACTION_DOWN) {
            Log.d(TAG, "keyCode=" + keyCode);
        }

        String remoteAction = remoteActionFor(keyCode);
        if (remoteAction == null) {
            return super.dispatchKeyEvent(event);
        }

        // KeyEvent only has DOWN/UP/MULTIPLE; unlike MotionEvent there is no CANCEL.
        if (action != KeyEvent.ACTION_DOWN && action != KeyEvent.ACTION_UP) {
            return super.dispatchKeyEvent(event);
        }

        if (action == KeyEvent.ACTION_DOWN) {
            letWebViewHandleMappedKey = false;
        }

        // JS 未安装前不接管系统 BACK，避免启动页/白屏阶段把用户锁在应用里。
        if (!remoteReady && "back".equals(remoteAction)) {
            return super.dispatchKeyEvent(event);
        }

        // 输入态下方向键/OK 交给 WebView 原生编辑行为（移动光标、提交输入）。
        // DOWN/UP 必须成对放行，否则部分输入法只在 UP 时提交动作。
        if (isEditingAction(remoteAction)) {
            if (action == KeyEvent.ACTION_DOWN && webEditing) {
                letWebViewHandleMappedKey = true;
                return super.dispatchKeyEvent(event);
            }
            if (action == KeyEvent.ACTION_UP && letWebViewHandleMappedKey) {
                letWebViewHandleMappedKey = false;
                return super.dispatchKeyEvent(event);
            }
        }

        if (action == KeyEvent.ACTION_DOWN) {
            sendRemoteAction(remoteAction);
        }
        // 消费 mapped 的 UP，避免原生 WebView 再补一份 DOM keydown/behavior。
        return true;
    }

    private boolean detectTelevision() {
        PackageManager pm = getPackageManager();
        if (pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
                || pm.hasSystemFeature("android.software.leanback_only")
                || pm.hasSystemFeature(PackageManager.FEATURE_TELEVISION)
                || pm.hasSystemFeature("amazon.hardware.fire_tv")) {
            return true;
        }

        UiModeManager uiModeManager = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        if (uiModeManager != null
                && uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) {
            return true;
        }

        // 兜底识别非 Google 认证的电视盒：无触屏且是宽横屏设备。
        return !pm.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN)
                && getResources().getConfiguration().screenWidthDp >= 900;
    }

    private String buildBootstrapScript(boolean isTv) {
        return "(function(){var info={isTv:" + isTv
                + ",model:" + JSONObject.quote(Build.MODEL)
                + ",manufacturer:" + JSONObject.quote(Build.MANUFACTURER)
                + ",sdk:" + Build.VERSION.SDK_INT
                + "};window.__zplayerTv=Object.assign({},window.__zplayerTv||{},info);})();";
    }

    private String remoteActionFor(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_DPAD_UP:
                return "up";
            case KeyEvent.KEYCODE_DPAD_DOWN:
                return "down";
            case KeyEvent.KEYCODE_DPAD_LEFT:
                return "left";
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                return "right";
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
                return "enter";
            case KeyEvent.KEYCODE_BACK:
                return "back";
            case KeyEvent.KEYCODE_MENU:
                return "menu";
            default:
                return null;
        }
    }

    private boolean isEditingAction(String action) {
        return "up".equals(action) || "down".equals(action)
                || "left".equals(action) || "right".equals(action)
                || "enter".equals(action);
    }

    private String syntheticKeyFor(String action) {
        switch (action) {
            case "up":
                return "ArrowUp";
            case "down":
                return "ArrowDown";
            case "left":
                return "ArrowLeft";
            case "right":
                return "ArrowRight";
            case "enter":
                return "Enter";
            case "back":
                return "Escape";
            case "menu":
                return "ContextMenu";
            default:
                return null;
        }
    }

    private void sendRemoteAction(String action) {
        if (bridge == null || bridge.getWebView() == null) return;

        String key = syntheticKeyFor(action);
        if (key == null) return;
        int sequence = remoteSequence.incrementAndGet();

        // JS callback 安装后只走 callback；callback 未安装时（页面加载初期）直接派发
        // synthetic keydown。两者互斥，避免同一物理键造成焦点双跳。
        String script = "(function(){var action=" + JSONObject.quote(action)
                + ",key=" + JSONObject.quote(key)
                + ",seq=" + sequence
                + ";if(typeof window.__zplayer_tv_remote==='function'){"
                + "try{window.__zplayer_tv_remote(action);"
                + "if(window.ZPlayerTvNative)window.ZPlayerTvNative.remoteAck(seq);}"
                + "catch(e){console.error(e);}return;}"
                + "var target=document.activeElement||document.body;"
                + "target.dispatchEvent(new KeyboardEvent('keydown',{key:key,bubbles:true,cancelable:true,composed:true}));})();";
        bridge.getWebView().evaluateJavascript(script, null);

        if ("back".equals(action)) {
            scheduleBackFallback(sequence);
        }
    }

    private void scheduleBackFallback(int sequence) {
        mainHandler.postDelayed(() -> {
            // JS 正常收到并处理 BACK 时会先 ack；这里只兜底 runtime 崩溃或 bridge 断链。
            if (remoteAckSequence.get() >= sequence) return;

            WebView webView = bridge == null ? null : bridge.getWebView();
            if (webView == null) {
                moveTaskToBack(true);
                return;
            }
            if (!isRootUrl(webView.getUrl()) && webView.canGoBack()) {
                webView.goBack();
            }
            else {
                moveTaskToBack(true);
            }
        }, REMOTE_ACK_TIMEOUT_MS);
    }

    private boolean isRootUrl(String url) {
        if (url == null) return true;
        int hashIndex = url.indexOf('#');
        String fragment = hashIndex >= 0 ? url.substring(hashIndex + 1) : "";
        return fragment.isEmpty() || fragment.equals("/") || fragment.startsWith("?");
    }

    private class TvWebBridge {
        @JavascriptInterface
        public void setEditing(boolean editing) {
            webEditing = editing;
        }

        @JavascriptInterface
        public void setRemoteReady(boolean ready) {
            remoteReady = ready;
        }

        @JavascriptInterface
        public void remoteAck(int sequence) {
            int current;
            do {
                current = remoteAckSequence.get();
            } while (sequence > current && !remoteAckSequence.compareAndSet(current, sequence));
        }

        @JavascriptInterface
        public void exitToLauncher() {
            mainHandler.post(() -> moveTaskToBack(true));
        }
    }
}
