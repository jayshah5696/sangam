import { queryOptions } from '@tanstack/react-query'
import { api } from './api'
import { queryKeys } from './queryKeys'

/** Access health is independent of the activity date range. */
export const accessHealthQuery = queryOptions({
  queryKey: queryKeys.activity.accessHealth,
  queryFn: async () => {
    const instant = new Date().toISOString()
    return (await api.activitySummary({ since: instant, until: instant })).access_health
  },
})
