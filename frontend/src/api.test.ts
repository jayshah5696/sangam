import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  api,
  ApiError,
  collectPages,
  folderSchema,
  pdfRectSchema,
  publicationSchema,
  type ChatEffect,
  type ChatProposal,
} from './api'

afterEach(() => vi.restoreAllMocks())

describe('collectPages', () => {
  it('collects bounded pages and advances by the requested page size', async () => {
    const offsets: number[] = []
    const values = await collectPages(
      async (offset, limit) => {
        offsets.push(offset)
        return offset === 0 ? Array.from({ length: limit }, (_, index) => index) : [2]
      },
      2,
      3,
    )

    expect(values).toEqual([0, 1, 2])
    expect(offsets).toEqual([0, 2])
  })

  it('fails closed when every page is unexpectedly full', async () => {
    await expect(collectPages(async () => [1, 2], 2, 2)).rejects.toThrow(
      'Pagination exceeded the safety limit of 4 items',
    )
  })

  it('returns a bounded result window without waiting for a terminal page', async () => {
    const offsets: number[] = []
    const values = await collectPages(
      async (offset, limit) => {
        offsets.push(offset)
        return Array.from({ length: limit }, (_, index) => offset + index)
      },
      2,
      50,
      5,
    )

    expect(values).toEqual([0, 1, 2, 3, 4])
    expect(offsets).toEqual([0, 2, 4])
  })
})

describe('response handling', () => {
  it('accepts an empty 204 response from backup deletion', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))

    await expect(api.deleteBackup('20260822T120000000000Z-deadbeef')).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/backups/20260822T120000000000Z-deadbeef',
      expect.objectContaining({ method: 'DELETE' }),
    )
  })

  it('reports a proxy error page as a server failure instead of a JSON parse error', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html><body>502 Bad Gateway</body></html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      }),
    )

    const listing = api.listTags()
    await expect(listing).rejects.toBeInstanceOf(ApiError)
    await expect(listing).rejects.toMatchObject({ status: 502, kind: 'server' })
  })

  it('reports an unreachable server as offline', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))

    const listing = api.listTags()
    await expect(listing).rejects.toBeInstanceOf(ApiError)
    await expect(listing).rejects.toMatchObject({ status: 0, kind: 'offline' })
  })

  it.each([
    [409, 'conflict'],
    [412, 'conflict'],
    [403, 'denied'],
    [401, 'denied'],
    [422, 'invalid'],
    [404, 'invalid'],
    [500, 'server'],
  ] as const)('classifies a %i error response as %s', async (status, kind) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ error: { code: 'example', message: 'Example', details: {} } }, { status }),
    )

    await expect(api.listTags()).rejects.toMatchObject({ status, kind, code: 'example' })
  })

  it('posts link capture request to /captures/url', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          document_id: 'doc-123',
          path: 'inbox/page.md',
          title: 'Captured Page',
          content_type: 'text/markdown',
          content: '# Captured Page\n\nContent',
          current_revision_id: 'rev-1',
          content_hash: 'hash-123',
          size_bytes: 25,
          materialization_state: 'none',
          file_hash: null,
          deleted: false,
          created_by: 'human:test',
          created_at: '2026-10-03T12:00:00Z',
          updated_by: 'human:test',
          updated_by_name: 'Test',
          updated_at: '2026-10-03T12:00:00Z',
          revision_summary: '',
          category: null,
          metadata_version: 1,
          trust_level: 'untrusted',
          trust_version: 1,
          pdf_page_count: null,
          pdf_extraction_status: null,
          pdf_extraction_error: null,
          supersedes_document_id: null,
          archived: false,
          favorite: false,
          tags: [],
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    )

    const doc = await api.captureUrl('https://example.com/test', {
      title: 'Captured Page',
      path: 'inbox/page.md',
    })
    expect(doc.document_id).toBe('doc-123')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/captures/url',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          url: 'https://example.com/test',
          title: 'Captured Page',
          path: 'inbox/page.md',
          project_id: undefined,
        }),
      }),
    )
  })
})

describe('bounded document pages', () => {
  it('returns an explicit continuation when a page is full', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            document_id: 'doc-1',
            title: 'First',
            path: null,
            content_type: 'text/markdown',
            current_revision_id: 'rev-1',
            content_hash: 'hash',
            size_bytes: 5,
            materialization_state: 'none',
            file_hash: null,
            deleted: false,
            created_by: 'human:test',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
            updated_by: 'human:test',
            updated_by_name: 'Test',
            revision_summary: '',
            category: null,
            metadata_version: 1,
            trust_level: 'untrusted',
            trust_version: 1,
            tags: [],
            search_snippet: null,
            pdf_page_count: null,
            pdf_extraction_status: null,
            pdf_extraction_error: null,
            supersedes_document_id: null,
          },
        ]),
        { status: 200 },
      ),
    )

    const result = await api.searchDocumentsPage({ query: 'first', sort: 'relevance' }, 20, 1)
    expect(result).toEqual({ items: expect.any(Array), hasMore: true })
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/search?q=first&sort=relevance&limit=1&offset=20',
      expect.anything(),
    )
  })
})

describe('chat proposal requests', () => {
  it('keeps a stable idempotency key when an apply request is retried', async () => {
    const proposal: ChatProposal = {
      proposal_id: 'proposal-1',
      thread_id: 'thread-1',
      document_id: 'document-1',
      expected_revision_id: 'revision-1',
      content: 'Updated content',
      summary: 'Update the document',
      status: 'pending',
      applied_revision_id: null,
      created_at: '2026-07-19T00:00:00Z',
      applied_at: null,
      evidence: null,
      evidence_status: 'not_recorded',
      citations: [],
      sources_retrieved: [],
      sources_retrieved_truncated: false,
    }
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify(proposal), { status: 200 }))

    await api.applyChatProposal(proposal)
    await api.applyChatProposal(proposal)

    const keys = fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'))
    expect(keys).toEqual(['chat-proposal:proposal-1', 'chat-proposal:proposal-1'])
  })
})

describe('chat effect requests', () => {
  it('binds the decision to the persisted argument digest and a stable key', async () => {
    const effect: ChatEffect = {
      effect_id: 'effect-1',
      thread_id: 'thread-1',
      requested_by: 'human:jay',
      capability_id: 'create_document',
      capability_version: 1,
      argument_digest: 'a'.repeat(64),
      preview: { title: 'Draft' },
      effect_class: 'write',
      risk: 'workspace',
      status: 'pending_approval',
      expires_at: '2026-08-23T01:00:00Z',
      resource_type: null,
      resource_id: null,
      result: null,
      failure: null,
      created_at: '2026-08-23T00:00:00Z',
      decided_at: null,
      completed_at: null,
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ effect: { ...effect, status: 'denied' }, client_result: {} }), {
        status: 200,
      }),
    )

    await api.decideChatEffect(effect, 'deny', 'Not this one')

    const call = fetchMock.mock.calls[0]
    expect(call).toBeDefined()
    const [, init] = call!
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('chat-effect:effect-1:deny')
    expect(JSON.parse(String(init?.body))).toEqual({
      verdict: 'deny',
      argument_digest: 'a'.repeat(64),
      reason: 'Not this one',
    })
  })
})

describe('projects api', () => {
  it('lists projects with parsed summary fields', async () => {
    const mockProjects = [
      {
        project_id: 'proj_123',
        name: 'Research Paper',
        description: 'Deep dive into architecture',
        brief_document_id: 'doc_brief',
        brief_document_title: 'Research Paper Brief',
        active_thread_id: 'thread_1',
        version: 1,
        document_count: 3,
        thread_count: 1,
        annotation_count: 2,
        created_by: 'human:jay',
        created_at: '2026-09-29T00:00:00Z',
        updated_at: '2026-09-29T00:00:00Z',
      },
    ]
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify(mockProjects), { status: 200 }))

    const projects = await api.listProjects()
    expect(projects).toEqual(mockProjects)
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/projects', expect.anything())
  })

  it('gets full project details including documents and layout state', async () => {
    const mockDetail = {
      project_id: 'proj_123',
      name: 'Research Paper',
      description: null,
      brief_document_id: 'doc_brief',
      brief_document_title: 'Brief',
      active_thread_id: null,
      version: 1,
      document_count: 1,
      thread_count: 0,
      annotation_count: 0,
      created_by: 'human:jay',
      created_at: '2026-09-29T00:00:00Z',
      updated_at: '2026-09-29T00:00:00Z',
      workbench_state_json: '{"schemaVersion":1}',
      documents: [
        {
          project_id: 'proj_123',
          document_id: 'doc_1',
          document_title: 'Doc 1',
          document_path: 'paper.pdf',
          content_type: 'application/pdf',
          role: 'source',
          pinned_page: 5,
          notes: 'Key methodology citation',
          current_revision_id: 'revision_1',
          updated_at: '2026-09-29T00:00:00Z',
          created_at: '2026-09-29T00:00:00Z',
        },
      ],
      threads: [],
      annotations: [],
    }
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(mockDetail), { status: 200 }))

    const detail = await api.getProject('proj_123')
    expect(detail.name).toBe('Research Paper')
    expect(detail.documents).toHaveLength(1)
    expect(detail.documents[0]?.role).toBe('source')
    expect(detail.documents[0]?.pinned_page).toBe(5)
  })

  it('creates a project with brief generation requested', async () => {
    const mockCreated = {
      project_id: 'proj_new',
      name: 'New Investigation',
      description: 'Project description',
      brief_document_id: 'doc_auto_brief',
      brief_document_title: 'New Investigation Brief',
      active_thread_id: null,
      version: 1,
      document_count: 1,
      thread_count: 0,
      annotation_count: 0,
      created_by: 'human:jay',
      created_at: '2026-09-29T00:00:00Z',
      updated_at: '2026-09-29T00:00:00Z',
      workbench_state_json: null,
      documents: [],
      threads: [],
      annotations: [],
    }
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify(mockCreated), { status: 200 }))

    const result = await api.createProject({
      name: 'New Investigation',
      description: 'Project description',
      create_brief: true,
    })

    expect(result.project_id).toBe('proj_new')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/projects',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          name: 'New Investigation',
          description: 'Project description',
          create_brief: true,
        }),
      }),
    )
  })

  it('requests and parses document backlinks', async () => {
    const mockSummary = {
      document_id: 'doc-source',
      title: 'Referring Note',
      content_type: 'text/markdown',
      path: 'notes/referring.md',
      current_revision_id: 'rev-1',
      content_hash: 'hash-1',
      size_bytes: 42,
      materialization_state: 'clean',
      file_hash: null,
      deleted: false,
      created_by: 'user-1',
      created_at: '2026-09-30T00:00:00Z',
      updated_at: '2026-09-30T00:00:00Z',
      updated_by: 'user-1',
      updated_by_name: 'User One',
      revision_summary: null,
      category: null,
      metadata_version: 1,
      trust_level: 'untrusted',
      trust_version: 1,
      tags: [],
      search_snippet: '… links to [Target](sangam://document/doc-target) …',
      pdf_page_count: null,
      pdf_extraction_status: null,
      pdf_extraction_error: null,
      supersedes_document_id: null,
    }
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify([mockSummary]), { status: 200 }))

    const result = await api.getBacklinks('doc-target')
    expect(result).toHaveLength(1)
    expect(result[0]?.document_id).toBe('doc-source')
    expect(result[0]?.search_snippet).toContain('links to [Target]')
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/documents/doc-target/backlinks', expect.anything())
  })
})

describe('saved view requests', () => {
  it('sends snake_case filters and reads them back as client filters', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          view_id: 'view-1',
          name: 'PDFs',
          filters: { query: 'memory', sort: 'updated', tag_id: null, content_type: 'application/pdf' },
          created_by: 'human:jay',
          created_at: '2026-10-01T00:00:00Z',
          updated_at: '2026-10-01T00:00:00Z',
        }),
        { status: 200 },
      ),
    )
    const view = await api.saveView('PDFs', {
      query: 'memory',
      sort: 'updated',
      contentType: 'application/pdf',
    })
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      name: 'PDFs',
      filters: { query: 'memory', sort: 'updated', tag_id: null, content_type: 'application/pdf' },
    })
    expect(view.filters).toEqual({
      query: 'memory',
      sort: 'updated',
      tagId: undefined,
      contentType: 'application/pdf',
    })
  })
})

describe('document creation idempotency', () => {
  it('forwards the specified idempotency key on create retry', async () => {
    const doc = {
      document_id: 'doc-1',
      title: 'Untitled document',
      path: null,
      content: '# Untitled document\n\n',
      content_type: 'text/markdown',
      current_revision_id: 'rev-1',
      content_hash: 'hash',
      size_bytes: 18,
      materialization_state: 'none',
      file_hash: null,
      deleted: false,
      created_by: 'human:test',
      created_at: '2026-07-19T00:00:00Z',
      updated_at: '2026-07-19T00:00:00Z',
      updated_by: 'human:test',
      updated_by_name: 'Test',
      revision_summary: '',
      category: null,
      metadata_version: 1,
      trust_level: 'untrusted',
      trust_version: 1,
      tags: [],
      search_snippet: null,
      pdf_page_count: null,
      pdf_extraction_status: null,
      pdf_extraction_error: null,
      supersedes_document_id: null,
    }
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify(doc), { status: 200 }))

    await api.createDocument('Untitled document', undefined, 'text/markdown', undefined, 'key-retry-1')
    await api.createDocument('Untitled document', undefined, 'text/markdown', undefined, 'key-retry-1')

    const keys = fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'))
    expect(keys).toEqual(['key-retry-1', 'key-retry-1'])
  })
})

describe('chat skills requests', () => {
  it('lists chat skills and registers a skill', async () => {
    const skill = {
      skill_id: 'human:jay:user:code-review',
      document_id: 'doc-123',
      name: 'code-review',
      description: 'Review code',
      project_id: null,
      origin: 'personal',
      current_revision_id: 'rev-1',
      has_scripts: false,
      valid: true,
      diagnostics: [],
    }
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify([skill]), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(skill), { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))

    const listed = await api.listChatSkills()
    expect(listed).toHaveLength(1)
    expect(listed[0]!.name).toBe('code-review')

    const registered = await api.registerChatSkill('doc-123')
    expect(registered.skill_id).toBe('human:jay:user:code-review')

    await expect(api.unregisterChatSkill('human:jay:user:code-review')).resolves.toBeUndefined()
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
})

describe('open chat proposals', () => {
  it('asks the server only for proposals that still need a decision', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('[]', { status: 200 }))

    await expect(api.listOpenChatProposals('doc-1', 'thread-1')).resolves.toEqual([])

    expect(String(fetchMock.mock.calls[0]![0])).toMatch(
      /\/chat\/proposals\?status=pending&status=stale&document_id=doc-1&thread_id=thread-1$/,
    )
  })
})

describe('contract-derived schemas', () => {
  const folder = {
    folder_id: 'folder-1',
    path: 'notes',
    name: 'notes',
    category: null,
    metadata_version: 1,
    tags: [],
    document_count: 0,
    created_at: '2026-07-19T00:00:00Z',
    updated_at: '2026-07-19T00:00:00Z',
  }

  it('applies value limits that only the contract states', () => {
    expect(pdfRectSchema.safeParse({ x: 0.1, y: 0.2, width: 0.3, height: 0.4 }).success).toBe(true)
    expect(pdfRectSchema.safeParse({ x: 1.5, y: 0.2, width: 0.3, height: 0.4 }).success).toBe(false)
    expect(folderSchema.safeParse({ ...folder, metadata_version: 1.5 }).success).toBe(false)
  })

  it('keeps response fields required where the contract lists them as optional', () => {
    expect(folderSchema.safeParse(folder).success).toBe(true)
    expect(folderSchema.safeParse({ ...folder, tags: undefined }).success).toBe(false)
  })

  it('fills collections the workbench reads when a publication omits them', () => {
    const publication = publicationSchema.parse({
      publication_id: 'publication-1',
      document_id: 'document-1',
      document_title: 'Guide',
      document_path: null,
      slug: 'guide',
      access_policy: 'private',
      version: 1,
      active: true,
      has_active_token: false,
      created_by: 'user:owner',
      updated_by: 'user:owner',
      created_at: '2026-07-19T00:00:00Z',
      updated_at: '2026-07-19T00:00:00Z',
      url: '/p/guide',
      revision_id: 'revision-1',
      document_revision_id: 'revision-1',
    })
    expect(publication.evidence).toEqual([])
    expect(publication.app_manifest).toBeNull()
  })
})
