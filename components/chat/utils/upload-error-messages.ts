import type { UploadError } from "@/lib/file-utils";
import { MAX_FILE_SIZE_BYTES } from "@/lib/file-utils";

export type UploadErrorTranslator = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/**
 * Returns a translated user-friendly message for an upload error.
 * Use in React: getUploadErrorMessage(error, useTranslations("Chat")).
 */
export function getUploadErrorMessage(
  error: UploadError,
  t: UploadErrorTranslator,
): string {
  const T = (key: string, params?: Record<string, string | number>) =>
    t(`Upload.${key}`, params);

  switch (error._tag) {
    case "NoFiles":
      return T("noFiles");

    case "TooManyFiles":
      return T("tooManyFiles", {
        requested: error.requested,
        alreadyAttached: error.alreadyAttached,
        limit: error.limit,
      });

    case "UnsupportedTypes":
      return T("unsupportedTypes", {
        fileNames: error.files.map((f) => f.name).join(", "),
      });

    case "FileTooLarge": {
      const limitBytes = error.files[0]?.limit ?? MAX_FILE_SIZE_BYTES;
      const maxSizeMb = limitBytes / (1024 * 1024);
      return T("fileTooLarge", {
        fileNames: error.files.map((f) => f.name).join(", "),
        maxSizeMb,
      });
    }

    case "NetworkError":
      return T("networkError", { fileName: error.fileName });

    case "Timeout":
      return T("timeout", {
        fileName: error.fileName,
        duration: error.duration,
      });

    case "InvalidResponse":
      return T("invalidResponse", { fileName: error.fileName });

    case "Unknown":
      return T("unknown", {
        fileName: error.fileName,
        reason: error.reason,
      });

    case "HttpError": {
      const statusText = error.statusText
        ? ` (${error.statusText})`
        : "";
      if (error.bodyText && error.bodyText.length > 20) {
        return error.bodyText;
      }
      return T("httpError", {
        fileName: error.fileName,
        status: error.status,
        statusText,
      });
    }

    case "ServerFailure":
      if (error.error && error.error.length > 20) {
        return error.error;
      }
      return T("serverFailure", { fileName: error.fileName });
  }
}
