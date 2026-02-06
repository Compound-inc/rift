"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Authenticated, Unauthenticated, AuthLoading } from "convex/react";
import { useHasPermission } from "@/lib/permissions-client";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { BillingContent } from "./BillingContent";
import { BillingSkeleton } from "./BillingSkeleton";

export default function BillingPage() {
  const t = useTranslations("Settings.Pages");
  const router = useRouter();
  const canManageBilling = useHasPermission("MANAGE_BILLING");

  // Redirect if user doesn't have permission
  useEffect(() => {
    if (!canManageBilling) {
      router.replace("/settings/profile");
    }
  }, [canManageBilling, router]);

  return (
    <div className="py-6 px-4 md:py-12 md:px-12 flex flex-col max-w-4xl min-w-0 md:min-w-[520px] w-full min-h-full box-border">
      <SettingsSection
        title={t("billingTitle")}
        description={t("billingDescription")}
      >
        <AuthLoading>
          <BillingSkeleton />
        </AuthLoading>

        <Authenticated>
          {canManageBilling ? (
            <BillingContent />
          ) : (
            <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
              <p className="text-sm text-gray-500 dark:text-text-muted">
                {t("noAuditPermission")}
              </p>
            </div>
          )}
        </Authenticated>

        <Unauthenticated>
          <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
            <p className="text-sm text-gray-500 dark:text-text-muted">
              {t("signInRequired")}
            </p>
          </div>
        </Unauthenticated>
      </SettingsSection>
    </div>
  );
}

