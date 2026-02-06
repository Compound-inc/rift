"use client";

import { useTranslations } from "next-intl";
import { Progress } from "@/components/ai/ui/progress";

interface QuotaData {
  currentUsage: number;
  limit: number;
  quotaConfigured: boolean;
}

export function QuotaUsageDisplay({
  currentUsage,
  limit,
  quotaConfigured,
}: QuotaData) {
  const t = useTranslations("Settings.Usage");
  if (!quotaConfigured) {
    return (
      <p className="text-sm text-gray-500 dark:text-text-muted">
        {t("noSubscription")}
      </p>
    );
  }

  return (
    <p className="text-2xl font-bold text-gray-900 dark:text-white">
      {t("used", { used: currentUsage, limit })}
    </p>
  );
}

export function QuotaRemainingDisplay({
  currentUsage,
  limit,
  quotaConfigured,
}: QuotaData) {
  const t = useTranslations("Settings.Usage");
  if (!quotaConfigured) {
    return null;
  }

  const remaining = limit - currentUsage;

  return (
    <p className="text-sm font-medium text-gray-500 dark:text-text-muted">
      {t("remaining", { count: remaining })}
    </p>
  );
}

export function QuotaProgressDisplay({
  currentUsage,
  limit,
  quotaConfigured,
}: QuotaData) {
  const t = useTranslations("Settings.Usage");
  if (!quotaConfigured) {
    return null;
  }

  const percentage = limit > 0 ? Math.min((currentUsage / limit) * 100, 100) : 0;

  return (
    <>
      <Progress value={percentage} className="w-full h-2 [&>div]:bg-accent" />
      <p className="text-xs text-gray-500 dark:text-text-muted">
        {t("percentUsed", { percent: percentage.toFixed(0) })}
      </p>
    </>
  );
}

function formatDate(timestamp: number | undefined, notAvailable: string): string {
  if (!timestamp) return notAvailable;
  const date = new Date(timestamp);
  return date.toLocaleDateString("es-MX", { 
    day: 'numeric', 
    month: 'long', 
    year: 'numeric' 
  });
}

export function ResetDateDisplay({ nextResetDate }: { nextResetDate?: number }) {
  const t = useTranslations("Settings.Usage");
  return (
    <p className="text-gray-500 dark:text-text-muted text-sm leading-5 mt-1">
      {formatDate(nextResetDate, t("notAvailable"))}
    </p>
  );
}
