import type { ReactNode } from 'react'
import { CMT, ERR, FN, KW, Lines, MONO, NUM, PreviewSvg, SANS, STR, TXT, type Seg } from './common'
import { VsCodeShell } from './VsCodeShell'

const CODE: Seg[][] = [
  [['def ', KW], ['train', FN], ['(cfg):', TXT]],
  [['    model = ', TXT], ['load_model', FN], ['(cfg.name, ', TXT], ['load_in_4bit', TXT], ['=', TXT], ['True', KW], [')', TXT]],
  [['    loader = ', TXT], ['build_loader', FN], ['(batch_size=', TXT], ['32', NUM], [')', TXT]],
  [['    opt = ', TXT], ['AdamW', FN], ['(model.parameters(), lr=', TXT], ['2e-4', NUM], [')', TXT]],
  [['    ', TXT], ['for ', KW], ['step, batch ', TXT], ['in ', KW], ['enumerate', FN], ['(loader):', TXT]],
  [['        loss = model(**batch).loss', TXT]],
  [['        loss.backward()  ', TXT], ['# ← 在此处抛出异常', CMT]],
  [['        opt.step()', TXT]],
]

export const OOM_LINES = (alloc: string, free: string): ReactNode => (
  <g>
    <Lines
      x={0}
      y={0}
      lh={14}
      size={9.5}
      lines={[
        [['Traceback (most recent call last):', ERR]],
        [['  File "train.py", line 86, in train', ERR]],
        [['    loss.backward()', ERR]],
        [['  File "torch/autograd/__init__.py", line 266', ERR]],
        [['torch.cuda.OutOfMemoryError: ', ERR], [`CUDA out of memory.`, '#FDA4AF']],
        [[`Tried to allocate ${alloc} (GPU 0; 12.00 GiB total;`, '#FDA4AF']],
        [[`${free} free; 10.84 GiB reserved by PyTorch)`, '#FDA4AF']],
        [['Set max_split_size_mb to avoid fragmentation.', CMT]],
      ]}
    />
  </g>
)

// 事件 2：VS Code 运行 train.py，首次红色 CUDA OOM Traceback
export function TracebackPreview() {
  return (
    <PreviewSvg label="VS Code：train.py 触发红色 CUDA OOM Traceback">
      <VsCodeShell
        title="train.py — cortex-finetune — Visual Studio Code"
        tabs={['train.py', 'config.yaml']}
        active="train.py"
        code={CODE}
        highlight={[6]}
        panelTitle="终端"
        panelAccent="#F43F5E"
        panel={OOM_LINES('2.31 GiB', '412.00 MiB')}
        status="⛔ 1 个错误　▶ python train.py"
        statusColor="#F43F5E"
      />
      <rect x="156" y="163" width="84" height="16" rx="3" fill="#F43F5E" opacity="0.95" />
      <text x="164" y="174.5" fontFamily={SANS} fontSize="9.5" fontWeight="700" fill="#fff">
        OutOfMemory
      </text>
      <text x="500" y="262" fontFamily={MONO} fontSize="9" fill={STR} opacity="0">
        .
      </text>
    </PreviewSvg>
  )
}
