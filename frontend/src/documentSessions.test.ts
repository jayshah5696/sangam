// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api, type Document } from './api'
import {
  deriveSaveState,
  DocumentSessionStore,
  saveStateAfterFailure,
  type DraftStorage,
} from './documentSessions'

function documentAt(revision: string, content: string): Document {
  return {
    document_id: 'doc-1',
    title: 'Test',
    content_type: 'text/markdown',
    path: 'test.md',
    current_revision_id: revision,
    content,
    content_hash: `hash-${revision}`,
    size_bytes: content.length,
    materialization_state: 'clean',
    file_hash: `hash-${revision}`,
    deleted: false,
    created_by: 'human:test',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    updated_by: 'human:test',
    updated_by_name: 'Test',
    revision_summary: null,
    category: null,
    metadata_version: 1,
    trust_level: 'untrusted',
    trust_version: 0,
    tags: [],
    search_snippet: null,
    pdf_page_count: null,
    pdf_extraction_status: null,
    pdf_extraction_error: null,
    supersedes_document_id: null,
  }
}

function memoryStorage() {
  const drafts = new Map<
    string,
    { documentId: string; content: string; baseRevisionId?: string; updatedAt: number }
  >()
  const storage: DraftStorage = {
    get: vi.fn(async (documentId) => drafts.get(documentId)),
    set: vi.fn(async (draft) => {
      drafts.set(draft.documentId, draft)
    }),
    delete: vi.fn(async (documentId) => {
      drafts.delete(documentId)
    }),
  }
  return { drafts, storage }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('document session renames', () => {
  it('renames on top of an in-flight autosave instead of its stale base revision', async () => {
    vi.useFakeTimers()
    const { storage } = memoryStorage()
    const pending: Array<{ base: string; content: string; title?: string; resolve: (d: Document) => void }> =
      []
    const saveDocument = vi.fn(
      (base: Document, content: string, title?: string) =>
        new Promise<Document>((resolve) => {
          pending.push({ base: base.current_revision_id, content, title, resolve })
        }),
    )
    const store = new DocumentSessionStore({ storage, saveDocument, saveDelay: 20, persistDelay: 5 })
    await store.initializeDocument(documentAt('rev-1', 'original'))
    store.updateSession('doc-1', { content: 'edited' })
    await vi.advanceTimersByTimeAsync(20)
    expect(pending).toHaveLength(1)

    const renamed = store.rename('doc-1', 'Renamed')
    await vi.advanceTimersByTimeAsync(0)
    expect(pending).toHaveLength(1)
    const [autosave] = pending
    if (!autosave) throw new Error('The autosave was not sent')
    autosave.resolve(documentAt('rev-2', 'edited'))
    await vi.advanceTimersByTimeAsync(0)

    const rename = pending[1]
    if (!rename) throw new Error('The rename was not sent after the autosave settled')
    expect(rename).toMatchObject({ base: 'rev-2', content: 'edited', title: 'Renamed' })
    rename.resolve({ ...documentAt('rev-3', 'edited'), title: 'Renamed' })
    await expect(renamed).resolves.toMatchObject({ current_revision_id: 'rev-3', title: 'Renamed' })
    expect(store.getSession('doc-1')).toMatchObject({ baseRevisionId: 'rev-3', saveState: 'saved' })
  })

  it('reports a rename conflict to the caller and to the session', async () => {
    const { storage } = memoryStorage()
    const conflict = new ApiError(409, 'conflict', 'The document changed since it was read', {})
    const store = new DocumentSessionStore({ storage, saveDocument: vi.fn().mockRejectedValue(conflict) })
    await store.initializeDocument(documentAt('rev-1', 'original'))

    await expect(store.rename('doc-1', 'Renamed')).rejects.toBe(conflict)
    expect(store.getSession('doc-1').saveState).toBe('conflict')
  })

  it('tells the cache about every server head it adopts', async () => {
    const { storage } = memoryStorage()
    const onServerDocument = vi.fn()
    const store = new DocumentSessionStore({
      storage,
      saveDocument: vi.fn(async (_base: Document, content: string, title?: string) => ({
        ...documentAt('rev-2', content),
        title: title ?? 'Test',
      })),
      onServerDocument,
    })
    await store.initializeDocument(documentAt('rev-1', 'original'))

    await store.rename('doc-1', 'Renamed')
    store.acceptServerDocument(documentAt('rev-3', 'applied'), true)

    expect(onServerDocument.mock.calls.map(([document]) => document.current_revision_id)).toEqual([
      'rev-2',
      'rev-3',
    ])
    expect(store.getSession('doc-1')).toMatchObject({ content: 'applied', baseRevisionId: 'rev-3' })
  })
})

describe('document session autosave', () => {
  it('derives save state from content, conflict, and connectivity without branching drift', () => {
    expect(deriveSaveState('saved', 'saved', 'failed', false)).toBe('saved')
    expect(deriveSaveState('changed', 'saved', 'conflict', true)).toBe('conflict')
    expect(deriveSaveState('changed', 'saved', 'saved', true)).toBe('dirty')
    expect(deriveSaveState('changed', 'saved', 'failed', false)).toBe('offline')
  })

  it('never lets an older save response replace newer editor content', async () => {
    vi.useFakeTimers()
    const { storage } = memoryStorage()
    const pending: Array<{ content: string; resolve: (document: Document) => void }> = []
    const saveDocument = vi.fn(
      (_base: Document, content: string) =>
        new Promise<Document>((resolve) => {
          pending.push({ content, resolve })
        }),
    )
    const store = new DocumentSessionStore({ storage, saveDocument, saveDelay: 20, persistDelay: 5 })
    await store.initializeDocument(documentAt('rev-1', 'original'))

    store.updateSession('doc-1', { content: 'first edit' })
    await vi.advanceTimersByTimeAsync(20)
    expect(pending[0]?.content).toBe('first edit')

    store.updateSession('doc-1', { content: 'newer edit' })
    pending[0]!.resolve(documentAt('rev-2', 'first edit'))
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getSession('doc-1').content).toBe('newer edit')
    expect(store.getSession('doc-1').saveState).toBe('dirty')

    await vi.advanceTimersByTimeAsync(20)
    expect(pending[1]?.content).toBe('newer edit')
    pending[1]!.resolve(documentAt('rev-3', 'newer edit'))
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getSession('doc-1')).toMatchObject({
      content: 'newer edit',
      saveState: 'saved',
      baseRevisionId: 'rev-3',
    })
  })

  it('does not restart draft or save debounce for selection-only updates', async () => {
    vi.useFakeTimers()
    const { storage } = memoryStorage()
    const saveDocument = vi.fn(async (_base: Document, content: string) => documentAt('rev-2', content))
    const store = new DocumentSessionStore({ storage, saveDocument, saveDelay: 80, persistDelay: 20 })
    await store.initializeDocument(documentAt('rev-1', 'original'))

    store.updateSession('doc-1', { content: 'edited' })
    await vi.advanceTimersByTimeAsync(10)
    store.updateSession('doc-1', { selection: { line: 2, column: 3, selectedCharacters: 0 } })
    await vi.advanceTimersByTimeAsync(10)
    expect(storage.set).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60)
    expect(saveDocument).toHaveBeenCalledTimes(1)
  })

  it('recovers a separately persisted draft without putting it in layout state', async () => {
    const { drafts, storage } = memoryStorage()
    drafts.set('doc-1', { documentId: 'doc-1', content: 'recovered', baseRevisionId: 'rev-1', updatedAt: 1 })
    const store = new DocumentSessionStore({
      storage,
      saveDocument: vi.fn(async (_base, content) => documentAt('rev-2', content)),
    })
    await store.initializeDocument(documentAt('rev-1', 'original'))
    expect(store.getSession('doc-1')).toMatchObject({
      content: 'recovered',
      baseRevisionId: 'rev-1',
      saveState: 'dirty',
    })
    store.dispose()
  })

  it('surfaces a browser storage open/read failure and retries it explicitly', async () => {
    const { storage } = memoryStorage()
    vi.mocked(storage.get)
      .mockRejectedValueOnce(new Error('IndexedDB open blocked'))
      .mockResolvedValueOnce(undefined)
    const store = new DocumentSessionStore({ storage, saveDocument: vi.fn() })

    await store.initializeDocument(documentAt('rev-1', 'original'))
    expect(store.getSession('doc-1')).toMatchObject({
      draftPersistenceState: 'failed',
      draftPersistenceOperation: 'read',
      draftPersistenceError: 'IndexedDB open blocked',
    })

    store.retryDraftPersistence('doc-1')
    await vi.waitFor(() => expect(store.getSession('doc-1').draftPersistenceState).toBe('idle'))
    expect(storage.get).toHaveBeenCalledTimes(2)
  })

  it('marks a draft durable only after storage succeeds and supports explicit retry', async () => {
    vi.useFakeTimers()
    const { storage } = memoryStorage()
    vi.mocked(storage.set).mockRejectedValueOnce(new Error('quota exceeded')).mockResolvedValueOnce(undefined)
    const store = new DocumentSessionStore({
      storage,
      saveDocument: vi.fn(),
      saveDelay: 10_000,
      persistDelay: 5,
    })
    await store.initializeDocument(documentAt('rev-1', 'original'))

    store.updateSession('doc-1', { content: 'edited' })
    expect(store.getSession('doc-1').draftPersistenceState).toBe('pending')
    await vi.advanceTimersByTimeAsync(5)
    expect(store.getSession('doc-1')).toMatchObject({
      draftPersistenceState: 'failed',
      draftPersistenceOperation: 'write',
      draftPersistenceError: 'quota exceeded',
    })

    store.retryDraftPersistence('doc-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getSession('doc-1').draftPersistenceState).toBe('persisted')
    expect(storage.set).toHaveBeenCalledTimes(2)
    store.dispose()
  })

  it('surfaces failure to remove a stale browser draft', async () => {
    const { storage } = memoryStorage()
    vi.mocked(storage.delete).mockRejectedValueOnce(new Error('transaction aborted'))
    const store = new DocumentSessionStore({ storage, saveDocument: vi.fn() })
    const document = documentAt('rev-1', 'original')
    await store.initializeDocument(document)

    store.acceptServerDocument(document, true)
    await vi.waitFor(() => expect(store.getSession('doc-1').draftPersistenceState).toBe('failed'))
    expect(store.getSession('doc-1')).toMatchObject({
      draftPersistenceOperation: 'delete',
      draftPersistenceError: 'transaction aborted',
    })
  })

  it('stops automatic save retries after failure and waits for explicit retry', async () => {
    vi.useFakeTimers()
    const { storage } = memoryStorage()
    const saveDocument = vi.fn(async () => Promise.reject(new Error('server unavailable')))
    const store = new DocumentSessionStore({
      storage,
      saveDocument,
      saveDelay: 10,
      persistDelay: 1,
    })
    await store.initializeDocument(documentAt('rev-1', 'original'))
    store.updateSession('doc-1', { content: 'edited' })

    await vi.advanceTimersByTimeAsync(10)
    expect(store.getSession('doc-1').saveState).toBe('failed')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(saveDocument).toHaveBeenCalledTimes(1)

    store.retrySave('doc-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(saveDocument).toHaveBeenCalledTimes(2)
    store.dispose()
  })

  it('delegates text insertion to the active editor handle when mounted', async () => {
    const { storage } = memoryStorage()
    const store = new DocumentSessionStore({ storage, saveDocument: async (doc) => doc })
    await store.initializeDocument(documentAt('rev-1', 'Initial text'))

    const insertedText: string[] = []
    const unregister = store.registerEditor(
      'doc-1',
      () => {},
      () => {},
      (text) => {
        insertedText.push(text)
        return true
      },
    )

    const success = store.insertText('doc-1', '\n\n> Quoted evidence')
    expect(success).toBe(true)
    expect(insertedText).toEqual(['\n\n> Quoted evidence'])

    unregister()
    store.dispose()
  })

  it('refuses cursor insertion without a mounted writable editor', async () => {
    const { storage } = memoryStorage()
    const store = new DocumentSessionStore({ storage, saveDocument: async (doc) => doc })
    await store.initializeDocument(documentAt('rev-1', 'Draft paragraph.'))

    const success = store.insertText('doc-1', '\n\n> Quoted evidence')
    expect(success).toBe(false)
    expect(store.getSession('doc-1').content).toBe('Draft paragraph.')
    expect(store.getSession('doc-1').saveState).toBe('saved')

    store.dispose()
  })
  it('does not fabricate an unopened destination or report a preview no-op as success', () => {
    const { storage } = memoryStorage()
    const store = new DocumentSessionStore({ storage, saveDocument: async (doc) => doc })
    expect(store.insertText('unopened', 'evidence')).toBe(false)
    expect(store.getSession('unopened').content).toBeUndefined()
    store.registerEditor(
      'unopened',
      () => {},
      undefined,
      () => false,
    )
    expect(store.insertText('unopened', 'evidence')).toBe(false)
    store.dispose()
  })
})

type PendingSave = {
  base: string
  content: string
  title?: string
  resolve: (document: Document) => void
  reject: (error: Error) => void
}

const conflictError = () => new ApiError(409, 'conflict', 'The document changed since it was read', {})

/** A store whose saves stay open until the test answers them. */
async function openStore(online = true) {
  vi.useFakeTimers()
  const { drafts, storage } = memoryStorage()
  const saves: PendingSave[] = []
  const onServerDocument = vi.fn()
  const store = new DocumentSessionStore({
    storage,
    onServerDocument,
    isOnline: () => online,
    saveDelay: 20,
    persistDelay: 5,
    insertionTimeout: 1_000,
    saveDocument: (base, content, title) =>
      new Promise((resolve, reject) => {
        saves.push({ base: base.current_revision_id, content, title, resolve, reject })
      }),
  })
  await store.initializeDocument(documentAt('rev-1', 'original'))
  const session = () => store.getSession('doc-1')
  const saveAt = (index: number) => {
    const save = saves[index]
    if (!save) throw new Error(`Save ${index} was not sent`)
    return save
  }
  const edit = (content: string) => store.updateSession('doc-1', { content })
  const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
  return { drafts, storage, store, saves, saveAt, session, edit, settle, onServerDocument }
}

describe('a server head adopted while a save is open', () => {
  it('is not replaced by the late response of the older save', async () => {
    const { store, saves, saveAt, session, edit, settle, onServerDocument } = await openStore()
    edit('first edit')
    await settle(20)
    store.acceptServerDocument(documentAt('rev-3', 'first edit, with the proposal'))
    expect(session().saveState).toBe('saving')

    saveAt(0).resolve(documentAt('rev-2', 'first edit'))
    await settle()

    expect(session()).toMatchObject({
      content: 'first edit, with the proposal',
      baseRevisionId: 'rev-3',
      saveState: 'saved',
    })
    expect(onServerDocument.mock.calls.map(([document]) => document.current_revision_id)).toEqual(['rev-3'])
    await settle(5_000)
    expect(saves).toHaveLength(1)
  })

  it('becomes the base of edits typed after the save was sent', async () => {
    const { store, saveAt, session, edit, settle } = await openStore()
    edit('first edit')
    await settle(20)
    edit('second edit')
    store.acceptServerDocument(documentAt('rev-3', 'applied'))
    saveAt(0).resolve(documentAt('rev-2', 'first edit'))
    await settle(20)

    expect(session().content).toBe('second edit')
    expect(saveAt(1)).toMatchObject({ base: 'rev-3', content: 'second edit' })
  })

  it('still accepts the save when the adopted head is the revision it was based on', async () => {
    const { store, saveAt, session, edit, settle } = await openStore()
    edit('first edit')
    await settle(20)
    store.acceptServerDocument(documentAt('rev-1', 'original'))
    saveAt(0).resolve(documentAt('rev-2', 'first edit'))
    await settle()
    expect(session()).toMatchObject({ content: 'first edit', baseRevisionId: 'rev-2', saveState: 'saved' })
  })

  it('cancels an autosave that it makes unnecessary', async () => {
    const { store, saves, edit, settle } = await openStore()
    edit('same text')
    store.acceptServerDocument(documentAt('rev-2', 'same text'))
    await settle(5_000)
    expect(saves).toHaveLength(0)
  })

  it('keeps a real conflict visible instead of silently overwriting the new head', async () => {
    const { store, saveAt, session, edit, settle } = await openStore()
    edit('local')
    await settle(20)
    store.acceptServerDocument(documentAt('rev-2', 'remote'))
    saveAt(0).reject(conflictError())
    await settle(5_000)
    expect(session()).toMatchObject({ content: 'local', baseRevisionId: 'rev-2', saveState: 'conflict' })
  })
})

describe('save state while a write is open', () => {
  it('stays saving when the person types, even back to the last saved text', async () => {
    const { saveAt, session, edit, settle } = await openStore()
    edit('first edit')
    await settle(20)
    edit('second edit')
    expect(session().saveState).toBe('saving')
    edit('original')
    expect(session().saveState).toBe('saving')

    saveAt(0).resolve(documentAt('rev-2', 'first edit'))
    await settle()
    expect(session()).toMatchObject({ content: 'original', saveState: 'dirty' })
    await settle(20)
    expect(saveAt(1)).toMatchObject({ base: 'rev-2', content: 'original' })
  })

  it('does not change on connectivity events, and settles by the latest one', async () => {
    const { store, saves, saveAt, session, edit, settle } = await openStore()
    edit('first edit')
    await settle(20)
    store.setOnline(false)
    expect(session().saveState).toBe('saving')
    saveAt(0).reject(new Error('network lost'))
    await settle()
    expect(session().saveState).toBe('offline')

    store.setOnline(true)
    await settle()
    expect(saves).toHaveLength(2)
  })
})

describe('failed saves', () => {
  it.each([
    ['local', 'conflict', true, 'conflict'],
    ['saved', 'conflict', true, 'conflict'],
    ['saved', 'superseded-conflict', true, 'saved'],
    ['local', 'superseded-conflict', true, 'conflict'],
    ['saved', 'error', false, 'saved'],
    ['local', 'error', true, 'failed'],
    ['local', 'error', false, 'offline'],
  ] as const)('derives %s after %s (online: %s) as %s', (content, failure, online, expected) => {
    expect(saveStateAfterFailure(content, 'saved', failure, online)).toBe(expected)
  })

  it('waits for an explicit retry across an offline and online cycle', async () => {
    const { store, saves, saveAt, session, edit, settle } = await openStore()
    edit('edited')
    await settle(20)
    saveAt(0).reject(new Error('server unavailable'))
    await settle()
    store.setOnline(false)
    store.setOnline(true)
    await settle(5_000)
    expect(session().saveState).toBe('failed')
    expect(saves).toHaveLength(1)

    store.retrySave('doc-1')
    await settle()
    expect(saves).toHaveLength(2)
  })
})

describe('rename guards', () => {
  it('returns a clean document to saved when a rename fails offline', async () => {
    const { store, saveAt, session } = await openStore(false)
    const renamed = store.rename('doc-1', 'Renamed')
    const failure = expect(renamed).rejects.toThrow('network lost')
    await vi.advanceTimersByTimeAsync(0)
    saveAt(0).reject(new Error('network lost'))
    await failure
    expect(session().saveState).toBe('saved')
  })

  it('leaves an unresolved conflict in place and sends nothing', async () => {
    const { store, saves, saveAt, session, edit, settle } = await openStore()
    edit('local')
    await settle(20)
    saveAt(0).reject(conflictError())
    await settle()
    await expect(store.rename('doc-1', 'Renamed')).rejects.toThrow('Resolve the save conflict')
    expect(session().saveState).toBe('conflict')
    expect(saves).toHaveLength(1)
  })

  it('serializes two renames that wait for the same save', async () => {
    const { store, saveAt, edit, settle } = await openStore()
    edit('edited')
    await settle(20)
    const renames = Promise.all([store.rename('doc-1', 'One'), store.rename('doc-1', 'Two')])
    saveAt(0).resolve(documentAt('rev-2', 'edited'))
    await settle()
    saveAt(1).resolve(documentAt('rev-3', 'edited'))
    await settle()
    expect(saveAt(2)).toMatchObject({ base: 'rev-3', title: 'Two' })
    saveAt(2).resolve(documentAt('rev-4', 'edited'))
    await expect(renames).resolves.toHaveLength(2)
  })
})

describe('conflict and draft retries', () => {
  async function conflicted() {
    const opened = await openStore()
    opened.edit('local')
    await opened.settle(20)
    opened.saveAt(0).reject(conflictError())
    await opened.settle()
    return opened
  }

  it('reports the retry of a conflict until its save settles', async () => {
    const { store, saveAt, session, settle } = await conflicted()
    store.rebaseOntoServerHead(documentAt('rev-2', 'remote'))
    expect(session()).toMatchObject({ content: 'local', saveState: 'dirty', conflictRetrying: true })
    await settle()
    expect(saveAt(1)).toMatchObject({ base: 'rev-2', content: 'local' })
    expect(session()).toMatchObject({ saveState: 'saving', conflictRetrying: true })
    saveAt(1).resolve(documentAt('rev-3', 'local'))
    await settle()
    expect(session()).toMatchObject({ saveState: 'saved', conflictRetrying: false })
  })

  it('waits for the connection when the conflict is resolved offline', async () => {
    const { store, saves, session, settle } = await conflicted()
    store.setOnline(false)
    store.rebaseOntoServerHead(documentAt('rev-2', 'remote'))
    expect(session()).toMatchObject({ saveState: 'offline', conflictRetrying: false })
    await settle(5_000)
    expect(saves).toHaveLength(1)
    store.setOnline(true)
    await settle()
    expect(saves).toHaveLength(2)
  })

  it('marks a draft write that follows a failed one as a retry', async () => {
    const { storage, store, session, edit, settle } = await openStore()
    vi.mocked(storage.set).mockRejectedValueOnce(new Error('quota exceeded'))
    edit('edited')
    expect(session().draftRetrying).toBe(false)
    await settle(5)
    expect(session().draftPersistenceState).toBe('failed')
    store.retryDraftPersistence('doc-1')
    expect(session()).toMatchObject({ draftPersistenceState: 'pending', draftRetrying: true })
    await settle(5)
    expect(session()).toMatchObject({ draftPersistenceState: 'persisted', draftRetrying: false })
  })
})

describe('insertion into a document whose editor is not mounted', () => {
  it('reports failure after a while, and a later editor receives nothing', async () => {
    vi.spyOn(api, 'getDocument').mockResolvedValue(documentAt('rev-1', 'original'))
    const { store, settle } = await openStore()
    const inserted = store.insertIntoDocument('doc-1', 'evidence')
    await settle(1_000)
    await expect(inserted).resolves.toBe(false)
    const insertText = vi.fn(() => true)
    store.registerEditor('doc-1', () => {}, undefined, insertText)
    expect(insertText).not.toHaveBeenCalled()
  })

  it('is delivered once when the editor mounts in time', async () => {
    vi.spyOn(api, 'getDocument').mockResolvedValue(documentAt('rev-1', 'original'))
    const { store, settle } = await openStore()
    const inserted = store.insertIntoDocument('doc-1', 'evidence')
    await settle()
    const insertText = vi.fn(() => true)
    store.registerEditor('doc-1', () => {}, undefined, insertText)
    await expect(inserted).resolves.toBe(true)
    await settle(5_000)
    expect(insertText).toHaveBeenCalledOnce()
  })
})
