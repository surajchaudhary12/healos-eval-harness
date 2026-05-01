export function pendingCaseIds(allCaseIds: string[], completedCaseIds: Set<string>): string[] {
  return allCaseIds.filter((caseId) => !completedCaseIds.has(caseId));
}

export function shouldReuseCachedResult(force: boolean, cachedResultId: string | null | undefined): boolean {
  return !force && Boolean(cachedResultId);
}
