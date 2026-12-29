import { cn } from '@/ui/components'
import { haptic } from '@/ui/lib/haptics'

interface ToggleProps {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
  className?: string
}

export function Toggle({ checked, onChange, label, disabled, className }: ToggleProps) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={() => { haptic('light'); onChange(!checked) }}
      className={cn('inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-pri', className)}>
      <span className={cn('relative h-[26px] w-11 rounded-full transition-colors motion-reduce:transition-none', checked ? 'bg-pri' : 'bg-t3/45')}>
        <span className={cn('absolute left-[3px] top-[3px] size-5 rounded-full bg-white shadow-sm transition-transform duration-200 motion-reduce:transition-none',
          checked && 'translate-x-[18px]')} />
      </span>
    </button>
  )
}
