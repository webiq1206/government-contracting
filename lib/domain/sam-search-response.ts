/** Shared by the live search and the connection check. A gateway can
 * return an HTML error or an error envelope with a successful HTTP status. */
export const SAM_SEARCH_HEADERS = {
  Accept: "application/json",
  "User-Agent": "BrostCo/1.0 (+https://brostco.com)",
};

export function validSamSearch(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { totalRecords, opportunitiesData, error, errorCode } = value as Record<string, unknown>;
  if (error || errorCode) return false;
  const count = typeof totalRecords === "string" && /^\d+$/.test(totalRecords)
    ? Number(totalRecords) : totalRecords;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return false;
  if (count === 0 && opportunitiesData == null) return true;
  return Array.isArray(opportunitiesData) && opportunitiesData.length <= count &&
    opportunitiesData.every(item => item != null && typeof item === "object" && !Array.isArray(item));
}

export function samSearchFailure(status?: number): string {
  if (status === 401 || status === 403) return `SAM.gov rejected this key for search (HTTP ${status}). Check the key and its access in SAM.gov.`;
  if (status === 429) return "SAM.gov reached a request rate limit (HTTP 429). Wait for the limit to reset before testing again.";
  return status ? `SAM.gov search failed (HTTP ${status}).` : "SAM.gov search could not be verified. Check the next scheduled search.";
}
