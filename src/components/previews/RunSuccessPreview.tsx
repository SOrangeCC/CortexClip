import { CMT, ERR, FN, KW, Lines, NUM, OK, PreviewSvg, STR, TXT, type Seg } from './common'
import { VsCodeShell } from './VsCodeShell'

const CODE: Seg[][] = [
  [['# 参照 Issue #4127 的修复方案', CMT]],
  [['os.environ[', TXT], ['"PYTORCH_CUDA_ALLOC_CONF"', STR], ['] = ', TXT], ['"max_split_size_mb:128"', STR]],
  [['IMAGE_SIZE = ', TXT], ['448', NUM], ['   ', TXT], ['# 896 → 448', CMT]],
  [['def ', KW], ['main', FN], ['():', TXT]],
  [['    cfg = ', TXT], ['load_config', FN], ['(', TXT], ['"config.yaml"', STR], [')', TXT]],
  [['    ', TXT], ['train', FN], ['(cfg)', TXT]],
]

const LOSS = [2.31, 2.08, 1.86, 1.64, 1.47, 1.31, 1.2, 1.12]

// 事件 11：按旧方案修复后重新运行，显存稳定、loss 平稳下降
export function RunPreview() {
  return (
    <PreviewSvg label="VS Code：修复后重新运行训练，loss 下降">
      <VsCodeShell
        title="终端 — python train.py — Visual Studio Code"
        tabs={['train.py', 'config.yaml']}
        active="train.py"
        code={CODE}
        highlight={[2]}
        panelTitle="终端"
        panelAccent="#22D3EE"
        panel={
          <g>
            <Lines
              x={0}
              y={0}
              lh={14}
              size={9.5}
              lines={[
                [['$ python train.py --config config.yaml', TXT]],
                [['[显存] 峰值 8.9 GB / 12.0 GB', OK]],
                [['step  100  loss ', TXT], ['2.311', NUM]],
                [['step  300  loss ', TXT], ['1.864', NUM]],
                [['step  600  loss ', TXT], ['1.312', NUM]],
                [['step 1000  loss ', TXT], ['1.118', NUM], ['  ✔ 稳定', OK]],
              ]}
            />
            <g transform="translate(300 -2)">
              <rect width="170" height="86" rx="4" fill="#0F172A" stroke="#1E293B" />
              <polyline
                fill="none"
                stroke="#22D3EE"
                strokeWidth="1.8"
                points={LOSS.map((v, i) => `${10 + i * 21},${12 + (2.4 - v) * -26 + 52}`).join(' ')}
              />
              <text x="10" y="80" fontFamily="Inter,'Microsoft YaHei',sans-serif" fontSize="8.5" fill={CMT}>loss ↓ 平稳下降</text>
            </g>
          </g>
        }
        status="▶ 训练中　显存 8.9GB"
        statusColor="#22D3EE"
      />
      <text x="470" y="62" fontFamily="'JetBrains Mono',Consolas,monospace" fontSize="9" fill={ERR} opacity="0">.</text>
    </PreviewSvg>
  )
}

// 事件 12：pytest 全部通过，绿色 190 passed
export function SuccessPreview() {
  const dots = Array.from({ length: 6 }, (_, r) => '.'.repeat(30 + (r % 3)))
  return (
    <PreviewSvg label="终端：pytest 输出绿色 190 passed">
      <rect width="640" height="360" fill="#0B1220" />
      <rect width="640" height="28" fill="#0A0F1C" />
      <rect x="10" y="8" width="12" height="12" rx="3" fill="#10B981" />
      <text x="30" y="18.5" fontFamily="Inter,'Microsoft YaHei',sans-serif" fontSize="10.5" fill="#94A3B8">pytest — cortex-finetune — Windows 终端</text>
      <Lines
        x={20}
        y={56}
        lh={17}
        size={11}
        lines={[
          [['PS C:\\cortex-finetune> ', '#22D3EE'], ['pytest -q', TXT]],
          [['============== test session starts ==============', CMT]],
          [['platform win32 -- Python 3.11.9, pytest-8.2.0', CMT]],
          [['collected 190 items', TXT]],
          [['', TXT]],
          ...dots.map((d): Seg[] => [[`tests/test_${['data', 'model', 'train', 'loss', 'cfg', 'io'][dots.indexOf(d) % 6]}.py `, TXT], [d, OK]]),
        ]}
      />
      <rect x="20" y="226" width="600" height="46" rx="4" fill="#10B981" opacity="0.14" />
      <rect x="20" y="226" width="3" height="46" fill="#10B981" />
      <text x="40" y="258" fontFamily="'JetBrains Mono',Consolas,monospace" fontSize="23" fontWeight="700" fill="#34D399">
        ======== 190 passed in 42.7s ========
      </text>
      <Lines
        x={20}
        y={298}
        lh={16}
        size={10.5}
        lines={[
          [['覆盖率 91%　无失败　无跳过　无警告', STR]],
          [['PS C:\\cortex-finetune> ', '#22D3EE'], ['█', TXT]],
        ]}
      />
      <text x="560" y="344" fontFamily="Inter,'Microsoft YaHei',sans-serif" fontSize="30" fill="#10B981" opacity="0.9">✔</text>
      <text x="0" y="0" fontFamily="monospace" fontSize="1" fill={KW} opacity="0">.</text>
    </PreviewSvg>
  )
}
