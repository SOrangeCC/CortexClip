import { Bars, BrowserShell, PreviewSvg, SANS } from './common'

// 事件 3：Edge 打开 GitHub Issue #4127「CUDA OOM 讨论」
export function IssuePreview() {
  return (
    <PreviewSvg label="Edge：GitHub Issue #4127 CUDA OOM 讨论页">
      <rect width="640" height="360" fill="#0D1117" />
      <BrowserShell tab="CUDA out of memory · Issue #4127" url="github.com/cortex-lab/finetune/issues/4127">
        <rect y="62" width="640" height="34" fill="#161B22" />
        <text x="20" y="83" fontFamily={SANS} fontSize="11" fill="#58A6FF">cortex-lab / finetune</text>
        {['Code', 'Issues 128', 'Pull requests', 'Actions'].map((t, i) => (
          <text key={t} x={170 + i * 78} y="83" fontFamily={SANS} fontSize="10" fill={i === 1 ? '#F0F6FC' : '#8B949E'} fontWeight={i === 1 ? 700 : 400}>
            {t}
          </text>
        ))}
        <rect x="170" y="94" width="62" height="2" fill="#F78166" />
        <text x="20" y="122" fontFamily={SANS} fontSize="15" fontWeight="700" fill="#F0F6FC">
          CUDA out of memory when fine-tuning on 12GB GPU
        </text>
        <text x="470" y="122" fontFamily={SANS} fontSize="15" fill="#8B949E">#4127</text>
        <rect x="20" y="132" width="52" height="18" rx="9" fill="#238636" />
        <text x="30" y="145" fontFamily={SANS} fontSize="10" fontWeight="700" fill="#fff">● Open</text>
        <text x="82" y="145" fontFamily={SANS} fontSize="10" fill="#8B949E">lin-wei 于 3 天前提出 · 23 条评论</text>
        <rect x="20" y="160" width="420" height="82" rx="6" fill="#0D1117" stroke="#30363D" />
        <rect x="20" y="160" width="420" height="22" rx="6" fill="#161B22" />
        <text x="30" y="175" fontFamily={SANS} fontSize="10" fill="#8B949E">lin-wei 评论</text>
        <Bars x={32} y={192} widths={[388, 360, 320, 200]} fill="#8B949E" opacity={0.45} />
        <rect x="20" y="252" width="420" height="96" rx="6" fill="#0D1117" stroke="#3FB950" strokeWidth="1.5" />
        <rect x="20" y="252" width="420" height="22" rx="6" fill="#12261E" />
        <text x="30" y="267" fontFamily={SANS} fontSize="10" fill="#3FB950" fontWeight="700">✔ 已采纳的解决方案 · 👍 87</text>
        <text x="32" y="292" fontFamily={SANS} fontSize="10.5" fill="#C9D1D9">1. 将 batch_size 降至 8，配合梯度累积保持等效批量</text>
        <text x="32" y="309" fontFamily={SANS} fontSize="10.5" fill="#C9D1D9">2. 开启 gradient_checkpointing 节省约 30% 激活显存</text>
        <text x="32" y="326" fontFamily={SANS} fontSize="10.5" fill="#C9D1D9">3. 设置 PYTORCH_CUDA_ALLOC_CONF=max_split_size_mb:128</text>
        <rect x="462" y="160" width="160" height="188" rx="6" fill="#161B22" />
        <text x="474" y="182" fontFamily={SANS} fontSize="10" fontWeight="700" fill="#F0F6FC">标签</text>
        {[['bug', '#DA3633', 474], ['CUDA', '#1F6FEB', 506], ['memory', '#8957E5', 556]].map(([t, c, x]) => (
          <g key={String(t)}>
            <rect x={Number(x)} y="192" width={String(t).length * 7 + 12} height="16" rx="8" fill={String(c)} opacity="0.85" />
            <text x={Number(x) + 6} y="203.5" fontFamily={SANS} fontSize="9" fill="#fff">{String(t)}</text>
          </g>
        ))}
        <text x="474" y="232" fontFamily={SANS} fontSize="10" fontWeight="700" fill="#F0F6FC">参与者</text>
        {[0, 1, 2, 3].map((i) => (
          <circle key={i} cx={482 + i * 22} cy="250" r="8" fill={['#58A6FF', '#F78166', '#A371F7', '#3FB950'][i]} opacity="0.8" />
        ))}
      </BrowserShell>
    </PreviewSvg>
  )
}
