import { queryOptions } from '@tanstack/react-query'
import { api } from './api'
import { queryKeys } from './queryKeys'

/** Access health ignores activity filters, so an empty window avoids aggregating the whole ledger. */
export const accessHealthQuery = queryOptions({
  queryKey: queryKeys.activity.accessHealth,
  queryFn: async () => (await api.activitySummary({ since: new Date().toISOString() })).access_health,
})
