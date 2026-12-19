// Android WebView 的键盘 inset 由原生层处理，jsdom 无法真实触发。这里用源码契约锁定
// v2.5.2-rc18 的回归点：Capacitor 8 SystemBars 已经按 IME 收缩 DecorView / WebView 时，
// MainActivity 必须把 --safe-bottom 与 --safe-ime 都注入为 0；否则 BareLayout 的
// max(--safe-bottom, --safe-ime) 会把键盘高度再扣一次，正文区被压塌。
import { describe, expect, it } from 'vitest'
import source from '../../../../android/app/src/main/java/com/cqdong/aiji/MainActivity.java?raw'

describe('Android IME inset contract', () => {
  it('detects when Capacitor SystemBars already padded DecorView for the IME', () => {
    expect(source).toMatch(/decor\.getPaddingBottom\(\)\s*>=\s*ime/)
    expect(source).toMatch(/imeHandledByViewport\s*=\s*imeVisible\s*&&/)
  })

  it('zeros both CSS bottom insets when the native viewport already handled the IME', () => {
    expect(source).toMatch(/bottomCss\s*=\s*imeHandledByViewport\s*\?\s*0\s*:\s*Math\.round\(bottom\s*\/\s*density\)/)
    expect(source).toMatch(/imeCss\s*=\s*imeHandledByViewport\s*\?\s*0\s*:\s*Math\.round\(ime\s*\/\s*density\)/)
  })

  it('keeps the fallback variables wired into the injected CSS contract', () => {
    expect(source).toContain("setProperty('--safe-bottom','\" + bottomCss + \"px')")
    expect(source).toContain("setProperty('--safe-ime','\" + imeCss + \"px')")
  })
})
