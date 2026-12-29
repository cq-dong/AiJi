// 仅为真实状态栏留位。Android 由 MainActivity 注入，Web 由 CSS env() 提供。
export function Statusbar() {
  return <div aria-hidden className="shrink-0" style={{ height: 'var(--safe-top, 0px)' }} />
}
