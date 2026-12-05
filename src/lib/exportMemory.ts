import type { MemoryEvent } from '../types'
import { mmss, recordingTime, secToTime, timeToSec } from './time'
import { KIND_LABEL } from './theme'

export interface ExportFile {
  name: string
  kind: 'mp4' | 'srt' | 'md'
  size: string
  note: string
}

const srtStamp = (sec: number): string => `${secToTime(sec)},000`

export function buildSrt(e: MemoryEvent): string {
  return e.asr
    .map((line, i) => {
      const next = e.asr[i + 1]?.t ?? e.duration
      return `${i + 1}\n${srtStamp(line.t)} --> ${srtStamp(Math.max(line.t + 1, next - 1))}\n${line.text}\n`
    })
    .join('\n')
}

export function buildMarkdown(e: MemoryEvent): string {
  return [
    `# 记忆回顾 · ${KIND_LABEL[e.kind]}`,
    '',
    `- 时间：${e.recorded_at === undefined ? '2026-05-16 ' : ''}${recordingTime(e)}`,
    `- 应用：${e.app}`,
    `- 窗口：${e.window_title}`,
    `- 片段时长：${mmss(e.duration)}`,
    `- 突触状态：${e.is_starred ? '已星标巩固（长期记忆）' : '未巩固（随时间衰减）'}`,
    '',
    '## 情景摘要（VLM）',
    e.summary,
    '',
    '## 关键词',
    e.keywords.map((k) => `\`${k}\``).join(' '),
    '',
    '## 显著度拆解',
    `- 画面突变度：${Math.round(e.breakdown.visual * 100)}%`,
    `- 语音密度：${Math.round(e.breakdown.speech * 100)}%`,
    `- 语义重要度：${Math.round(e.breakdown.semantic * 100)}%`,
    '',
    '## 语音转写（ASR）',
    ...e.asr.map((a) => `- [${mmss(a.t)}] ${a.text}`),
    '',
    '---',
    '由 CortexClip 在本地端侧生成，数据未上传云端。',
    '',
  ].join('\n')
}

export function listExportFiles(e: MemoryEvent): ExportFile[] {
  const base = `cortexclip_${e.time.replace(/:/g, '')}_${e.event_id}`
  const kb = (n: number) => `${n.toFixed(1)} KB`
  return [
    { name: `${base}.mp4`, kind: 'mp4', size: `${(e.duration * 0.18).toFixed(1)} MB`, note: `H.264 · ${mmss(e.duration)} · 已烧录关键帧` },
    { name: `${base}.srt`, kind: 'srt', size: kb(buildSrt(e).length / 600 + 0.4), note: `${e.asr.length} 条字幕` },
    { name: `${base}.md`, kind: 'md', size: kb(buildMarkdown(e).length / 500 + 0.6), note: '情景摘要 + 转写 + 显著度' },
  ]
}

export function downloadText(filename: string, content: string, mime = 'text/markdown;charset=utf-8'): void {
  const blob = new Blob(['﻿', content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const minutesFromEnd = (events: MemoryEvent[], minutes: number): MemoryEvent[] => {
  if (!events.length) return []
  const end = Math.max(...events.map((e) => timeToSec(e.time)))
  return events.filter((e) => end - timeToSec(e.time) <= minutes * 60)
}
