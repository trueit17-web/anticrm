// The holiday decorations run from 1 December to 14 January.
export function isNewYearSeason(now = new Date()): boolean {
  return now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= 14);
}
