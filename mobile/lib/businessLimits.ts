import type { PlanCode } from '../hooks/api/useSubscription'

export function businessLimit(planCode: PlanCode | undefined | null): number {
  if (planCode === 'enterprise') return Infinity
  if (planCode === 'premium') return 5
  return 1
}

export function canCreateBusiness(
  planCode: PlanCode | undefined | null,
  currentCount: number,
): boolean {
  return currentCount < businessLimit(planCode)
}
