package com.zplayer.tv;

import android.graphics.Bitmap;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/**
 * TV 媒体请求 Referer 注入。
 *
 * B 站等 CDN 强校验 Referer（缺则 403）。浏览器 dev 由 vite /__proxy/ 中间件补（见
 * apps/tv/vite.config.ts 的注入规则，本类与其对齐）；真机态 WebView 里 <video>/hls.js
 * 直连 CDN、原生请求不带 Referer，故在 shouldInterceptRequest 里对命中域名的请求
 * 用 HttpURLConnection 自行转发并补头。
 *
 * 仅拦截命中媒体域名的 http/https 请求；其余（含 Capacitor 内置 https://localhost
 * 本地资源）全部走 super，不影响 Capacitor 本地 server。
 */
public class TVWebViewClient extends BridgeWebViewClient {

    private static final String DESKTOP_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    + "(KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";

    private final String bootstrapScript;

    public TVWebViewClient(Bridge bridge) {
        this(bridge, "");
    }

    public TVWebViewClient(Bridge bridge, String bootstrapScript) {
        super(bridge);
        this.bootstrapScript = bootstrapScript;
    }

    @Override
    public void onPageStarted(WebView view, String url, Bitmap favicon) {
        super.onPageStarted(view, url, favicon);
        injectBootstrap(view);
    }

    @Override
    public void onPageCommitVisible(WebView view, String url) {
        super.onPageCommitVisible(view, url);
        injectBootstrap(view);
    }

    public void injectBootstrap(WebView view) {
        if (bootstrapScript == null || bootstrapScript.isEmpty()) return;
        view.evaluateJavascript(bootstrapScript, null);
    }

    private boolean needsReferer(String url) {
        // 与 vite /__proxy/ 规则一致：/upgcxcode/ 路径特征为主，bilivideo/akamaized 域名兜底
        return url.contains("bilivideo.com")
                || url.contains("bilivideo.cn")
                || url.contains("akamaized.net")
                || url.contains("/upgcxcode/");
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        try {
            String url = request.getUrl().toString();
            String scheme = request.getUrl().getScheme();
            if (("http".equals(scheme) || "https".equals(scheme)) && needsReferer(url)) {
                WebResourceResponse patched = fetchWithReferer(url, request.getRequestHeaders());
                if (patched != null) return patched;
            }
        } catch (Exception e) {
            // 任何异常都回落默认加载，绝不让媒体头注入影响页面
        }
        return super.shouldInterceptRequest(view, request);
    }

    private WebResourceResponse fetchWithReferer(String url, Map<String, String> reqHeaders) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            // 透传浏览器侧头（含 Range —— 视频拖动进度依赖），覆盖 Referer/UA。
            // 不手动设置 Accept-Encoding：HttpURLConnection 自动处理 gzip 且透明解压，
            // 我们回传的是已解压流，不能再带 Content-Encoding 头。
            if (reqHeaders != null) {
                for (Map.Entry<String, String> h : reqHeaders.entrySet()) {
                    String key = h.getKey();
                    if (key == null) continue;
                    String lower = key.toLowerCase();
                    if (lower.equals("accept-encoding") || lower.equals("referer")
                            || lower.equals("user-agent") || lower.equals("host")
                            || lower.equals("connection") || lower.equals("content-length")) {
                        continue;
                    }
                    conn.setRequestProperty(key, h.getValue());
                }
            }
            conn.setRequestProperty("Referer", "https://www.bilibili.com");
            conn.setRequestProperty("User-Agent", DESKTOP_UA);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(15000);

            int status = conn.getResponseCode();
            String mime = conn.getContentType();
            InputStream body = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            if (body == null) return null;

            Map<String, String> respHeaders = new HashMap<>();
            // 只回传对播放器有意义的头；Content-Length 与实际（解压后）流不符会截断播放
            Map<String, java.util.List<String>> raw = conn.getHeaderFields();
            if (raw != null) {
                for (Map.Entry<String, java.util.List<String>> e : raw.entrySet()) {
                    if (e.getKey() == null || e.getValue().isEmpty()) continue;
                    String lower = e.getKey().toLowerCase();
                    if (lower.equals("accept-ranges") || lower.equals("content-range")) {
                        respHeaders.put(e.getKey(), e.getValue().get(0));
                    }
                }
            }
            // hls.js 通过 XHR 请求被拦截的媒体资源；即使由原生层代发，WebView 仍会执行 CORS 检查。
            respHeaders.put("Access-Control-Allow-Origin", "*");

            String reason = status >= 400 ? "HTTP " + status : "OK";
            WebResourceResponse resp = new WebResourceResponse(
                    mime != null ? mime : "application/octet-stream",
                    null,
                    status,
                    reason,
                    respHeaders,
                    body);
            return resp;
        } catch (Exception e) {
            return null;
        } finally {
            // 连接不能在这里 disconnect —— body 流还要被 WebView 消费，交由流关闭处理
        }
    }
}
