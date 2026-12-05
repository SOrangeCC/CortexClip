import { Moon, Sun } from 'lucide-react'
import type { ThemeMode } from '../lib/theme'

interface Props {
  theme: ThemeMode
  onChange: (mode: ThemeMode) => void
}

const OPTIONS: Array<{ mode: ThemeMode; label: string; Icon: typeof Sun }> = [
  { mode: 'light', label: '浅色', Icon: Sun },
  { mode: 'dark', label: '深色', Icon: Moon },
]

// 外观切换：分段控件，浅色 / 深色
export function ThemeSwitch({ theme, onChange }: Props) {
  return (
    <div className="flex items-center rounded-[9px] bg-fill p-[2px]" role="radiogroup" aria-label="外观">
      {OPTIONS.map(({ mode, label, Icon }) => (
        <button
          key={mode}
          role="radio"
          aria-checked={theme === mode}
          aria-label={label}
          title={label}
          onClick={() => onChange(mode)}
          className={`flex items-center rounded-[7px] px-2.5 py-1 transition-all ${
            theme === mode ? 'bg-thumb text-label shadow-[0_1px_3px_rgba(0,0,0,.2),0_0_0_0.5px_rgba(0,0,0,.08)]' : 'text-label2 hover:text-label'
          }`}
        >
          <Icon size={13} strokeWidth={1.9} />
        </button>
      ))}
    </div>
  )
}
