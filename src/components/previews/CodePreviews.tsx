import { CMT, ERR, FN, KW, Lines, NUM, OK, PreviewSvg, STR, TXT, type Seg } from './common'
import { VsCodeShell } from './VsCodeShell'
import { OOM_LINES } from './TracebackPreview'

const NOTE = '#10B981'

const CONFIG: Seg[][] = [
  [['model:', FN]],
  [['  name: ', TXT], ['"qwen-7b-chat"', STR]],
  [['  load_in_4bit: ', TXT], ['true', KW]],
  [['train:', FN]],
  [['  batch_size: ', TXT], ['32', ERR], ['  → ', CMT], ['8', OK], ['  # 显存不足', NOTE]],
  [['  grad_accum_steps: ', TXT], ['4', NUM]],
  [['  gradient_checkpointing: ', TXT], ['true', KW]],
  [['  lr: ', TXT], ['2.0e-4', NUM]],
]

const SCALE: Seg[][] = [
  [['def ', KW], ['build_transform', FN], ['(cfg):', TXT]],
  [['    # 图像缩放：分辨率越高，激活显存越大', CMT]],
  [['    size = cfg.', TXT], ['image_size', FN], ['   ', TXT], ['# 448 → 896', CMT]],
  [['    return ', KW], ['Compose', FN], ['([', TXT]],
  [['        ', TXT], ['Resize', FN], ['((size, size)),', TXT]],
  [['        ', TXT], ['Normalize', FN], ['(mean=MEAN, std=STD),', TXT]],
  [['    ])', TXT]],
  [['IMAGE_SIZE = ', TXT], ['896', NUM]],
]

// 事件 8：config.yaml 把 batch_size 由 32 改为 8
export function EditPreview() {
  return (
    <PreviewSvg label="VS Code：config.yaml 修改 batch_size">
      <VsCodeShell
        title="config.yaml — cortex-finetune — Visual Studio Code"
        tabs={['train.py', 'config.yaml']}
        active="config.yaml"
        code={CONFIG}
        highlight={[4]}
        panelTitle="问题"
        panelAccent="#22D3EE"
        panel={
          <Lines
            x={0}
            y={0}
            lh={15}
            size={9.5}
            lines={[
              [['已保存 config.yaml', OK]],
              [['变更：batch_size 32 → 8，新增 gradient_checkpointing', TXT]],
              [['提示：有效批量 = 8 × 4 = 32，与原配置一致', CMT]],
            ]}
          />
        }
        status="✓ 0 个问题　已保存"
        statusColor="#22D3EE"
      />
    </PreviewSvg>
  )
}

// 事件 9：preprocess.py 把图像缩放参数调大
export function ScalePreview() {
  return (
    <PreviewSvg label="VS Code：preprocess.py 调整图像缩放参数">
      <VsCodeShell
        title="preprocess.py — cortex-finetune — Visual Studio Code"
        tabs={['preprocess.py', 'train.py']}
        active="preprocess.py"
        code={SCALE}
        highlight={[2, 7]}
        panelTitle="终端"
        panelAccent="#22D3EE"
        panel={
          <Lines
            x={0}
            y={0}
            lh={15}
            size={9.5}
            lines={[
              [['$ git diff preprocess.py', CMT]],
              [['-IMAGE_SIZE = 448', ERR]],
              [['+IMAGE_SIZE = 896', OK]],
              [['$ python train.py --config config.yaml', TXT]],
            ]}
          />
        }
        status="● 未保存的更改　preprocess.py"
        statusColor="#FBBF24"
      />
    </PreviewSvg>
  )
}

// 事件 10：再次触发同类 CUDA OOM
export function Traceback2Preview() {
  return (
    <PreviewSvg label="VS Code：再次触发 CUDA OOM Traceback">
      <VsCodeShell
        title="train.py — cortex-finetune — Visual Studio Code"
        tabs={['train.py', 'preprocess.py']}
        active="train.py"
        code={[
          [['loader = ', TXT], ['build_loader', FN], ['(batch_size=', TXT], ['8', NUM], [')', TXT]],
          [['tfm = ', TXT], ['build_transform', FN], ['(cfg)  ', TXT], ['# image_size=896', CMT]],
          [['for ', KW], ['batch ', TXT], ['in ', KW], ['loader:', TXT]],
          [['    out = model(**batch)', TXT]],
          [['    out.loss.backward()  ', TXT], ['# ← 再次 OOM', ERR]],
          [['    opt.step()', TXT]],
        ]}
        highlight={[4]}
        panelTitle="终端"
        panelAccent="#F43F5E"
        panel={OOM_LINES('1.84 GiB', '506.00 MiB')}
        status="⛔ 1 个错误　▶ python train.py"
        statusColor="#F43F5E"
      />
      <rect x="520" y="62" width="112" height="22" rx="11" fill="#A78BFA" opacity="0.92" />
      <text x="576" y="77" textAnchor="middle" fontFamily="Inter,'Microsoft YaHei',sans-serif" fontSize="10" fontWeight="700" fill="#1E1B4B">既视感 · 89%</text>
    </PreviewSvg>
  )
}
