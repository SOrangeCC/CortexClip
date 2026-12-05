import { Bars, BrowserShell, MONO, PreviewSvg, SANS } from './common'

// 事件 4：PyTorch 官方文档「CUDA semantics · Memory management」
export function DocsPreview() {
  return (
    <PreviewSvg label="Edge：PyTorch 官方文档 CUDA semantics 显存管理">
      <rect width="640" height="360" fill="#FFFFFF" />
      <BrowserShell tab="CUDA semantics — PyTorch 2.4" url="pytorch.org/docs/stable/notes/cuda.html" dark={false}>
        <rect y="62" width="640" height="34" fill="#EE4C2C" />
        <text x="20" y="83" fontFamily={SANS} fontSize="12" fontWeight="700" fill="#fff">PyTorch</text>
        {['入门', '文档', '教程', '社区'].map((t, i) => (
          <text key={t} x={110 + i * 56} y="83" fontFamily={SANS} fontSize="10" fill="#FFE4DC">{t}</text>
        ))}
        <rect x="0" y="96" width="150" height="264" fill="#F5F6F8" />
        {['Notes', 'Automatic Mixed Precision', 'CUDA semantics', 'Memory management', 'Distributed Data Parallel', 'Reproducibility'].map((t, i) => (
          <g key={t}>
            {t === 'Memory management' && <rect x="0" y={116 + i * 26 - 14} width="150" height="22" fill="#FCE4DE" />}
            <text x={t === 'Memory management' ? 28 : 16} y={116 + i * 26} fontFamily={SANS} fontSize="9.5" fill={t === 'Memory management' ? '#EE4C2C' : '#475569'} fontWeight={t === 'Memory management' ? 700 : 400}>
              {t}
            </text>
          </g>
        ))}
        <text x="176" y="124" fontFamily={SANS} fontSize="18" fontWeight="700" fill="#0F172A">Memory management</text>
        <Bars x={176} y={140} widths={[420, 410, 300]} fill="#64748B" opacity={0.45} />
        <rect x="176" y="186" width="438" height="62" rx="4" fill="#0F172A" />
        <text x="190" y="206" fontFamily={MONO} fontSize="10" fill="#94A3B8"># 缓解显存碎片</text>
        <text x="190" y="224" fontFamily={MONO} fontSize="10.5" fill="#FBBF24">PYTORCH_CUDA_ALLOC_CONF=</text>
        <text x="350" y="224" fontFamily={MONO} fontSize="10.5" fill="#86EFAC">max_split_size_mb:128</text>
        <rect x="186" y="213" width="276" height="16" rx="3" fill="#FDE68A" opacity="0.22" />
        <Bars x={176} y={266} widths={[430, 396, 420, 230]} fill="#64748B" opacity={0.45} />
        <rect x="176" y="326" width="438" height="22" rx="4" fill="#FEF3C7" />
        <text x="186" y="341" fontFamily={SANS} fontSize="9.5" fill="#92400E">⚠ 缓存分配器会保留已释放的显存块，nvidia-smi 的数值可能高于实际使用量</text>
      </BrowserShell>
    </PreviewSvg>
  )
}
