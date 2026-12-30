package com.cqdong.aiji;

import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Bundle;
import android.util.DisplayMetrics;
import android.view.View;
import android.webkit.WebSettings;
import android.webkit.WebView;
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
        registerPlugin(QuoteImagePlugin.class);
        super.onCreate(savedInstanceState);
        // 统一窗口与系统栏底色为 Folio 暖白 (#fffefa)，避免 statusBar/navigationBar
        // 透出 splash 或主题色深色块，形成顶部黑条或页面断层。
        int paper = Color.rgb(0xff, 0xfe, 0xfa);
        getWindow().setBackgroundDrawable(new ColorDrawable(paper));
        getWindow().getDecorView().setBackgroundColor(paper);
        getWindow().setStatusBarColor(paper);
        getWindow().setNavigationBarColor(paper);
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
        // Capacitor 8 默认注册 SystemBars 插件（insetsHandling=css），真机上系统直接把 WebView
        // 布局在状态栏下方到键盘/导航栏上方的可见区。读取 WebView 自身屏幕几何必须在下一帧
        // 布局完成后（v.post），已由原生覆盖的边将对应 CSS 变量置 0，避免双重扣除高度。
        // D26: WindowInsetsCompat 返回的是设备像素（device px），而 CSS `px` 是密度无关像素
        // （1 CSS px = density 个 device px）。直接把 device px 当 CSS px 注入会让高密度屏
        // （density=3）的 100dp 状态栏变成 100 CSS px = 300 device px 的留白，上下各被撑出
        // 3 倍空白。必须除以 displayMetrics.density 换算成 CSS px 再注入。
        final float density = getResources().getDisplayMetrics().density;
        View root = findViewById(android.R.id.content);
        final int[] pendingInsetSeq = {0};
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            final int top = insets.getInsets(WindowInsetsCompat.Type.systemBars()).top;
            final int bottom = insets.getInsets(WindowInsetsCompat.Type.systemBars()).bottom;
            final int ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
            final boolean imeVisible = ime > 0;
            final int seq = ++pendingInsetSeq[0];
            v.post(() -> {
                if (seq != pendingInsetSeq[0]) return;
                if (this.bridge == null || this.bridge.getWebView() == null) return;
                WebView webView = this.bridge.getWebView();
                int screenHeight;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    screenHeight = getWindowManager().getCurrentWindowMetrics().getBounds().height();
                } else {
                    DisplayMetrics realMetrics = new DisplayMetrics();
                    getWindowManager().getDefaultDisplay().getRealMetrics(realMetrics);
                    screenHeight = realMetrics.heightPixels;
                }
                int[] loc = new int[2];
                webView.getLocationOnScreen(loc);
                int webTopGap = Math.max(0, loc[1]);
                int webBottomGap = Math.max(0, screenHeight - (loc[1] + webView.getHeight()));
                int tolerance = Math.max(2, Math.round(density));
                boolean topHandled = top > 0 && webTopGap >= top - tolerance;
                int bottomInset = imeVisible ? ime : bottom;
                boolean bottomHandled = bottomInset > 0 && webBottomGap >= bottomInset - tolerance;
                int topCss = topHandled ? 0 : Math.round(top / density);
                int bottomCss = bottomHandled ? 0 : Math.round(bottom / density);
                int imeCss = imeVisible && !bottomHandled ? Math.round(ime / density) : 0;
                String js = "if (document.documentElement) {document.documentElement.style.setProperty('--safe-top','" + topCss + "px');"
                          + "document.documentElement.style.setProperty('--safe-bottom','" + bottomCss + "px');"
                          + "document.documentElement.style.setProperty('--safe-ime','" + imeCss + "px');}";
                if (this.bridge != null && this.bridge.getWebView() != null) {
                    this.bridge.getWebView().evaluateJavascript(js, null);
                }
            });
            return insets;
        });
    }
}
