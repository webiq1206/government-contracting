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

/**
 * SAM.gov gateway code for a key the API will not accept. It can arrive with
 * HTTP 401 or 403, and some gateway envelopes carry it on another status.
 */
export const SAM_INVALID_CREDENTIALS_CODE = "900901";

function samAuthText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function samBodyLooksLikeInvalidCredentials(body: unknown): boolean {
  if (body == null) return false;
  if (typeof body === "string") {
    return /900901|invalid credentials/i.test(body);
  }
  if (typeof body !== "object" || Array.isArray(body)) return false;
  const rec = body as Record<string, unknown>;
  const nested = rec.error && typeof rec.error === "object" && !Array.isArray(rec.error)
    ? rec.error as Record<string, unknown>
    : null;
  const codes = [rec.code, rec.errorCode, rec.error_code, nested?.code, nested?.errorCode]
    .map(samAuthText);
  if (codes.some((code) => code === SAM_INVALID_CREDENTIALS_CODE)) return true;
  const messages = [rec.message, rec.description, rec.error, rec.errorMessage, nested?.message, nested?.description]
    .map(samAuthText)
    .join(" ");
  return /invalid credentials/i.test(messages);
}

/** True when SAM.gov refused the saved key. Retrying the same key will not help. */
export function isSamAuthFailure(status?: number, body?: unknown): boolean {
  if (status === 401 || status === 403) return true;
  return samBodyLooksLikeInvalidCredentials(body);
}

/** Status the rest of the pipeline should treat as the auth refusal. */
export function samAuthStatus(status?: number, body?: unknown): number | undefined {
  if (!isSamAuthFailure(status, body)) return status;
  return status === 403 ? 403 : 401;
}
