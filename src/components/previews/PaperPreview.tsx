import { Bars, PreviewSvg, SANS, TitleBar } from './common'

// 事件 1：PDF 阅读器精读论文第 6 页，圈出显存对比表
export function PaperPreview() {
  const rows: Array<[string, string, string, boolean]> = [
    ['全参数微调 (fp16)', '38.2 GB', '100%', false],
    ['LoRA (fp16)', '24.6 GB', '64%', false],
    ['LoRA + 8-bit', '16.1 GB', '42%', false],
    ['LoRA-Quant (4-bit)', '11.0 GB', '29%', true],
  ]
  return (
    <PreviewSvg label="PDF 阅读器：LoRA-Quant 论文第 6 页">
      <rect width="640" height="360" fill="#1A2030" />
      <TitleBar title="LoRA-Quant：低显存大模型微调.pdf — 第 6 / 14 页" bg="#10141F" accent="#60A5FA" />
      <rect y="28" width="76" height="332" fill="#141A28" />
      {[0, 1, 2, 3].map((i) => (
        <g key={i}>
          <rect x="14" y={42 + i * 74} width="48" height="62" rx="2" fill="#F8FAFC" opacity={i === 2 ? 1 : 0.35} />
          <Bars x={20} y={50 + i * 74} widths={[34, 28, 32, 22]} fill="#64748B" opacity={0.6} />
          {i === 2 && <rect x="11" y={39 + i * 74} width="54" height="68" rx="3" fill="none" stroke="#60A5FA" strokeWidth="1.5" />}
        </g>
      ))}
      <rect x="148" y="40" width="344" height="312" rx="2" fill="#F8FAFC" />
      <text x="168" y="66" fontFamily={SANS} fontSize="12" fontWeight="700" fill="#0F172A">
        4.2 显存占用对比实验
      </text>
      <Bars x={168} y={78} widths={[300, 296, 304, 180]} fill="#475569" opacity={0.55} />
      <g transform="translate(168 140)">
        <rect width="304" height="22" fill="#E2E8F0" />
        {['方法', '峰值显存', '相对占比'].map((h, i) => (
          <text key={h} x={8 + i * 118} y="15" fontFamily={SANS} fontSize="10" fontWeight="700" fill="#0F172A">
            {h}
          </text>
        ))}
        {rows.map(([name, mem, ratio, hot], i) => (
          <g key={name} transform={`translate(0 ${22 + i * 24})`}>
            {hot && <rect width="304" height="24" fill="#FDE68A" opacity="0.7" />}
            <rect y="23" width="304" height="1" fill="#CBD5E1" />
            <text x="8" y="16" fontFamily={SANS} fontSize="10" fill="#1E293B">{name}</text>
            <text x="126" y="16" fontFamily={SANS} fontSize="10" fontWeight={hot ? 700 : 400} fill="#1E293B">{mem}</text>
            <text x="244" y="16" fontFamily={SANS} fontSize="10" fill="#1E293B">{ratio}</text>
          </g>
        ))}
        <ellipse cx="152" cy="106" rx="156" ry="17" fill="none" stroke="#F43F5E" strokeWidth="2" strokeDasharray="5 3" />
      </g>
      <Bars x={168} y={278} widths={[304, 290, 300, 120]} fill="#475569" opacity={0.5} />
      <text x="168" y="340" fontFamily={SANS} fontSize="8.5" fill="#64748B">表 3  不同微调方式的峰值显存（batch=8, seq=512）</text>
      <rect x="506" y="40" width="120" height="312" rx="6" fill="#141A28" />
      <text x="518" y="62" fontFamily={SANS} fontSize="10" fontWeight="700" fill="#93C5FD">批注</text>
      <rect x="518" y="72" width="96" height="62" rx="4" fill="#FDE68A" opacity="0.16" />
      <text x="526" y="90" fontFamily={SANS} fontSize="9.5" fill="#FDE68A">12G 显卡够用</text>
      <text x="526" y="106" fontFamily={SANS} fontSize="9.5" fill="#E2E8F0">先按这套配置</text>
      <text x="526" y="122" fontFamily={SANS} fontSize="9.5" fill="#E2E8F0">跑一遍</text>
    </PreviewSvg>
  )
}
