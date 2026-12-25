import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError, api, type Document } from './api'
import { IndexedDbDraftStorage, type DraftRecord, type DraftStorage } from './browserState/draftStorage'
import { adoptDocumentInCache } from './documentCache'
import type { EditorSelection, EditorViewState } from './components/MarkdownEditor'
import type { AnnotationDraft } from './components/pdfResearchTypes'
import { evidenceCitationForType, type EvidenceReference } from './evidenceCitation'

export type { DraftStorage } from './browserState/draftStorage'

export type EditorMode = 'edit' | 'split' | 'preview'
export type SaveState = 'saved' | 'dirty' | 'saving' | 'conflict' | 'failed' | 'offline'
export type DraftPersistenceState = 'idle' | 'pending' | 'persisted' | 'failed'
export type DraftPersistenceOperation = 'read' | 'write' | 'delete'

export type PdfViewState = {
  pageNumber: number
  scale: number
  zoomMode: 'fit-width' | 'custom'
  scrollTop: number
}

export type DocumentSession = {
  content?: string
  baseRevisionId?: string
  mode: EditorMode
  focusOnOpen?: boolean
  saveState: SaveState
  draftPersistenceState: DraftPersistenceState
  draftPersistenceOperation?: DraftPersistenceOperation
  draftPersistenceError?: string
  /** The pending browser draft operation follows one that failed. */
  draftRetrying?: boolean
  /** A save of the local draft on top of the conflicting server head has not settled yet. */
  conflictRetrying?: boolean
  selection: EditorSelection
  viewState?: EditorViewState
  compareFrom?: string
  compareTo?: string
  pdfState?: PdfViewState
  pdfAnnotationQuery?: string
  pdfSelectedAnnotationId?: string | null
  pdfDraft?: AnnotationDraft | null
}

/** One write that the server has not answered yet. */
type InFlightSave = {
  baseRevisionId: string
  submittedContent: string
  /** A head written after this save's base was adopted, so this save's response is not the newest head. */
  superseded: boolean
}

type SessionRuntime = {
  document: Document
  savedContent: string
  saveTimer?: number
  persistTimer?: number
  persistenceGeneration: number
  inFlight?: InFlightSave
}

type PendingInsertion = { text: string; timer: number; resolve: (inserted: boolean) => void }

type StoreOptions = {
  storage: DraftStorage
  /** Write `content` (and optionally a new title) on top of `document.current_revision_id`. */
  saveDocument: (document: Document, content: string, title?: string) => Promise<Document>
  /** Called with every server head the store adopts, so caches can follow it. */
  onServerDocument?: (document: Document) => void
  isOnline?: () => boolean
  saveDelay?: number
  persistDelay?: number
  /** How long an insertion waits for the destination editor to mount before it reports failure. */
  insertionTimeout?: number
  getDefaultMode?: () => EditorMode
  onWritingIntent?: () => void
}

const initialSelection: EditorSelection = { line: 1, column: 1, selectedCharacters: 0 }

/** The save state that follows from the content, the last saved content, connectivity, and any open write. */
export function deriveSaveState(
  content: string | undefined,
  savedContent: string,
  previous: SaveState,
  online: boolean,
  inFlight = false,
): SaveState {
  if (inFlight) return 'saving'
  if (content === savedContent) return 'saved'
  if (previous === 'conflict') return 'conflict'
  return online ? 'dirty' : 'offline'
}

/** The save state after the server refused or never answered a write. `failed` waits for an explicit retry. */
export function saveStateAfterFailure(
  content: string | undefined,
  savedContent: string,
  failure: 'conflict' | 'superseded-conflict' | 'error',
  online: boolean,
): SaveState {
  if (failure === 'conflict') return 'conflict'
  if (content === savedContent) return 'saved'
  if (failure === 'superseded-conflict') return 'conflict'
  return online ? 'failed' : 'offline'
}

/**
 * The one browser-side writer of document content and titles.
 *
 * Each open document has a base revision that only this store advances. Saves
 * and renames are serialized per document, so no write is ever sent on top of a
 * revision another in-flight write is about to replace.
 */
export class DocumentSessionStore {
  private readonly sessions = new Map<string, DocumentSession>()
  private readonly runtimes = new Map<string, SessionRuntime>()
  private readonly listeners = new Map<string, Set<() => void>>()
  private readonly editorHandles = new Map<
    string,
    {
      focus: () => void
      scrollToLine?: (line: number) => void
      insertText?: (text: string, expectedContent?: string) => boolean
    }
  >()
  private readonly pendingInsertions = new Map<string, PendingInsertion>()
  private readonly initializing = new Map<string, Promise<void>>()
  private online = true

  constructor(private readonly options: StoreOptions) {
    this.online = options.isOnline?.() ?? true
  }

  setDefaultMode = (getDefaultMode: () => EditorMode) => {
    this.options.getDefaultMode = getDefaultMode
  }

  registerEditor = (
    documentId: string,
    focus: () => void,
    scrollToLine?: (line: number) => void,
    insertText?: (text: string, expectedContent?: string) => boolean,
  ) => {
    this.editorHandles.set(documentId, { focus, scrollToLine, insertText })
    this.settleInsertion(documentId, (text) => this.insertText(documentId, text))
    return () => {
      if (this.editorHandles.get(documentId)?.focus === focus) this.editorHandles.delete(documentId)
    }
  }

  focusEditor = (documentId: string) => {
    this.editorHandles.get(documentId)?.focus()
  }

  openForWriting = (document: Document) => {
    this.options.onWritingIntent?.()
    this.updateSession(document.document_id, {
      mode: 'edit',
      focusOnOpen: true,
      viewState:
        document.content_type === 'text/markdown'
          ? { anchor: document.content.length, head: document.content.length, scrollTop: 0 }
          : undefined,
    })
  }

  scrollToLine = (documentId: string, line: number) => {
    const handle = this.editorHandles.get(documentId)
    handle?.scrollToLine?.(line)
    handle?.focus()
  }

  insertText = (documentId: string, text: string): boolean => {
    const handle = this.editorHandles.get(documentId)
    if (this.runtimes.has(documentId) && handle?.insertText?.(text, this.getSession(documentId).content)) {
      handle.focus()
      return true
    }
    return false
  }

  insertIntoDocument = async (documentId: string, text: string): Promise<boolean> =>
    this.insertIntoLoadedDocument(await api.getDocument(documentId), text)

  insertEvidence = async (documentId: string, reference: EvidenceReference): Promise<boolean> => {
    const document = await api.getDocument(documentId)
    return this.insertIntoLoadedDocument(document, evidenceCitationForType(reference, document.content_type))
  }

  private async insertIntoLoadedDocument(document: Document, text: string): Promise<boolean> {
    const documentId = document.document_id
    if (document.content_type === 'application/pdf') throw new Error('Choose a writable destination draft.')
    await this.initializeDocument(document)
    const session = this.getSession(documentId)
    if (session.draftPersistenceState === 'failed')
      throw new Error('Recover the destination draft before inserting evidence.')
    if (session.saveState === 'conflict')
      throw new Error('Resolve the destination conflict before inserting evidence.')
    this.updateSession(documentId, { mode: 'edit', focusOnOpen: true })
    this.options.onWritingIntent?.()
    if (this.insertText(documentId, text)) return true
    this.settleInsertion(documentId, () => false)
    return new Promise((resolve) => {
      const timer = window.setTimeout(
        () => this.settleInsertion(documentId, () => false),
        this.options.insertionTimeout ?? 15_000,
      )
      this.pendingInsertions.set(documentId, { text, timer, resolve })
    })
  }

  private settleInsertion(documentId: string, insert: (text: string) => boolean) {
    const pending = this.pendingInsertions.get(documentId)
    if (!pending) return
    this.pendingInsertions.delete(documentId)
    window.clearTimeout(pending.timer)
    pending.resolve(insert(pending.text))
  }

  flushSnapshot = async (documentId: string, snapshot: string): Promise<Document> => {
    const runtime = this.runtimes.get(documentId)
    if (!runtime) throw new Error('Source is not loaded.')
    await this.whenIdle(runtime, documentId)
    if (runtime.savedContent === snapshot) return runtime.document
    if (this.getSession(documentId).content !== snapshot)
      throw new Error('The source changed after selection. Select the passage again.')
    await this.save(documentId)
    if (runtime.savedContent !== snapshot)
      throw new Error('Save the source successfully before keeping evidence.')
    return runtime.document
  }

  /**
   * Rename a document, saving its current editor content in the same revision.
   * Waits for an in-flight autosave so the rename builds on that save's revision.
   * A document in conflict keeps its conflict: the person resolves it before renaming.
   */
  rename = async (documentId: string, title: string): Promise<Document> => {
    if (!this.runtimes.has(documentId)) await this.initializeDocument(await api.getDocument(documentId))
    const runtime = this.runtimes.get(documentId)
    if (!runtime) throw new Error('The document could not be loaded.')
    while (runtime.inFlight) await this.whenIdle(runtime, documentId)
    if (this.getSession(documentId).saveState === 'conflict')
      throw new Error('Resolve the save conflict before renaming.')
    this.cancelSave(runtime)
    const renamed = await this.save(documentId, title)
    if (!renamed) throw new Error('Another save started before the rename. Try again.')
    return renamed
  }

  private whenIdle(runtime: SessionRuntime, documentId: string): Promise<void> {
    if (!runtime.inFlight) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const stop = this.subscribe(documentId, () => {
        if (!runtime.inFlight) {
          stop()
          resolve()
        }
      })
    })
  }

  getSession = (documentId: string): DocumentSession => {
    const existing = this.sessions.get(documentId)
    if (existing) return existing
    const session: DocumentSession = {
      mode: this.options.getDefaultMode?.() ?? 'edit',
      saveState: 'saved',
      draftPersistenceState: 'idle',
      selection: initialSelection,
    }
    this.sessions.set(documentId, session)
    return session
  }

  subscribe = (documentId: string, listener: () => void) => {
    const listeners = this.listeners.get(documentId) ?? new Set<() => void>()
    listeners.add(listener)
    this.listeners.set(documentId, listeners)
    return () => listeners.delete(listener)
  }

  initializeDocument(document: Document): Promise<void> {
    const pending = this.initializing.get(document.document_id)
    if (pending) return pending
    const task = this.initialize(document).finally(() => this.initializing.delete(document.document_id))
    this.initializing.set(document.document_id, task)
    return task
  }

  private async initialize(document: Document) {
    const existingRuntime = this.runtimes.get(document.document_id)
    const session = this.getSession(document.document_id)
    if (existingRuntime) {
      if (
        !existingRuntime.inFlight &&
        existingRuntime.document.current_revision_id !== document.current_revision_id &&
        (session.content === undefined || session.content === existingRuntime.savedContent)
      ) {
        existingRuntime.document = document
        existingRuntime.savedContent = document.content
        this.cancelSave(existingRuntime)
        this.setSession(document.document_id, {
          ...session,
          content: document.content,
          baseRevisionId: document.current_revision_id,
          saveState: 'saved',
        })
      }
      return
    }

    this.runtimes.set(document.document_id, {
      document,
      savedContent: document.content,
      persistenceGeneration: 0,
    })
    if (session.content === undefined) {
      this.setSession(document.document_id, {
        ...session,
        content: document.content,
        baseRevisionId: document.current_revision_id,
      })
    }

    await this.loadDraft(document.document_id)
  }

  private async loadDraft(documentId: string) {
    const runtime = this.runtimes.get(documentId)
    if (!runtime) return
    const generation = this.beginDraftOperation(documentId, runtime, 'read')
    let draft: DraftRecord | undefined
    try {
      draft = await this.options.storage.get(documentId)
    } catch (error) {
      this.failDraftOperation(
        documentId,
        runtime,
        generation,
        'read',
        error instanceof Error ? error : String(error),
      )
      return
    }
    if (runtime.persistenceGeneration !== generation) return
    const current = this.getSession(documentId)
    if (!draft || (current.content !== undefined && current.content !== runtime.document.content)) {
      this.settleDraftOperation(documentId, 'idle')
      return
    }
    this.setSession(documentId, {
      ...current,
      content: draft.content,
      baseRevisionId: draft.baseRevisionId ?? runtime.document.current_revision_id,
      saveState: this.nextSaveState(runtime, draft.content, 'saved'),
    })
    this.settleDraftOperation(documentId, 'persisted')
    if (draft.content === runtime.savedContent) this.deleteDraft(documentId)
    else this.scheduleSave(documentId)
  }

  private nextSaveState(runtime: SessionRuntime, content: string | undefined, previous: SaveState) {
    return deriveSaveState(content, runtime.savedContent, previous, this.online, Boolean(runtime.inFlight))
  }

  updateSession(documentId: string, patch: Partial<DocumentSession>) {
    const current = this.getSession(documentId)
    let next = { ...current, ...patch }
    const runtime = this.runtimes.get(documentId)
    if (patch.content !== undefined && runtime && patch.saveState === undefined) {
      next = {
        ...next,
        saveState: this.nextSaveState(runtime, patch.content, current.saveState),
      }
      if (next.saveState === 'saved') next.conflictRetrying = false
    }
    this.setSession(documentId, next)
    if (patch.content !== undefined && runtime) {
      this.scheduleDraftPersistence(documentId)
      if (next.saveState !== 'conflict') this.scheduleSave(documentId)
    }
  }

  /**
   * Adopt a head written outside this store, such as an applied proposal or a restore.
   *
   * The server only accepts a write on its current head. So when an open save has a
   * different base, this head came after that save, and the save's late response must
   * not become the head again.
   */
  acceptServerDocument(document: Document, replaceContent = false) {
    this.options.onServerDocument?.(document)
    const documentId = document.document_id
    const current = this.getSession(documentId)
    const existing = this.runtimes.get(documentId)
    const previousSavedContent = existing?.savedContent
    const runtime: SessionRuntime = existing ?? {
      document,
      savedContent: document.content,
      persistenceGeneration: 0,
    }
    this.runtimes.set(documentId, runtime)
    runtime.document = document
    runtime.savedContent = document.content
    if (runtime.inFlight && runtime.inFlight.baseRevisionId !== document.current_revision_id)
      runtime.inFlight.superseded = true
    const shouldReplace =
      replaceContent || current.content === undefined || current.content === previousSavedContent
    const content = shouldReplace ? document.content : current.content
    const saveState = this.nextSaveState(runtime, content, current.saveState)
    this.setSession(documentId, {
      ...current,
      content,
      baseRevisionId: document.current_revision_id,
      saveState,
      conflictRetrying: false,
    })
    if (content === document.content) {
      this.cancelSave(runtime)
      this.deleteDraft(documentId)
    } else {
      this.scheduleDraftPersistence(documentId)
      if (saveState !== 'conflict') this.scheduleSave(documentId)
    }
  }

  /** Resolve a conflict by keeping the local draft: it becomes the next revision on top of `serverHead`. */
  rebaseOntoServerHead = (serverHead: Document) => {
    const documentId = serverHead.document_id
    const { content } = this.getSession(documentId)
    this.acceptServerDocument(serverHead)
    const runtime = this.runtimes.get(documentId)
    if (!runtime || content === undefined) return
    const saveState = this.nextSaveState(runtime, content, 'dirty')
    this.updateSession(documentId, { content, saveState, conflictRetrying: saveState === 'dirty' })
    if (saveState === 'dirty') this.scheduleSave(documentId, 0)
  }

  /**
   * Follow the browser's connectivity. A failed save keeps waiting for an explicit
   * retry, and an open write reports its own outcome.
   */
  setOnline(online: boolean) {
    this.online = online
    for (const [documentId, runtime] of this.runtimes) {
      const current = this.getSession(documentId)
      if (
        runtime.inFlight ||
        current.content === runtime.savedContent ||
        current.saveState === 'conflict' ||
        current.saveState === 'failed'
      )
        continue
      this.setSession(documentId, { ...current, saveState: online ? 'dirty' : 'offline' })
      if (online) this.scheduleSave(documentId, 0)
    }
  }

  retrySave = (documentId: string) => {
    const runtime = this.runtimes.get(documentId)
    const current = this.getSession(documentId)
    if (!runtime || runtime.inFlight || current.saveState === 'conflict') return
    const saveState = this.nextSaveState(runtime, current.content, current.saveState)
    this.setSession(documentId, { ...current, saveState })
    if (saveState === 'dirty') this.scheduleSave(documentId, 0)
  }

  retryDraftPersistence = (documentId: string) => {
    const runtime = this.runtimes.get(documentId)
    const current = this.getSession(documentId)
    if (!runtime || current.draftPersistenceState === 'pending') return
    if (current.content !== undefined && current.content !== runtime.savedContent) {
      this.scheduleDraftPersistence(documentId, 0)
    } else if (current.draftPersistenceOperation === 'read') {
      void this.loadDraft(documentId)
    } else {
      this.deleteDraft(documentId)
    }
  }

  dispose() {
    for (const documentId of this.pendingInsertions.keys()) this.settleInsertion(documentId, () => false)
    for (const runtime of this.runtimes.values()) {
      if (runtime.saveTimer !== undefined) window.clearTimeout(runtime.saveTimer)
      if (runtime.persistTimer !== undefined) window.clearTimeout(runtime.persistTimer)
    }
  }

  private setSession(documentId: string, session: DocumentSession) {
    this.sessions.set(documentId, session)
    this.listeners.get(documentId)?.forEach((listener) => listener())
  }

  /** Queue an autosave. An open write reschedules by itself when it settles. */
  private scheduleSave(documentId: string, delay = this.options.saveDelay ?? 800) {
    const runtime = this.runtimes.get(documentId)
    if (!runtime || !this.online || runtime.inFlight) return
    this.cancelSave(runtime)
    runtime.saveTimer = window.setTimeout(() => {
      runtime.saveTimer = undefined
      void this.save(documentId)
    }, delay)
  }

  private cancelSave(runtime: SessionRuntime) {
    if (runtime.saveTimer !== undefined) window.clearTimeout(runtime.saveTimer)
    runtime.saveTimer = undefined
  }

  /**
   * Send the session's content as the next revision. An autosave (no `title`)
   * skips when there is nothing to save; a rename always writes and rethrows failure.
   */
  private async save(documentId: string, title?: string): Promise<Document | undefined> {
    const runtime = this.runtimes.get(documentId)
    const session = this.getSession(documentId)
    const renaming = title !== undefined
    if (!runtime || runtime.inFlight) return
    if (
      !renaming &&
      (!this.online ||
        session.content === undefined ||
        session.content === runtime.savedContent ||
        session.saveState === 'conflict')
    )
      return
    const submittedContent = session.content ?? runtime.savedContent
    const baseRevisionId = session.baseRevisionId ?? runtime.document.current_revision_id
    const save: InFlightSave = { baseRevisionId, submittedContent, superseded: false }
    runtime.inFlight = save
    this.setSession(documentId, { ...session, saveState: 'saving' })
    let savedDocument: Document
    try {
      savedDocument = await this.options.saveDocument(
        { ...runtime.document, current_revision_id: baseRevisionId },
        submittedContent,
        title,
      )
    } catch (error) {
      this.failSave(documentId, runtime, save, error instanceof ApiError && error.kind === 'conflict')
      if (renaming) throw error
      return
    }
    return this.completeSave(documentId, runtime, save, savedDocument)
  }

  /**
   * `saving` to `saved`, or back to `dirty` or `offline` when the editor moved on.
   * A superseded save keeps the newer head. That head already contains the submitted
   * content, so an editor without later edits follows it.
   */
  private completeSave(
    documentId: string,
    runtime: SessionRuntime,
    save: InFlightSave,
    savedDocument: Document,
  ): Document {
    runtime.inFlight = undefined
    if (!save.superseded) {
      runtime.document = savedDocument
      runtime.savedContent = save.submittedContent
      this.options.onServerDocument?.(savedDocument)
    }
    const current = this.getSession(documentId)
    const content = current.content === save.submittedContent ? runtime.savedContent : current.content
    this.setSession(documentId, {
      ...current,
      content,
      baseRevisionId: runtime.document.current_revision_id,
      saveState: this.nextSaveState(runtime, content, current.saveState),
      conflictRetrying: false,
    })
    if (content === runtime.savedContent) this.deleteDraft(documentId)
    else {
      this.scheduleDraftPersistence(documentId)
      this.scheduleSave(documentId)
    }
    return runtime.document
  }

  /** `saving` to `conflict`, `failed`, `offline`, or `saved` when no local edit is at risk. */
  private failSave(documentId: string, runtime: SessionRuntime, save: InFlightSave, conflicted: boolean) {
    runtime.inFlight = undefined
    const current = this.getSession(documentId)
    const failure = !conflicted ? 'error' : save.superseded ? 'superseded-conflict' : 'conflict'
    this.setSession(documentId, {
      ...current,
      saveState: saveStateAfterFailure(current.content, runtime.savedContent, failure, this.online),
      conflictRetrying: false,
    })
  }

  /** Move the browser draft to `pending`. The returned generation ignores results of older operations. */
  private beginDraftOperation(
    documentId: string,
    runtime: SessionRuntime,
    operation: DraftPersistenceOperation,
  ): number {
    if (runtime.persistTimer !== undefined) window.clearTimeout(runtime.persistTimer)
    runtime.persistTimer = undefined
    const current = this.getSession(documentId)
    this.setSession(documentId, {
      ...current,
      draftPersistenceState: 'pending',
      draftPersistenceOperation: operation,
      draftPersistenceError: undefined,
      draftRetrying: current.draftPersistenceState === 'failed' || current.draftRetrying === true,
    })
    return ++runtime.persistenceGeneration
  }

  private settleDraftOperation(documentId: string, state: 'idle' | 'persisted') {
    this.setSession(documentId, {
      ...this.getSession(documentId),
      draftPersistenceState: state,
      draftPersistenceOperation: undefined,
      draftPersistenceError: undefined,
      draftRetrying: false,
    })
  }

  private failDraftOperation(
    documentId: string,
    runtime: SessionRuntime,
    generation: number,
    operation: DraftPersistenceOperation,
    error: Error | string,
  ) {
    if (runtime.persistenceGeneration !== generation) return
    const errorMessage = error instanceof Error ? error.message : error || 'Browser draft storage failed.'
    this.setSession(documentId, {
      ...this.getSession(documentId),
      draftPersistenceState: 'failed',
      draftPersistenceOperation: operation,
      draftPersistenceError: errorMessage,
      draftRetrying: false,
    })
  }

  private scheduleDraftPersistence(documentId: string, delay = this.options.persistDelay ?? 150) {
    const runtime = this.runtimes.get(documentId)
    if (!runtime) return
    const generation = this.beginDraftOperation(documentId, runtime, 'write')
    runtime.persistTimer = window.setTimeout(() => {
      runtime.persistTimer = undefined
      const session = this.getSession(documentId)
      if (session.content === undefined || session.content === runtime.savedContent) {
        this.deleteDraft(documentId)
        return
      }
      void this.options.storage
        .set({
          documentId,
          content: session.content,
          baseRevisionId: session.baseRevisionId,
          updatedAt: Date.now(),
        })
        .then(() => {
          if (runtime.persistenceGeneration === generation) this.settleDraftOperation(documentId, 'persisted')
        })
        .catch((error) =>
          this.failDraftOperation(
            documentId,
            runtime,
            generation,
            'write',
            error instanceof Error ? error : String(error),
          ),
        )
    }, delay)
  }

  private deleteDraft(documentId: string) {
    const runtime = this.runtimes.get(documentId)
    if (!runtime) return
    const generation = this.beginDraftOperation(documentId, runtime, 'delete')
    void this.options.storage
      .delete(documentId)
      .then(() => {
        if (runtime.persistenceGeneration === generation) this.settleDraftOperation(documentId, 'idle')
      })
      .catch((error) =>
        this.failDraftOperation(
          documentId,
          runtime,
          generation,
          'delete',
          error instanceof Error ? error : String(error),
        ),
      )
  }
}

const DocumentSessionsContext = createContext<DocumentSessionStore | null>(null)

export function DocumentSessionsProvider({
  children,
  storage,
  defaultMode,
  onWritingIntent,
}: {
  children: ReactNode
  storage?: DraftStorage
  defaultMode?: () => EditorMode
  onWritingIntent?: () => void
}) {
  const queryClient = useQueryClient()
  const [store] = useState(
    () =>
      new DocumentSessionStore({
        storage: storage ?? new IndexedDbDraftStorage(),
        onWritingIntent,
        saveDocument: api.updateDocument,
        isOnline: () => navigator.onLine,
        onServerDocument: (document) => adoptDocumentInCache(queryClient, document),
      }),
  )

  useEffect(() => {
    if (defaultMode) store.setDefaultMode(defaultMode)
  }, [defaultMode, store])
  useEffect(() => {
    const online = () => store.setOnline(true)
    const offline = () => store.setOnline(false)
    window.addEventListener('online', online)
    window.addEventListener('offline', offline)
    return () => {
      window.removeEventListener('online', online)
      window.removeEventListener('offline', offline)
      store.dispose()
    }
  }, [store])

  return <DocumentSessionsContext.Provider value={store}>{children}</DocumentSessionsContext.Provider>
}

export function useDocumentSessions() {
  const store = useContext(DocumentSessionsContext)
  if (!store) throw new Error('useDocumentSessions must be used inside DocumentSessionsProvider')
  return store
}

const subscribeToNothing = () => () => undefined
const getNoSession = () => null

export function useDocumentSession(documentId: string): DocumentSession
export function useDocumentSession(documentId: null): null
export function useDocumentSession(documentId: string | null): DocumentSession | null
export function useDocumentSession(documentId: string | null) {
  const store = useDocumentSessions()
  return useSyncExternalStore(
    documentId ? (listener) => store.subscribe(documentId, listener) : subscribeToNothing,
    documentId ? () => store.getSession(documentId) : getNoSession,
    documentId ? () => store.getSession(documentId) : getNoSession,
  )
}
