import { describe, expect, it } from 'vitest'
import type { ActivityFilters, SearchFilters } from './api'
import { queryKeys } from './queryKeys'

describe('queryKeys', () => {
  it('produces the activity keys', () => {
    const filters: ActivityFilters = { actorId: 'a' }
    expect(queryKeys.activity.root).toEqual(['activity'])
    expect(queryKeys.activity.list(filters, 2, 3)).toEqual(['activity', filters, 2, 3])
    expect(queryKeys.activity.filterDirectory).toEqual(['activity-filter-directory'])
    expect(queryKeys.activity.summaryRoot).toEqual(['activity-summary'])
    expect(queryKeys.activity.summary(filters, 4)).toEqual(['activity-summary', filters, 4])
    expect(queryKeys.activity.accessHealth).toEqual(['activity-summary', 'access-health'])
  })

  it('produces the agent token and settings keys', () => {
    expect(queryKeys.agentTokens.root).toEqual(['agent-tokens'])
    expect(queryKeys.mcpSettings.root).toEqual(['mcp-settings'])
    expect(queryKeys.htmlJavascriptSettings.root).toEqual(['html-javascript-settings'])
    expect(queryKeys.health.root).toEqual(['health'])
    expect(queryKeys.backups.root).toEqual(['backups'])
    expect(queryKeys.reconciliation.root).toEqual(['reconciliation'])
    expect(queryKeys.savedViews.root).toEqual(['saved-views'])
    expect(queryKeys.tags.root).toEqual(['tags'])
    expect(queryKeys.trash.root).toEqual(['trash'])
    expect(queryKeys.folders.root).toEqual(['folders'])
  })

  it('produces the annotation keys', () => {
    expect(queryKeys.annotations.root).toEqual(['annotations'])
    expect(queryKeys.annotations.forDocument('d1')).toEqual(['annotations', 'd1'])
    expect(queryKeys.annotations.list('d1', 'q')).toEqual(['annotations', 'd1', 'q'])
    expect(queryKeys.annotations.historyRoot).toEqual(['annotation-history'])
    expect(queryKeys.annotations.history('a1')).toEqual(['annotation-history', 'a1'])
  })

  it('produces the assignment keys', () => {
    expect(queryKeys.assignments.root).toEqual(['assignments'])
    expect(queryKeys.assignments.forProject('p1')).toEqual(['assignments', 'p1'])
    expect(queryKeys.assignments.detailRoot).toEqual(['assignment'])
    expect(queryKeys.assignments.detail('x1')).toEqual(['assignment', 'x1'])
    expect(queryKeys.assignments.forDocumentRoot).toEqual(['document-assignments'])
    expect(queryKeys.assignments.forDocument('d1')).toEqual(['document-assignments', 'd1'])
  })

  it('produces the chat keys', () => {
    expect(queryKeys.chat.config).toEqual(['chat-config'])
    expect(queryKeys.chat.connections).toEqual(['chat-connections'])
    expect(queryKeys.chat.models).toEqual(['chat-models'])
    expect(queryKeys.chat.profileRoot).toEqual(['chat-profile'])
    expect(queryKeys.chat.profile('p1')).toEqual(['chat-profile', 'p1'])
    expect(queryKeys.chat.profileAppliedRoot).toEqual(['chat-profile-applied'])
    expect(queryKeys.chat.profileApplied('t1')).toEqual(['chat-profile-applied', 't1'])
    expect(queryKeys.chat.skillsRoot).toEqual(['chat-skills'])
    expect(queryKeys.chat.skills('p1')).toEqual(['chat-skills', 'p1'])
    expect(queryKeys.chat.memoryRoot).toEqual(['chat-memory'])
    expect(queryKeys.chat.memory('p1', 20)).toEqual(['chat-memory', 'p1', 20])
    expect(queryKeys.chat.task('t1')).toEqual(['chat-task', 't1'])
    expect(queryKeys.chat.source('t1', 'i1', 0)).toEqual(['chat-source', 't1', 'i1', 0])
    expect(queryKeys.chat.effects('t1')).toEqual(['chat-effects', 't1'])
    expect(queryKeys.chat.effectsSummary('t1')).toEqual(['chat-effects-summary', 't1'])
    expect(queryKeys.chat.proposalsRoot).toEqual(['chat-proposals'])
    expect(queryKeys.chat.workspaceReviewProposals).toEqual(['chat-proposals', 'workspace-review'])
    expect(queryKeys.chat.proposals('d1', 't1')).toEqual(['chat-proposals', 'd1', 't1'])
    expect(queryKeys.chat.proposals(null, null)).toEqual(['chat-proposals', null, null])
  })

  it('produces the document keys', () => {
    expect(queryKeys.document.root).toEqual(['document'])
    expect(queryKeys.document.detail('d1')).toEqual(['document', 'd1'])
    expect(queryKeys.document.review('d1')).toEqual(['document', 'd1', 'review'])
    expect(queryKeys.document.revisionReview('d1', 'r1')).toEqual([
      'document',
      'd1',
      'revision',
      'r1',
      'review',
    ])
    expect(queryKeys.document.conflictHead('d1')).toEqual(['document-conflict-head', 'd1'])
    expect(queryKeys.document.history('d1')).toEqual(['history', 'd1'])
    expect(queryKeys.document.revision('d1', 'r1')).toEqual(['revision', 'd1', 'r1'])
    expect(queryKeys.document.projectContext('d1', 'p1', 2, 'a1')).toEqual([
      'project-document-context',
      'd1',
      'p1',
      2,
      'a1',
    ])
    expect(queryKeys.backlinks.forDocument('d1')).toEqual(['backlinks', 'd1'])
  })

  it('produces the document collection keys', () => {
    const filters: SearchFilters = { query: 'x', sort: 'relevance' }
    expect(queryKeys.documents.root).toEqual(['documents'])
    expect(queryKeys.documents.all).toEqual(['documents', 'all'])
    expect(queryKeys.documents.tree).toEqual(['documents', 'tree'])
    expect(queryKeys.documents.welcome).toEqual(['documents', 'welcome'])
    expect(queryKeys.documents.searchPanel(filters)).toEqual(['documents', 'search-panel', filters])
    expect(queryKeys.documents.comments('d1')).toEqual(['documents', 'd1', 'comments'])
  })

  it('produces the karakeep keys', () => {
    expect(queryKeys.karakeep.health).toEqual(['karakeep', 'health'])
    expect(queryKeys.karakeep.imports).toEqual(['karakeep', 'imports'])
    expect(queryKeys.karakeep.bookmarksRoot).toEqual(['karakeep', 'bookmarks'])
    expect(queryKeys.karakeep.bookmarks('q')).toEqual(['karakeep', 'bookmarks', 'q'])
    expect(queryKeys.karakeep.import('i1')).toEqual(['karakeep', 'import', 'i1'])
  })

  it('produces the project keys', () => {
    expect(queryKeys.projects.root).toEqual(['projects'])
    expect(queryKeys.projects.detailRoot).toEqual(['project'])
    expect(queryKeys.projects.detail('p1')).toEqual(['project', 'p1'])
    expect(queryKeys.projects.briefing('p1')).toEqual(['project-briefing', 'p1'])
    expect(queryKeys.projects.availableThreads).toEqual(['project-available-threads'])
    expect(queryKeys.projects.availableAnnotations('p1', 3)).toEqual([
      'project-available-annotations',
      'p1',
      3,
    ])
    expect(queryKeys.projects.draftsContent('p1', 'a:b')).toEqual(['project-drafts-content', 'p1', 'a:b'])
  })

  it('produces the publication and preview keys', () => {
    expect(queryKeys.publications.root).toEqual(['publications'])
    expect(queryKeys.publications.forDocumentRoot).toEqual(['publication'])
    expect(queryKeys.publications.forDocument('d1')).toEqual(['publication', 'd1'])
    expect(queryKeys.publications.contentRoot).toEqual(['publication-content'])
    expect(queryKeys.publications.content('s', 'r', 't')).toEqual(['publication-content', 's', 'r', 't'])
    expect(queryKeys.trustedPreview.root).toEqual(['trusted-preview'])
    expect(queryKeys.trustedPreview.grant('d1', 'r1', 2)).toEqual(['trusted-preview', 'd1', 'r1', 2])
  })
})
