package com.zplayer.tv;

import android.content.Context;
import android.net.wifi.WifiManager;
import android.os.Build;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.net.BindException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 监听 desktop TV 配对服务的 UDP 广播，并周期性发送主动发现查询。
 * Android WiFi 休眠时会丢弃广播包，所以扫描期间持有 MulticastLock + WifiLock(HIGH_PERF)。
 */
@CapacitorPlugin(name = "TvPairing")
public class TvPairingPlugin extends Plugin {

    private static final String SERVICE_NAME = "zplayer-desktop-tv-pair";
    private static final int SERVICE_VERSION = 1;
    private static final int LISTEN_PORT = 50123;
    private static final int DEFAULT_TIMEOUT_MS = 5000;
    private static final int MAX_TIMEOUT_MS = 30000;

    private final AtomicBoolean discovering = new AtomicBoolean(false);

    @PluginMethod
    public void discover(PluginCall call) {
        if (!discovering.compareAndSet(false, true)) {
            call.reject("已有配对扫描正在进行");
            return;
        }

        Integer rawTimeout = call.getInt("timeoutMs", DEFAULT_TIMEOUT_MS);
        int timeoutMs = rawTimeout == null
                ? DEFAULT_TIMEOUT_MS
                : Math.min(Math.max(rawTimeout, 1000), MAX_TIMEOUT_MS);

        Thread worker = new Thread(() -> discoverInBackground(call, timeoutMs), "ZPlayerTvPairing");
        worker.setDaemon(true);
        worker.start();
    }

    private void discoverInBackground(PluginCall call, int timeoutMs) {
        WifiManager.MulticastLock multicastLock = null;
        WifiManager.WifiLock wifiLock = null;
        DatagramSocket socket = null;

        try {
            Context context = getContext();
            if (context != null) {
                WifiManager wifiManager = (WifiManager) context.getSystemService(Context.WIFI_SERVICE);
                if (wifiManager != null) {
                    multicastLock = wifiManager.createMulticastLock("zplayer-tv-pairing");
                    multicastLock.setReferenceCounted(false);
                    multicastLock.acquire();

                    // 高性能 WiFi 模式：扫描期间抑制 WiFi 休眠，降低广播/应答丢包概率
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.HONEYCOMB_MR1) {
                        wifiLock = wifiManager.createWifiLock(
                                WifiManager.WIFI_MODE_FULL_HIGH_PERF, "zplayer-tv-pairing");
                        wifiLock.setReferenceCounted(false);
                        wifiLock.acquire();
                    }
                }
            }

            socket = new DatagramSocket(null);
            socket.setReuseAddress(true);
            socket.setBroadcast(true);
            socket.bind(new InetSocketAddress(LISTEN_PORT));
            socket.setSoTimeout(1000);

            long deadline = System.currentTimeMillis() + timeoutMs;
            byte[] buffer = new byte[1024];
            Set<String> seenInstances = new HashSet<>();
            JSArray endpoints = new JSArray();

            // 主动发现查询：desktop 收到后向本机单播应答，绕过 AP 对定向广播的过滤，
            // 也天然适配多网卡 desktop（回包走内核选路）。与被动广播监听互为补充。
            byte[] query = ("{\"service\":\"" + SERVICE_NAME + "\",\"type\":\"discover\",\"version\":"
                    + SERVICE_VERSION + "}").getBytes(StandardCharsets.UTF_8);
            DatagramPacket queryPacket = new DatagramPacket(
                    query, query.length, InetAddress.getByName("255.255.255.255"), LISTEN_PORT);

            while (System.currentTimeMillis() < deadline && !Thread.currentThread().isInterrupted()) {
                try {
                    socket.send(queryPacket);
                } catch (Exception ignored) {
                    // 发送失败不影响被动监听
                }

                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                try {
                    socket.receive(packet);
                } catch (SocketTimeoutException ignored) {
                    continue;
                }

                JSObject endpoint = parsePacket(packet);
                if (endpoint == null) continue;

                String instanceId = endpoint.getString("instanceId");
                if (seenInstances.contains(instanceId)) continue;

                seenInstances.add(instanceId);
                endpoints.put(endpoint);
            }

            JSObject result = new JSObject();
            result.put("endpoints", endpoints);
            call.resolve(result);
        } catch (BindException error) {
            call.reject("配对监听端口(50123)被占用，请稍后重试，或在 TV 端手动填写桌面端 IP 配对");
        } catch (Exception error) {
            call.reject("配对服务自动发现失败：" + error.getMessage(), error);
        } finally {
            if (socket != null && !socket.isClosed()) socket.close();
            if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
            discovering.set(false);
        }
    }

    private JSObject parsePacket(DatagramPacket packet) {
        try {
            String raw = new String(
                    packet.getData(),
                    packet.getOffset(),
                    packet.getLength(),
                    StandardCharsets.UTF_8
            );
            JSONObject service = new JSONObject(raw);
            int port = service.optInt("port", 0);
            String instanceId = service.optString("instanceId", "");

            if (!SERVICE_NAME.equals(service.optString("service"))
                    || service.optInt("version", 0) != SERVICE_VERSION
                    || port < 1
                    || port > 65535
                    || instanceId.isEmpty()) {
                return null;
            }

            // 优先用相对 ttlMs 推算过期时刻（不受 TV 与 desktop 时钟偏移影响）；
            // 旧版 desktop 无该字段时回退绝对 expiresAt
            long now = System.currentTimeMillis();
            long expiresAt;
            if (service.has("ttlMs")) {
                expiresAt = now + service.optLong("ttlMs", 0);
            } else {
                expiresAt = service.optLong("expiresAt", 0);
            }
            if (expiresAt <= now) {
                return null;
            }

            JSObject endpoint = new JSObject();
            endpoint.put("host", packet.getAddress().getHostAddress());
            endpoint.put("port", port);
            endpoint.put("instanceId", instanceId);
            endpoint.put("expiresAt", expiresAt);
            return endpoint;
        } catch (Exception ignored) {
            return null;
        }
    }
}
