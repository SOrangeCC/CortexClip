import { PreviewSvg, SANS, TitleBar } from './common'

// 事件 6：桌面空闲（低显著度，波形上的"平坦谷底"）
export function IdlePreview() {
  return (
    <PreviewSvg label="桌面空闲：无前台活动窗口">
      <defs>
        <linearGradient id="idleBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#0B1730" />
          <stop offset="1" stopColor="#1B1440" />
        </linearGradient>
        <radialGradient id="idleGlow" cx="0.7" cy="0.3" r="0.6">
          <stop offset="0" stopColor="#22D3EE" stopOpacity="0.2" />
          <stop offset="1" stopColor="#22D3EE" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="640" height="360" fill="url(#idleBg)" />
      <rect width="640" height="360" fill="url(#idleGlow)" />
      <g opacity="0.55">
        {[['此电脑', 0], ['回收站', 1], ['cortex-finetune', 2], ['论文', 3]].map(([n, i]) => (
          <g key={String(n)} transform={`translate(26 ${22 + Number(i) * 70})`}>
            <rect width="34" height="30" rx="4" fill={Number(i) === 2 ? '#22D3EE' : '#60A5FA'} opacity="0.7" />
            <text x="17" y="46" textAnchor="middle" fontFamily={SANS} fontSize="9" fill="#E2E8F0">{String(n)}</text>
          </g>
        ))}
      </g>
      <text x="320" y="170" textAnchor="middle" fontFamily={SANS} fontSize="44" fontWeight="300" fill="#E2E8F0" opacity="0.85">10:14</text>
      <text x="320" y="196" textAnchor="middle" fontFamily={SANS} fontSize="12" fill="#94A3B8">5月16日 星期六</text>
      <text x="320" y="238" textAnchor="middle" fontFamily={SANS} fontSize="11" fill="#475569">无键鼠输入 · 无语音 · 已持续 90 秒</text>
      <rect y="328" width="640" height="32" fill="#0A1020" opacity="0.88" />
      <rect x="14" y="336" width="16" height="16" rx="3" fill="#22D3EE" opacity="0.8" />
      <rect x="40" y="338" width="12" height="12" rx="2" fill="#475569" />
      <rect x="60" y="338" width="12" height="12" rx="2" fill="#475569" />
      <rect x="80" y="338" width="12" height="12" rx="2" fill="#475569" />
      <text x="580" y="348" textAnchor="middle" fontFamily={SANS} fontSize="10" fill="#94A3B8">10:14</text>
      <TitleBar title="" bg="transparent" />
      <rect width="640" height="28" fill="none" />
    </PreviewSvg>
  )
}

// 事件 7：音乐播放器切歌（低显著度）
export function MusicPreview() {
  const bars = Array.from({ length: 36 }, (_, i) => 6 + Math.abs(Math.sin(i * 0.7)) * 26 + (i % 5) * 2)
  return (
    <PreviewSvg label="网易云音乐：切换到《夜曲》">
      <defs>
        <linearGradient id="musicBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#1B1033" />
          <stop offset="1" stopColor="#0B1226" />
        </linearGradient>
        <linearGradient id="disc" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FBBF24" />
          <stop offset="1" stopColor="#F43F5E" />
        </linearGradient>
      </defs>
      <rect width="640" height="360" fill="url(#musicBg)" />
      <TitleBar title="网易云音乐" bg="#120B24" accent="#FBBF24" />
      <circle cx="180" cy="176" r="96" fill="#05070D" />
      <circle cx="180" cy="176" r="88" fill="none" stroke="#1E293B" strokeWidth="2" />
      <circle cx="180" cy="176" r="64" fill="none" stroke="#1E293B" strokeWidth="1.5" />
      <circle cx="180" cy="176" r="38" fill="url(#disc)" />
      <circle cx="180" cy="176" r="6" fill="#05070D" />
      <path d="M262 74l-34 82" stroke="#CBD5E1" strokeWidth="4" strokeLinecap="round" />
      <circle cx="264" cy="72" r="7" fill="#94A3B8" />
      <text x="340" y="132" fontFamily={SANS} fontSize="24" fontWeight="700" fill="#F8FAFC">夜曲</text>
      <text x="340" y="158" fontFamily={SANS} fontSize="13" fill="#94A3B8">周杰伦 · 十一月的萧邦</text>
      <text x="340" y="186" fontFamily={SANS} fontSize="10.5" fill="#64748B">上一首：晴天</text>
      <g transform="translate(340 216)">
        {bars.map((h, i) => (
          <rect key={i} x={i * 8} y={34 - h} width="5" height={h} rx="2.5" fill="#FBBF24" opacity={0.25 + (i / 36) * 0.6} />
        ))}
      </g>
      <rect x="340" y="268" width="288" height="3" rx="1.5" fill="#fff" opacity="0.2" />
      <rect x="340" y="268" width="62" height="3" rx="1.5" fill="#FBBF24" />
      <text x="340" y="288" fontFamily={SANS} fontSize="9.5" fill="#64748B">00:21</text>
      <text x="596" y="288" fontFamily={SANS} fontSize="9.5" fill="#64748B">03:46</text>
      <g fill="#E2E8F0">
        <path d="M410 306l-10 7 10 7z" />
        <circle cx="448" cy="313" r="14" fill="#FBBF24" />
        <path d="M443 306l11 7-11 7z" fill="#1B1033" />
        <path d="M486 306l10 7-10 7z" />
      </g>
    </PreviewSvg>
  )
}
