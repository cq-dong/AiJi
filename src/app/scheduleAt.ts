// Browser and WebView timers use signed 32-bit delays. A one-month reminder
// would otherwise fire immediately. Keep the current handle cancellable.
export function scheduleAt(due: number, callback: () => void): () => void {
  let handle: ReturnType<typeof setTimeout>
  const arm = () => {
    handle = setTimeout(() => {
      if (Date.now() < due) arm()
      else callback()
    }, Math.min(2_147_483_647, Math.max(0, due - Date.now())))
  }
  arm()
  return () => clearTimeout(handle)
}
