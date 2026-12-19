// Android WebView 的键盘 inset 由原生层处理，jsdom 无法真实触发。这里用源码契约锁定
// rc18/rc19 的回归点：系统/原生已经按 systemBars/IME 把 WebView 缩到可见区时，
// MainActivity 必须把已处理的 CSS inset 注入为 0；否则 BareLayout 的
// max(--safe-bottom, --safe-ime) 会把键盘高度再扣一次，正文区被压塌。
// rc20 用 DecorView padding 判断失败：WebView 134 真机上系统直接 adjust=resize 布局
// WebView（bounds [0,118][1080,1408]），DecorView padding 始终为 0。rc21 改为在下一帧
// 布局完成后读取 WebView 自身的屏幕位置与高度，判断上下 gap 是否已覆盖 insets。
import { describe, expect, it } from 'vitest'
import source from '../../../../android/app/src/main/java/com/cqdong/aiji/MainActivity.java?raw'

describe('Android IME inset contract', () => {
  it('detects viewport insets from the WebView geometry only after the insets frame has been laid out', () => {
    expect(source).toMatch(/v\.post\(\(\)\s*->\s*\{/)
    expect(source).toContain('if (seq != pendingInsetSeq[0]) return;')
    expect(source).toContain('webView.getLocationOnScreen(loc)')
    expect(source).toContain('webView.getHeight()')
    expect(source).toContain('getCurrentWindowMetrics().getBounds().height()')
    expect(source).toMatch(/webTopGap\s*>=\s*top\s*-\s*tolerance/)
    expect(source).toMatch(/webBottomGap\s*>=\s*bottomInset\s*-\s*tolerance/)
  })

  it('zeros each CSS inset that the native viewport already handled', () => {
    expect(source).toMatch(/topCss\s*=\s*topHandled\s*\?\s*0\s*:\s*Math\.round\(top\s*\/\s*density\)/)
    expect(source).toMatch(/bottomCss\s*=\s*bottomHandled\s*\?\s*0\s*:\s*Math\.round\(bottom\s*\/\s*density\)/)
    expect(source).toMatch(/imeCss\s*=\s*imeVisible\s*&&\s*!bottomHandled\s*\?\s*Math\.round\(ime\s*\/\s*density\)\s*:\s*0/)
  })

  it('keeps the fallback variables wired into the injected CSS contract', () => {
    expect(source).toContain("setProperty('--safe-top','\" + topCss + \"px')")
    expect(source).toContain("setProperty('--safe-bottom','\" + bottomCss + \"px')")
    expect(source).toContain("setProperty('--safe-ime','\" + imeCss + \"px')")
  })
})
