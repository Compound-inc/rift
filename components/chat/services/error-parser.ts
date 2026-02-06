import { Effect } from "effect";
import {
  QuotaExceededError,
  NoSubscriptionError,
  SeatLimitError,
  AbortError,
  NetworkError,
  ServerError,
  type ChatError,
  type ChatErrorTranslator,
} from "../errors";

// ============================================================================
// Server Error Response Types
// ============================================================================

type ErrorCode =
  | "VALIDATION_ERROR"
  | "REGENERATE_ERROR"
  | "AUTH_ERROR"
  | "NO_ORGANIZATION"
  | "NO_SUBSCRIPTION"
  | "SEAT_LIMIT"
  | "QUOTA_EXCEEDED"
  | "ABORTED"
  | "MODEL_ERROR"
  | "TOOL_ERROR"
  | "TIMEOUT"
  | "PROVIDER_ERROR"
  | "INTERNAL_ERROR"
  | "DATABASE_ERROR";

interface ServerErrorResponse {
  errorCode: ErrorCode;
  error?: string;
  message?: string;
  quotaType?: "standard" | "premium";
  quotaInfo?: {
    currentUsage: number;
    limit: number;
  };
  otherQuotaInfo?: {
    currentUsage: number;
    limit: number;
  };
  requestId?: string;
}

// ============================================================================
// Error Parsing
// ============================================================================

/**
 * Attempts to parse JSON from an error message.
 */
const tryParseJson = (message: string): ServerErrorResponse | null => {
  try {
    const parsed = JSON.parse(message);
    if (parsed && typeof parsed === "object" && "errorCode" in parsed) {
      return parsed as ServerErrorResponse;
    }
  } catch {
  }

  // Try to find JSON object in the message
  const jsonMatch = message.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed && typeof parsed === "object" && "errorCode" in parsed) {
        return parsed as ServerErrorResponse;
      }
    } catch {
    }
  }

  return null;
};

// ============================================================================
// Main Parser
// ============================================================================

export type ParsedServerError =
  | QuotaExceededError
  | NoSubscriptionError
  | SeatLimitError
  | AbortError
  | NetworkError
  | ServerError;

/**
 * Parse a server error into a typed ChatError.
 * When `t` is provided (e.g. useTranslations("Chat")), fallback messages are translated.
 */
export const parseServerError = (
  error: Error,
  t?: ChatErrorTranslator,
): Effect.Effect<ParsedServerError, never> =>
  Effect.sync(() => {
    const message = error.message;
    const E = (key: string, params?: Record<string, string>) =>
      t ? t(`Errors.${key}`, params) : getFallback(key);

    // Check for abort by message content (happens before JSON response)
    if (message.includes("aborted") || message.includes("cancelled")) {
      return new AbortError({ message: E("abort") });
    }

    // Try to parse the server response
    const response = tryParseJson(message);

    if (response) {
      switch (response.errorCode) {
        case "ABORTED":
          return new AbortError({ message: E("abort") });

        case "NO_SUBSCRIPTION":
          return new NoSubscriptionError({
            message: t ? E("noSubscription") : (response.message || getFallback("noSubscription")),
          });

        case "SEAT_LIMIT":
          return new SeatLimitError({
            message: t ? E("seatLimit") : (response.message || getFallback("seatLimit")),
          });

        case "QUOTA_EXCEEDED":
          return new QuotaExceededError({
            quotaType: response.quotaType || "standard",
            message: t ? E("quotaExceeded") : (response.message || getFallback("quotaExceeded")),
            currentUsage: response.quotaInfo?.currentUsage ?? 0,
            limit: response.quotaInfo?.limit ?? 0,
            otherTypeUsage: response.otherQuotaInfo?.currentUsage ?? 0,
            otherTypeLimit: response.otherQuotaInfo?.limit ?? 0,
          });

        case "TIMEOUT":
          return new ServerError({
            message: response.error || response.message || E("timeout"),
            cause: error,
          });

        case "NO_ORGANIZATION":
          return new ServerError({
            message: response.error || response.message || E("noOrganization"),
            cause: error,
          });

        case "INTERNAL_ERROR":
        case "DATABASE_ERROR":
          return new ServerError({
            message: response.error || response.message || E("internalError"),
            cause: error,
          });

        case "PROVIDER_ERROR":
        case "MODEL_ERROR":
        case "TOOL_ERROR":
        case "VALIDATION_ERROR":
        case "REGENERATE_ERROR":
        case "AUTH_ERROR":
          return new ServerError({
            message: response.error || response.message || E("serverErrorGeneric"),
            cause: error,
          });

        default:
          return new NetworkError({
            message: response.error || response.message || E("errorOccurred"),
            cause: error,
          });
      }
    }

    return new NetworkError({
      message: error.message || E("errorOccurred"),
      cause: error,
    });
  });

function getFallback(key: string): string {
  const fallbacks: Record<string, string> = {
    abort: "Operation cancelled.",
    noSubscription: "No active subscription",
    seatLimit:
      "Your organization has reached the maximum number of users. Contact your organization administrators to increase the user limit.",
    quotaExceeded: "Message quota exceeded",
    timeout: "Request timed out. Please try again.",
    noOrganization: "No organization found. Please join or create one.",
    internalError: "An internal error occurred",
    serverErrorGeneric: "A server error occurred",
    errorOccurred: "An error occurred",
  };
  return fallbacks[key] ?? "An error occurred";
}

/**
 * Check if an error indicates the user should be shown a quota dialog.
 */
export const isQuotaError = (
  error: ChatError
): error is QuotaExceededError => error._tag === "QuotaExceededError";

/**
 * Check if an error indicates the user has no subscription.
 */
export const isNoSubscriptionError = (
  error: ChatError
): error is NoSubscriptionError => error._tag === "NoSubscriptionError";

/**
 * Check if an error indicates the org seat limit was reached.
 */
export const isSeatLimitError = (
  error: ChatError
): error is SeatLimitError => error._tag === "SeatLimitError";

/**
 * Check if an error was caused by user abort.
 */
export const isAbortError = (error: ChatError): error is AbortError =>
  error._tag === "AbortError";

/**
 * Check if an error is a server error.
 */
export const isServerError = (error: ChatError): error is ServerError =>
  error._tag === "ServerError";

/**
 * Determines if an error should show a toast notification.
 */
export const shouldShowErrorToast = (error: ChatError): boolean => {
  switch (error._tag) {
    case "AbortError":
      return false; // Don't show toast for user-cancelled operations
    case "QuotaExceededError":
    case "NoSubscriptionError":
      return false;
    case "SeatLimitError":
      return true;
    case "ServerError":
    case "NetworkError":
    case "MessageSubmitError":
    case "StateUpdateError":
      return true;
  }
};
