/*! From Uiverse.io by adamgiebl - https://uiverse.io/adamgiebl/new-lionfish-4
 * MIT License, Copyright (c) adamgiebl (Adam Giebl) */
import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, GitMerge, X } from 'lucide-react'
import type { GraphRelation } from '../../lib/graphRelation'
import './solid-star.css'
import './relation-card.css'

interface Props {
  relation: GraphRelation
  onJump: (id: number) => void
  onClose: () => void
}

export function RelationCard({ relation, onJump, onClose }: Props) {
  const { first, second, questions } = relation
  const [question, setQuestion] = useState(0)
  const closeButton = useRef<HTMLButtonElement>(null)
  const answerBody = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setQuestion(0)
    if (answerBody.current) answerBody.current.scrollTop = 0
    // Let the measured callout become visible before moving keyboard focus.
    const frame = requestAnimationFrame(() => closeButton.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [first.event_id, second.event_id])

  return (
    <section className="cc-sky-card cc-relation-card" aria-label="关系线追问"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}>
      <div className="cc-node-card-inner">
        <header className="cc-node-card-header cc-relation-header">
          <span><GitMerge size={15} aria-hidden="true" />关系线追问</span>
          <small>{relation.title}</small>
          <button ref={closeButton} type="button" onClick={onClose} aria-label="关闭关系卡" title="关闭关系卡">
            <X size={15} aria-hidden="true" />
          </button>
        </header>
        <div ref={answerBody} className="cc-relation-body">
          <div className="cc-relation-questions" role="group" aria-label="追问这条关系">
            {questions.map(({ label }, i) => (
              <button key={label} type="button" aria-pressed={question === i} onClick={() => setQuestion(i)}>
                {label}
              </button>
            ))}
          </div>
          <p className="cc-relation-answer" aria-live="polite" aria-atomic="true">{questions[question].answer}</p>
          {question === 0 && relation.sharedKeywords.length > 0 && (
            <div className="cc-relation-terms">
              <span>共同关键词</span>
              {relation.sharedKeywords.map(word => <span key={word}>{word}</span>)}
            </div>
          )}
        </div>
        <footer className="cc-relation-sources" aria-label="在时间轴查看关联记录">
          {[first, second].map(event => {
            const title = event.window_title || event.app
            const action = `在时间轴查看 ${event.time} · ${title}`
            return (
              <button type="button" key={event.event_id} title={action} aria-label={action} onClick={() => onJump(event.event_id)}>
                <i aria-hidden="true" /><time>{event.time}</time>
                <span>{title}</span><ArrowUpRight size={13} aria-hidden="true" />
              </button>
            )
          })}
        </footer>
      </div>
    </section>
  )
}
