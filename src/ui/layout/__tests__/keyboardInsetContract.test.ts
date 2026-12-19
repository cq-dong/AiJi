// Android WebView 的键盘 inset 由原生层处理，jsdom 无法真实触发。这里用源码契约锁定
// rc18/rc19 的回归点：Capacitor 8 SystemBars 已经按 systemBars/IME 收缩 DecorView /
// WebView 时，MainActivity 必须把已处理的 CSS inset 注入为 0；否则 BareLayout 的
// max(--safe-bottom, --safe-ime) 会把键盘高度再扣一次，正文区被压塌。
// 注意必须在下一帧布局完成后读 DecorView padding：rc19 在 insets listener 当帧读，
// 在 WebView 134 真机上读到的仍是旧值，导致修复失效。
import { describe, expect, it } from 'vitest'
import source from '../../../../android/app/src/main/java/com/cqdong/aiji/MainActivity.java?raw'

describe('Android IME inset contract', () => {
  it('detects DecorView padding only after the insets frame has been laid out', () => {
    expect(source).toMatch(/v\.post\(\(\)\s*->\s*\{/)
    expect(source).toContain('if (seq != pendingInsetSeq[0]) return;')
    expect(source).toContain('decor.getPaddingTop()')
    expect(source).toContain('decor.getPaddingBottom()')
    expect(source).toMatch(/decorTop\s*>=\s*top/)
    expect(source).toMatch(/decorBottom\s*>=\s*bottomInset/)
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
