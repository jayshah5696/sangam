import { useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import type { Document } from '../../api'
import {
  EXPLANATION_TEMPLATES,
  useInteractiveExplanations,
  type ExplanationKind,
  type InteractiveExplanation,
} from '../../interactiveExplanations'
import { HtmlPreview } from '../HtmlPreview'
import { ModalDialog } from '../ui/ModalDialog'
import { InfoTip } from '../ui/InfoTip'

const ALL_EXPLANATION_KINDS: ExplanationKind[] = ['calculator', 'comparison', 'timeline', 'diagram', 'custom']

export function InteractiveExplanationRail({
  document,
  onNavigateSource,
}: {
  document: Document
  onNavigateSource?: (documentId: string, revisionId?: string) => void
}) {
  const navigate = useNavigate()
  const { explanations, addExplanation, updateExplanation, removeExplanation } = useInteractiveExplanations(
    document.document_id,
  )

  const [activeTabMap, setActiveTabMap] = useState<Record<string, 'preview' | 'assumptions' | 'code'>>({})
  const [modalOpen, setModalOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [selectedKind, setSelectedKind] = useState<ExplanationKind>('calculator')
  const [formTitle, setFormTitle] = useState('')
  const [formHtml, setFormHtml] = useState('')
  const [formSourceTitle, setFormSourceTitle] = useState('')
  const [formPassage, setFormPassage] = useState('')

  const getActiveTab = (id: string) => activeTabMap[id] ?? 'preview'
  const setActiveTab = (id: string, tab: 'preview' | 'assumptions' | 'code') => {
    setActiveTabMap((prev) => ({ ...prev, [id]: tab }))
  }

  const handleOpenCreateModal = () => {
    const kind = 'calculator'
    const template = EXPLANATION_TEMPLATES[kind]
    setSelectedKind(kind)
    setFormTitle(template.defaultTitle)
    setFormHtml(template.sampleHtml)
    setFormSourceTitle(document.title)
    setFormPassage('')
    setEditingId(null)
    setModalOpen(true)
  }

  const handleOpenEditModal = (item: InteractiveExplanation) => {
    setEditingId(item.id)
    setSelectedKind(item.kind)
    setFormTitle(item.title)
    setFormHtml(item.htmlContent)
    const firstAssumption = item.assumptions[0]
    setFormSourceTitle(firstAssumption?.sourceTitle ?? document.title)
    setFormPassage(firstAssumption?.passage ?? '')
    setModalOpen(true)
  }

  const handleSaveExplanation = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!formTitle.trim()) return

    const assumptions = formSourceTitle.trim()
      ? [
          {
            sourceDocumentId: document.document_id,
            sourceTitle: formSourceTitle.trim(),
            revisionId: document.current_revision_id,
            passage: formPassage.trim() || undefined,
          },
        ]
      : []

    if (editingId) {
      await updateExplanation(editingId, {
        title: formTitle.trim(),
        htmlContent: formHtml,
        assumptions,
      })
    } else {
      await addExplanation({
        documentId: document.document_id,
        title: formTitle.trim(),
        kind: selectedKind,
        htmlContent: formHtml,
        assumptions,
      })
    }
    setModalOpen(false)
  }

  return (
    <section className="interactive-explanation-rail" aria-label="Interactive explanations">
      <header className="inspector-section-title">
        <h3>Interactive explanations</h3>
        <InfoTip label="About interactive explanations">
          Calculators, comparisons, timelines, and diagrams that you attach to this document.
        </InfoTip>
        <button
          type="button"
          className="quiet-action"
          onClick={handleOpenCreateModal}
          aria-label="Add interactive explanation"
        >
          <Plus size="var(--icon-inline)" /> Add
        </button>
      </header>

      {explanations.length > 0 && (
        <div className="explanation-items-list" role="feed" aria-label="Interactive explanation list">
          {explanations.map((item) => {
            const currentTab = getActiveTab(item.id)
            return (
              <article key={item.id} className="explanation-card" aria-label={item.title}>
                <header className="explanation-card-header">
                  <strong className="explanation-card-title">{item.title}</strong>

                  <div className="explanation-card-actions">
                    <button
                      type="button"
                      className="icon-button-sm"
                      onClick={() => handleOpenEditModal(item)}
                      title="Edit explanation"
                      aria-label="Edit explanation"
                    >
                      <Pencil size="var(--icon-inline)" />
                    </button>
                    <button
                      type="button"
                      className="icon-button-sm"
                      onClick={() => void removeExplanation(item.id)}
                      title="Remove explanation"
                      aria-label="Remove explanation"
                    >
                      <Trash2 size="var(--icon-inline)" />
                    </button>
                  </div>
                </header>

                <div className="explanation-tab-bar" role="tablist" aria-label="Explanation view modes">
                  {(
                    [
                      ['preview', 'Preview'],
                      ['assumptions', 'Sources'],
                      ['code', 'Code'],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="tab"
                      aria-selected={currentTab === value}
                      className={`explanation-tab-btn ${currentTab === value ? 'active' : ''}`}
                      onClick={() => setActiveTab(item.id, value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div>
                  {currentTab === 'preview' && (
                    <div className="explanation-preview-pane">
                      <HtmlPreview content={item.htmlContent} />
                    </div>
                  )}

                  {currentTab === 'assumptions' && (
                    <div className="explanation-assumptions-pane">
                      {item.assumptions.length === 0 ? (
                        <p className="assumptions-empty">No sources added.</p>
                      ) : (
                        <div className="assumptions-list">
                          {item.assumptions.map((assump, index) => (
                            <div key={index} className="assumption-item">
                              <strong>{assump.sourceTitle}</strong>
                              {assump.passage && (
                                <blockquote className="assumption-quote">{assump.passage}</blockquote>
                              )}
                              <button
                                type="button"
                                className="quiet-action"
                                onClick={() => {
                                  if (onNavigateSource) {
                                    onNavigateSource(assump.sourceDocumentId, assump.revisionId)
                                  } else {
                                    void navigate({
                                      to: '/documents/$documentId',
                                      params: { documentId: assump.sourceDocumentId },
                                    })
                                  }
                                }}
                              >
                                Open source
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {currentTab === 'code' && (
                    <div>
                      <pre className="explanation-code-block">
                        <code>{item.htmlContent}</code>
                      </pre>
                    </div>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}

      {modalOpen && (
        <ModalDialog
          onClose={() => setModalOpen(false)}
          title={editingId ? 'Edit interactive explanation' : 'Add interactive explanation'}
          className="explanation-edit-dialog"
        >
          <form className="explanation-modal-form" onSubmit={handleSaveExplanation}>
            <div className="form-group">
              <label htmlFor="exp-title">Title</label>
              <input
                id="exp-title"
                type="text"
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                required
              />
            </div>

            {!editingId && (
              <div className="form-group">
                <label htmlFor="exp-kind">Template</label>
                <select
                  id="exp-kind"
                  value={selectedKind}
                  onChange={(event) => {
                    const kind = ALL_EXPLANATION_KINDS.find((candidate) => candidate === event.target.value)
                    if (!kind) return
                    setSelectedKind(kind)
                    setFormTitle(EXPLANATION_TEMPLATES[kind].defaultTitle)
                    setFormHtml(EXPLANATION_TEMPLATES[kind].sampleHtml)
                  }}
                >
                  {ALL_EXPLANATION_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {`${kind.charAt(0).toUpperCase()}${kind.slice(1)}`}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="form-group">
              <label htmlFor="exp-html">HTML</label>
              <textarea
                id="exp-html"
                rows={10}
                className="code-textarea"
                value={formHtml}
                onChange={(e) => setFormHtml(e.target.value)}
                required
              />
            </div>

            <div className="form-group">
              <label htmlFor="exp-source">Source document</label>
              <input
                id="exp-source"
                type="text"
                value={formSourceTitle}
                onChange={(e) => setFormSourceTitle(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label htmlFor="exp-passage">Passage</label>
              <textarea
                id="exp-passage"
                rows={3}
                value={formPassage}
                onChange={(e) => setFormPassage(e.target.value)}
              />
            </div>

            <div className="dialog-actions">
              <button type="button" className="secondary-action" onClick={() => setModalOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="primary-button">
                {editingId ? 'Save explanation' : 'Add explanation'}
              </button>
            </div>
          </form>
        </ModalDialog>
      )}
    </section>
  )
}
