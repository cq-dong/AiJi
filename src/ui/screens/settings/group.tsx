import { useId, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'

export function SettingsGroup({ label, footer, children }: {
  label: string
  footer?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="pref-section">
      <h2>{label}</h2>
      <div className="pref-paper">{children}</div>
      {footer && <div className="pref-caption" role="status">{footer}</div>}
    </section>
  )
}

export function RowIcon({ children }: { children: ReactNode }) {
  return <span aria-hidden className="pref-symbol">{children}</span>
}

export function RowDivider() {
  return <div aria-hidden className="pref-hairline" />
}

type RowProps = {
  icon: ReactNode
  label: ReactNode
  help?: ReactNode
  value?: ReactNode
  onClick?: () => void
  right?: ReactNode
  disabled?: boolean
  danger?: boolean
}

function RowBody({ icon, label, help, value, right, onClick }: RowProps) {
  return (
    <>
      <RowIcon>{icon}</RowIcon>
      <span className="pref-label">
        <span>{label}</span>
        {help && <span className="pref-help">{help}</span>}
      </span>
      {value != null && <span className="pref-value">{value}</span>}
      {right ?? (onClick && <ChevronRight aria-hidden className="pref-arrow" />)}
    </>
  )
}

export function SettingsRow(props: RowProps) {
  const { onClick, disabled, danger } = props
  const cls = 'pref-row' + (danger ? ' is-danger' : '')
  return onClick && !props.right ? (
    <button type="button" onClick={onClick} disabled={disabled} className={cls}>
      <RowBody {...props} />
    </button>
  ) : (
    <div className={cls} aria-disabled={disabled || undefined}><RowBody {...props} /></div>
  )
}

// The expandable content stays in document flow so returning from a model form
// preserves both the open section and the user's position on the settings page.
export function PreferenceDetails({ children, ...props }: Pick<RowProps, 'icon' | 'label' | 'help' | 'value'> & { children: ReactNode }) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  return (
    <div className="pref-details">
      <button type="button" aria-controls={id} aria-expanded={expanded} className="pref-row"
        onClick={() => setExpanded(open => !open)}>
        <RowBody {...props} right={<ChevronDown aria-hidden className="pref-arrow" />} />
      </button>
      <div id={id} hidden={!expanded} className="pref-nested">{expanded && children}</div>
    </div>
  )
}
