/*! From Uiverse.io by bhaveshxrawat - https://uiverse.io/bhaveshxrawat/dangerous-quail-58
 * MIT License, Copyright (c) bhaveshxrawat (Bhavesh Rawat)
 * From Uiverse.io by adamgiebl - https://uiverse.io/adamgiebl/new-lionfish-4
 * MIT License, Copyright (c) adamgiebl (Adam Giebl) */
import { Activity, ArrowRight, ArrowUpRight, BookOpen, ChartNoAxesColumnIncreasing, ChevronRight, MessageCircle, Moon, Orbit, Star } from 'lucide-react'
import type { MemoryEvent } from '../types'
import { KIND_LABEL } from '../lib/theme'
import { recordingTime, shortTime } from '../lib/time'
import { WorkspaceSkeleton } from './WorkspaceSkeleton'
import { DeskTerrain } from './DeskTerrain'
import './desk-feature-cards.css'

export type DeskPanel = 'detail' | 'recall' | 'attention' | 'settings' | 'demo' | null

export function EventList({ events, mock, onOpen }: { events: MemoryEvent[]; mock: boolean; onOpen: (id: number) => void }) {
  return <ul className="studio-event-list">{events.map(event => <li key={event.event_id}>
    <button onClick={() => onOpen(event.event_id)}>
      <time title={recordingTime(event)}>{event.time}</time>
      <span className="studio-event-name">{mock ? KIND_LABEL[event.kind] : event.window_title || event.app}</span>
      <span className="studio-event-app">{event.app}</span>
      {event.is_starred ? <Star size={15} className="studio-starred" aria-label="已星标" /> : <ChevronRight size={16} />}
    </button>
  </li>)}</ul>
}

interface Props {
  events: MemoryEvent[]; loading: boolean; mock: boolean; sleepDisabled: boolean
  onTimeline: () => void; onGraph: () => void; onPanel: (panel: DeskPanel) => void
  onConsolidate: () => void; onOpenEvent: (id: number) => void
}

function WaveArt({ events }: { events: MemoryEvent[] }) {
  const samples = events.slice(-24)
  const path = Array.from({ length: 241 }, (_, i) => {
    const x = i * 2
    let amplitude = 0
    samples.forEach((sample, index) => {
      const distance = (x - (index + .5) * 480 / samples.length) / 10
      amplitude += sample.memory_strength * Math.exp(-distance * distance)
    })
    return `${i ? 'L' : 'M'}${x} ${(72 - amplitude * 58).toFixed(1)}`
  }).join(' ')
  return <svg className="studio-wave-art" viewBox="0 0 480 100" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="desk-wave-fill" x2="0" y2="1"><stop stopColor="#a38aff" stopOpacity=".65"/><stop offset="1" stopColor="#7064cf" stopOpacity="0"/></linearGradient></defs>
    <path d={path + ' L480 100 H0 Z'} fill="url(#desk-wave-fill)" /><path d={path} fill="none" stroke="#cbbcff" strokeWidth="2" vectorEffect="non-scaling-stroke" />
  </svg>
}

function OrbitArt() {
  return <svg className="studio-orbit-art" viewBox="0 0 290 200" aria-hidden="true">
    <defs><radialGradient id="desk-starlight"><stop stopColor="#f3d193" stopOpacity=".55"/><stop offset="1" stopColor="#e4ae65" stopOpacity="0"/></radialGradient></defs>
    <g fill="none" stroke="#abb2e0" strokeOpacity=".3" transform="rotate(-29 180 110)">
      <ellipse cx="180" cy="110" rx="139" ry="55"/><ellipse cx="180" cy="110" rx="114" ry="83" strokeDasharray="2 6"/>
    </g>
    <path d="M37 155 84 133 144 153 176 77 234 44 M84 133 176 77 246 124 267 95" fill="none" stroke="#d4bed6" strokeOpacity=".48" />
    {[[37,155,2],[84,133,4],[144,153,3],[176,77,7],[234,44,3],[246,124,4],[267,95,2]].map(([x,y,r]) => <g key={x}>
      <circle cx={x} cy={y} r={r*4} fill="url(#desk-starlight)"/>
      <path d={`M${x} ${y-r*1.55}l${r*.53} ${r} ${r} ${r*.55} -${r} ${r*.5} -${r*.53} ${r} -${r*.5} -${r} -${r} -${r*.5} ${r} -${r*.55}Z`} fill="#fbe2b2"/>
    </g>)}
  </svg>
}

export function MemoryDesk({ events, loading, mock, sleepDisabled, onTimeline, onGraph, onPanel, onConsolidate, onOpenEvent }: Props) {
  const first = events[0], last = events[events.length - 1]
  const tools = [
    { label: '记忆召回', description: '用一句话找回片段', icon: MessageCircle, action: () => onPanel('recall'), tone: 'iris' },
    { label: '注意力偏好', description: '查看关注的主题', icon: ChartNoAxesColumnIncreasing, action: () => onPanel('attention'), tone: 'sage' },
    { label: '睡眠巩固', description: '整理本次记忆与待办', icon: Moon, action: onConsolidate, tone: 'amber', disabled: sleepDisabled },
  ]
  return <main className="studio-page studio-home">
    <div className="studio-page-head"><div><h1>记忆工作台</h1>
      {loading ? <WorkspaceSkeleton label="正在读取会话" /> : <p>{mock ? '演示会话' : '本地会话'} <span>·</span> {events.length} 条记忆
        {first && last && <> <span>·</span> {shortTime(first.time)} – {shortTime(last.time)}</>}</p>}</div>
      {mock && <button className="studio-subtle" onClick={() => onPanel('demo')}><BookOpen size={16} />案例导览</button>}
    </div>
    <div className="studio-feature-grid">
      <button className="studio-feature feature-time cc-desk-rotating-card" onClick={onTimeline}>
        <span className="cc-desk-feature-surface" aria-hidden="true"><DeskTerrain /><WaveArt events={events} /></span>
        <span className="studio-feature-icon"><Activity size={22}/></span>
        <span className="studio-feature-name">记忆时间轴</span><span className="studio-feature-caption">沿时间回看工作片段</span>
        <ArrowUpRight className="studio-feature-arrow" size={21}/>
      </button>
      <button className="studio-feature feature-space cc-desk-gradient-card" onClick={onGraph}>
        <span className="cc-desk-feature-surface" aria-hidden="true"><OrbitArt /></span>
        <span className="studio-feature-icon"><Orbit size={22}/></span>
        <span className="studio-feature-name">联想星图</span><span className="studio-feature-caption">探索记忆之间的关联</span>
        <ArrowUpRight className="studio-feature-arrow" size={21}/>
      </button>
    </div>
    <div className="studio-lower-grid">
      <section><div className="studio-section-head"><h2>最近记忆</h2><button className="studio-link" onClick={onTimeline}>查看全部 <ArrowRight size={15}/></button></div>
        <div className="studio-list-surface">{loading ? <WorkspaceSkeleton /> : events.length
          ? <EventList events={events.slice(-3).reverse()} mock={mock} onOpen={onOpenEvent} />
          : <p className="studio-empty">会话中还没有记忆片段。</p>}</div>
      </section>
      <section><div className="studio-section-head"><h2>记忆工具</h2></div>
        <div className="studio-tool-list">{tools.map(({ label, icon: Icon, description, action, tone, disabled }) =>
          <button key={label} className="studio-tool" onClick={action} disabled={disabled}>
            <span className={'studio-tool-icon ' + tone}><Icon size={20}/></span>
            <span><strong>{label}</strong><small>{description}</small></span><ChevronRight size={16}/>
          </button>)}</div>
      </section>
    </div>
  </main>
}
