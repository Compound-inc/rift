"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useCustomer, useEntity } from "autumn-js/react";
import { useAuth } from "@/components/auth/auth-context";
import { useOrgContext } from "@/contexts/org-context";
import {
  type AutumnFeature,
  mapAutumnToQuotaInfo,
} from "@/lib/autumn-quota";
import { ensureEnterpriseEntity } from "@/actions/ensureEnterpriseEntity";
import { QuotaCard } from "./QuotaCard";
import { UsageSkeleton } from "./UsageSkeleton";

function UsageError({ message }: { message: string }) {
  return (
    <div className="p-6 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-900/50">
      <p className="text-sm text-red-700 dark:text-red-400">{message}</p>
    </div>
  );
}

function isEntityNotFoundError(error: { message?: string } | null | undefined): boolean {
  if (!error?.message) return false;
  const m = error.message;
  return m.includes("not found") && (m.includes("Entity") || m.includes("entity"));
}

export function UsageDataClient() {
  const t = useTranslations("Settings.Usage");
  const { orgInfo, isLoading: orgLoading } = useOrgContext();
  const { user } = useAuth();
  const plan = orgInfo?.plan ?? null;
  const isEnterprise = plan === "enterprise";

  const { customer, isLoading: customerLoading } = useCustomer();
  const entityId = isEnterprise && user?.id ? user.id : null;
  const { entity: entityData, isLoading: entityLoading, error: entityError, refetch: entityRefetch } = useEntity(entityId);

  const [ensureInProgress, setEnsureInProgress] = useState(false);
  const [seatLimitReached, setSeatLimitReached] = useState(false);
  const [ensureFailed, setEnsureFailed] = useState(false);
  const ensureTriggeredRef = useRef(false);

  const runEnsure = useCallback(async () => {
    if (ensureTriggeredRef.current) return;
    ensureTriggeredRef.current = true;
    setEnsureInProgress(true);
    setSeatLimitReached(false);
    setEnsureFailed(false);
    const result = await ensureEnterpriseEntity();
    setEnsureInProgress(false);
    if (result.ok) {
      entityRefetch();
      return;
    }
    if (result.reason === "seat_limit") {
      setSeatLimitReached(true);
      return;
    }
    setEnsureFailed(true);
  }, [entityRefetch]);

  const hasEntityNotFoundError = entityError != null && isEntityNotFoundError(entityError);
  const noEntityDataAfterLoad = !entityLoading && entityData == null && entityId != null;
  const shouldEnsureEntity = hasEntityNotFoundError || noEntityDataAfterLoad;

  useEffect(() => {
    if (!isEnterprise || !entityId) return;
    if (ensureInProgress || seatLimitReached || ensureFailed) return;
    if (shouldEnsureEntity) {
      runEnsure();
    }
  }, [isEnterprise, entityId, ensureInProgress, seatLimitReached, ensureFailed, shouldEnsureEntity, runEnsure]);

  const loading =
    orgLoading ||
    (isEnterprise && !user?.id) ||
    (isEnterprise ? entityLoading || ensureInProgress : customerLoading);

  if (loading) {
    return <UsageSkeleton />;
  }

  if (isEnterprise) {
    if (seatLimitReached) {
      return <UsageError message={t("seatLimitError")} />;
    }
    if (ensureFailed) {
      return <UsageError message={t("dataError")} />;
    }
    const features = entityData?.features as Record<string, AutumnFeature> | undefined;
    const info = mapAutumnToQuotaInfo(features);
    return (
      <>
        <div className="grid gap-6 md:grid-cols-2">
          <QuotaCard type="standard" data={info.standard} />
          <QuotaCard type="premium" data={info.premium} />
        </div>
        <QuotaCard type="reset" nextResetDate={info.nextResetDate} />
      </>
    );
  }

  if (!customer) {
    return <UsageError message={t("dataError")} />;
  }

  const features = customer.features as Record<string, AutumnFeature> | undefined;
  const info = mapAutumnToQuotaInfo(features);

  return (
    <>
      <div className="grid gap-6 md:grid-cols-2">
        <QuotaCard type="standard" data={info.standard} />
        <QuotaCard type="premium" data={info.premium} />
      </div>
      <QuotaCard type="reset" nextResetDate={info.nextResetDate} />
    </>
  );
}
