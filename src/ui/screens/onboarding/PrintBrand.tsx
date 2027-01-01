// 封面和登录页共用的书名与印记，字号跟随各自的画幅。
export function PrintBrand({ glyph, compact = false }: { glyph: string; compact?: boolean }) {
  return (
    <div className={`font-print flex items-center gap-[0.24em] leading-none text-ink ${
      compact ? 'text-[clamp(32px,9vw,40px)]' : 'text-[clamp(44px,14vw,60px)]'
    }`}>
      <img src="/favicon.svg" alt={glyph} className="size-[1.06em]" />
      <h1>AiJi</h1>
    </div>
  )
}
