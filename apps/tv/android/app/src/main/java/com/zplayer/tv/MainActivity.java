package com.zplayer.tv;

import android.os.Bundle;
import android.webkit.WebSettings;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 必须在 super.onCreate 创建 Capacitor Bridge 前注册自定义原生插件。
        registerPlugin(TvPairingPlugin.class);
        super.onCreate(savedInstanceState);
        if (bridge != null && bridge.getWebView() != null) {
            // 音乐自动连播（onended → 下一首链式 play()）会被 WebView 手势策略拦截，TV 场景放开
            bridge.getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
            // TV 媒体请求 Referer 注入（B 站 CDN 校验）：替换 Capacitor 默认 WebViewClient，
            // 其余行为全部走 BridgeWebViewClient 原逻辑（含本地资源加载）。
            bridge.getWebView().setWebViewClient(new TVWebViewClient(bridge));
        }
    }
}
