package com.cqdong.aiji;

import android.os.Bundle;
import android.view.View;
import android.webkit.WebSettings;
import androidx.core.view.WindowCompat;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // D12: AndroidX SplashScreen API —— 必须在 super.onCreate 之前 install，
        // 否则 Android 12+ 系统接管 splash 只显示默认，自定义 splash 资源被绕过。
        SplashScreen.installSplashScreen(this);
        // 自定义插件必须在 super.onCreate 之前 register，否则 bridge 初始化时拿不到。
        registerPlugin(ApkInstallerPlugin.class);
        registerPlugin(HeadsUpNotifierPlugin.class);
        super.onCreate(savedInstanceState);
        // 后端跑在 http://106.54.26.195（暂无域名/HTTPS）。WebView 起自 androidScheme:https
        // → origin 为 https://localhost，向 http 后端发起 fetch 属 mixed content（https 页→http 资源）。
        // Android WebView 默认阻拦 → 后端 API 全挂。开 MIXED_CONTENT_ALWAYS_ALLOW 放行。
        // 相比全局开 CapacitorHttp（reroute 所有 fetch）更外科：只动 mixed-content 策略，
        // 不碰 fetch 路径，规避 rc14 enabled:true 引入的 403 回归。CORS 已在 server 放行 https://localhost。
        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }
        // D1/D2: Edge-to-edge —— 内容延伸到系统栏后面，手动注入 insets 给 WebView。
        // env(safe-area-inset-*) 是 iOS WebKit 特性，Android WebView 不自动提供（inset 恒为 0），
        // 必须在原生层把 systemBars insets 转成 CSS 变量 --safe-top / --safe-bottom 注入 documentElement，
        // 前端用 var(--safe-*) 替代 env()。
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        // A1 ③: 浅色状态栏 + 导航栏图标 —— edge-to-edge 后内容延伸到系统栏后面，
        // app 仅浅色主题（无 dark mode），浅色背景（#f7f7fa）衬白色系统图标会隐形，
        // 必须设 appearanceLight* 让系统画深色图标。常量 true 即可。
        WindowInsetsControllerCompat ic = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        ic.setAppearanceLightStatusBars(true);
        ic.setAppearanceLightNavigationBars(true);
        // Capacitor 8 默认注册 SystemBars 插件（insetsHandling=css），它会在 DecorView 上
        // 按 IME 高度设置底部 padding：键盘弹起时 WebView 本身已经缩到键盘上方。
        // 若此时仍把 IME 高度注入给前端做 padding，会把键盘高度扣两次（v2.5.2-rc18：
        // 正文区塌陷、保存栏只剩顶部、下方大片空白）。
        // v2.5.2-rc20：必须在 insets 分发后的下一帧再读 DecorView 的实际 padding。
        // rc19 在 listener 当帧读取，WebView 134 上此时 padding 仍是旧值（0/导航栏），
        // 误判为“原生未处理”，又注入了 --safe-ime=335px，真机仍然塌陷。
        // 布局完成后：若 DecorView 已让出 systemBars/IME，对应 CSS 变量必须为 0；
        // 若原生让出全部三边（Capacitor 8 + WebView < 140 的默认路径），三个都置 0。
        // D26: WindowInsetsCompat 返回的是设备像素（device px），而 CSS `px` 是密度无关像素
        // （1 CSS px = density 个 device px）。直接把 device px 当 CSS px 注入会让高密度屏
        // （density=3）的 100dp 状态栏变成 100 CSS px = 300 device px 的留白，上下各被撑出
        // 3 倍空白。必须除以 displayMetrics.density 换算成 CSS px 再注入。
        final float density = getResources().getDisplayMetrics().density;
        View root = findViewById(android.R.id.content);
        final View decor = getWindow().getDecorView();
        // 快速连续变化（键盘动画）时只允许最后一帧的 post 注入，避免旧值覆盖新值。
        final int[] pendingInsetSeq = {0};
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            final int top = insets.getInsets(WindowInsetsCompat.Type.systemBars()).top;
            final int bottom = insets.getInsets(WindowInsetsCompat.Type.systemBars()).bottom;
            final int ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
            final boolean imeVisible = ime > 0;
            final int seq = ++pendingInsetSeq[0];
            v.post(() -> {
                if (seq != pendingInsetSeq[0]) return;
                // 此时本次 insets 的 layout 已完成：Capacitor SystemBars 若替 WebView
                // 让出了空间，DecorView 的 padding 会等于对应 inset（设备像素）。
                int decorTop = decor.getPaddingTop();
                int decorBottom = decor.getPaddingBottom();
                boolean topHandled = top > 0 && decorTop >= top;
                int bottomInset = imeVisible ? ime : bottom;
                boolean bottomHandled = bottomInset > 0 && decorBottom >= bottomInset;
                int topCss = topHandled ? 0 : Math.round(top / density);
                int bottomCss = bottomHandled ? 0 : Math.round(bottom / density);
                int imeCss = imeVisible && !bottomHandled ? Math.round(ime / density) : 0;
                android.util.Log.d("AiJiInsets", "top=" + top + " decorTop=" + decorTop
                        + " bottom=" + bottom + " decorBottom=" + decorBottom
                        + " ime=" + ime + " imeVisible=" + imeVisible
                        + " topHandled=" + topHandled + " bottomHandled=" + bottomHandled
                        + " css=" + topCss + "/" + bottomCss + "/" + imeCss);
                String js = "document.documentElement.style.setProperty('--safe-top','" + topCss + "px');"
                          + "document.documentElement.style.setProperty('--safe-bottom','" + bottomCss + "px');"
                          + "document.documentElement.style.setProperty('--safe-ime','" + imeCss + "px');";
                if (this.bridge != null && this.bridge.getWebView() != null) {
                    this.bridge.getWebView().evaluateJavascript(js, null);
                }
            });
            return insets;
        });
    }
}
