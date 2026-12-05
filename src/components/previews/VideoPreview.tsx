import { PreviewSvg, SANS } from './common'

// 事件 5：B 站量化显存优化教程，字幕条里写出核心结论
export function VideoPreview() {
  return (
    <PreviewSvg label="Bilibili：4-bit 量化显存优化实战教程">
      <rect width="640" height="360" fill="#0F1115" />
      <rect width="640" height="48" fill="#17191F" />
      <text x="20" y="30" fontFamily={SANS} fontSize="17" fontWeight="800" fill="#FB7299">bilibili</text>
      {['首页', '番剧', '直播', '科技'].map((t, i) => (
        <text key={t} x={118 + i * 46} y="29" fontFamily={SANS} fontSize="11" fill="#CBD5E1">{t}</text>
      ))}
      <rect x="360" y="14" width="190" height="22" rx="11" fill="#252831" />
      <text x="376" y="29" fontFamily={SANS} fontSize="10" fill="#64748B">搜索 4-bit 量化</text>
      <rect x="20" y="62" width="430" height="242" rx="6" fill="#0A1224" />
      <rect x="20" y="62" width="430" height="242" rx="6" fill="url(#bvg)" />
      <defs>
        <linearGradient id="bvg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#1E3A8A" stopOpacity="0.55" />
          <stop offset="1" stopColor="#7C3AED" stopOpacity="0.4" />
        </linearGradient>
      </defs>
      <text x="40" y="118" fontFamily={SANS} fontSize="26" fontWeight="800" fill="#F8FAFC">4-bit 量化 · 显存优化实战</text>
      <text x="40" y="146" fontFamily={SANS} fontSize="13" fill="#93C5FD">12GB 显卡也能微调 7B 模型</text>
      <g transform="translate(40 168)">
        {[['NF4', 80], ['group=128', 112], ['bs=8', 62]].map(([t, w], i) => (
          <g key={String(t)} transform={`translate(${i * 120} 0)`}>
            <rect width={Number(w)} height="26" rx="13" fill="#22D3EE" opacity="0.18" stroke="#22D3EE" />
            <text x={Number(w) / 2} y="17.5" textAnchor="middle" fontFamily={SANS} fontSize="11.5" fill="#67E8F9">{String(t)}</text>
          </g>
        ))}
      </g>
      <rect x="130" y="238" width="210" height="28" rx="4" fill="#000" opacity="0.62" />
      <text x="235" y="257" textAnchor="middle" fontFamily={SANS} fontSize="12.5" fill="#fff">梯度检查点配合 batch_size 八</text>
      <circle cx="235" cy="183" r="0" fill="#fff" />
      <rect x="20" y="276" width="430" height="28" fill="#000" opacity="0.5" />
      <path d="M32 284l10 6-10 6z" fill="#fff" />
      <rect x="56" y="289" width="320" height="3" rx="1.5" fill="#fff" opacity="0.3" />
      <rect x="56" y="289" width="168" height="3" rx="1.5" fill="#FB7299" />
      <circle cx="224" cy="290.5" r="5" fill="#FB7299" />
      <text x="388" y="294" fontFamily={SANS} fontSize="10" fill="#E2E8F0">02:48 / 07:21</text>
      <text x="20" y="328" fontFamily={SANS} fontSize="13" fontWeight="700" fill="#F1F5F9">【硬核】4-bit 量化显存优化实战 · 参数怎么调</text>
      <text x="20" y="346" fontFamily={SANS} fontSize="10" fill="#94A3B8">▶ 12.8万　💬 1,436　👍 2.1万　⭐ 1.4万</text>
      <rect x="470" y="62" width="150" height="20" fill="none" />
      <text x="470" y="76" fontFamily={SANS} fontSize="11" fontWeight="700" fill="#E2E8F0">接下来播放</text>
      {[0, 1, 2].map((i) => (
        <g key={i} transform={`translate(470 ${88 + i * 76})`}>
          <rect width="76" height="52" rx="4" fill={['#1E3A8A', '#4C1D95', '#134E4A'][i]} opacity="0.75" />
          <text x="86" y="14" fontFamily={SANS} fontSize="9.5" fill="#E2E8F0">{['LoRA 微调全流程', 'bf16 混合精度', 'FlashAttention 原理'][i]}</text>
          <text x="86" y="30" fontFamily={SANS} fontSize="8.5" fill="#64748B">UP · {['码农阿杰', '显存终结者', 'AI 小白兔'][i]}</text>
        </g>
      ))}
    </PreviewSvg>
  )
}
