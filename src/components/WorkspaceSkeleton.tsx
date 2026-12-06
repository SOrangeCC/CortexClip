export function WorkspaceSkeleton({ kind = 'list', label = '正在读取记忆' }: {
  kind?: 'list' | 'plot' | 'report'; label?: string
}) {
  return <div className={'studio-skeleton ' + kind} role="status" aria-busy="true" aria-label={label}>
    <span /><span /><span />
  </div>
}
