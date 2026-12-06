/*! From Uiverse.io by gharsh11032000 - https://uiverse.io/gharsh11032000/green-liger-89
 * MIT License, Copyright (c) gharsh11032000 (Harsh Gupta) */
import type { LucideIcon } from 'lucide-react'
import './setting-switch.css'

interface Props {
  label: string
  icon: LucideIcon
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
  title?: string
  describedBy?: string
}

export function SettingSwitch({ label, icon: Icon, checked, disabled, onChange, title, describedBy }: Props) {
  return (
    <label className="cc-setting-switch" title={title}>
      <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
      <span>{label}</span>
      <span className="cc-setting-switch-control">
        <input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-describedby={describedBy}
          onChange={event => onChange(event.currentTarget.checked)} />
        <span className="cc-setting-switch-slider" aria-hidden="true" />
      </span>
    </label>
  )
}
