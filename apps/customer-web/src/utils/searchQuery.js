export const SEARCH_MAX_QUERY_LENGTH = 100;
export const SEARCH_MAX_PAGE = 500;

export function normalizeSearchQuery(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ").slice(0, SEARCH_MAX_QUERY_LENGTH).trimEnd();
}
