"use client";

import { useState, useEffect } from "react";
import { useTranslations } from "next-intl";
import { Authenticated, Unauthenticated, AuthLoading } from "convex/react";
import { useAuth as useWorkOSAuth } from "@workos-inc/authkit-nextjs/components";
import { SettingsSection } from "@/components/settings/SettingsSection";
import { DomainSsoWidget } from "@/components/settings/widgets/DomainSsoWidget";
import { Flex } from "@radix-ui/themes";
import { AdminPortalSsoConnection, WorkOsWidgets } from "@workos-inc/widgets";
import { useHasPermission } from "@/lib/permissions-client";
import { useQuery, useConvexAuth } from "convex/react";
import { api } from "@/convex/_generated/api";
import { getWorkOSWidgetToken } from "@/actions/getWorkOSWidgetToken";

function UpgradeBanner() {
  const t = useTranslations("Settings.Pages");
  return (
    <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
      <p className="text-sm text-gray-500 dark:text-text-muted mb-4">
        {t("domainSsoContact")}
      </p>
      <a
        href="mailto:features@rift.mx"
        className="inline-flex h-9 items-center rounded-md bg-accent px-3 text-sm font-medium text-white hover:bg-accent-strong transition-colors cursor-pointer"
      >
        {t("domainSsoContactButton")}
      </a>
    </div>
  );
}

export default function DomainSsoPage() {
  const t = useTranslations("Settings.Pages");
  return (
    <div className="py-6 px-4 md:py-12 md:px-12 flex flex-col max-w-4xl min-w-0 md:min-w-[520px] w-full min-h-full box-border">
      {/* Domain Verification Section */}
      <SettingsSection
        title={t("domainVerificationTitle")}
        description={t("domainVerificationDescription")}
      >
        <AuthLoading>
          {null}
        </AuthLoading>

        <Authenticated>
          <DomainVerificationContent />
        </Authenticated>

        <Unauthenticated>
          <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
            <p className="text-sm text-gray-500 dark:text-text-muted">
              {t("signInRequired")}
            </p>
          </div>
        </Unauthenticated>
      </SettingsSection>

      {/* SSO Connections Section */}
      <div className="mt-8">
        <SettingsSection
          title={t("ssoConnectionsTitle")}
          description={t("ssoConnectionsDescription")}
        >
          <AuthLoading>
            {null}
          </AuthLoading>

          <Authenticated>
            <SsoConnectionsContent />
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
    </div>
  );
}

function DomainVerificationContent() {
  const t = useTranslations("Settings.Pages");
  const { user, organizationId } = useWorkOSAuth();
  const { isAuthenticated } = useConvexAuth();
  const userHasPermission = useHasPermission("WIDGETS_DOMAIN_VERIFICATION_MANAGE");
  const [authTokenPromise, setAuthTokenPromise] = useState<Promise<string | null> | null>(null);

  // Fetch plan info using useQuery
  const planInfo = useQuery(
    api.organizations.getCurrentOrganizationPlan,
    isAuthenticated ? {} : "skip"
  );

  const isEnterprise = planInfo?.plan === "enterprise";

  // Load WorkOS widget token when enterprise plan is confirmed
  // This hook must be called before any conditional returns
  useEffect(() => {
    if (isEnterprise && user && organizationId && !authTokenPromise) {
      const promise = getWorkOSWidgetToken(
        ["widgets:domain-verification:manage"] as const
      ).then((result) => {
        if (result.success) {
          return result.token;
        } else {
          console.error("Error al obtener el token:", result.error);
          return null;
        }
      });
      setAuthTokenPromise(promise);
    }
  }, [isEnterprise, user, organizationId, authTokenPromise]);

  if (planInfo === undefined) {
    return null;
  }

  if (!userHasPermission) {
    return (
      <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
        <p className="text-sm text-gray-500 dark:text-text-muted">
          {t("noAuditPermission")}
        </p>
      </div>
    );
  }

  if (!organizationId) {
    return (
      <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
        <p className="text-sm text-gray-500 dark:text-text-muted">
          {t("noOrganization")}
        </p>
      </div>
    );
  }

  // Now we know the plan info has loaded - check if enterprise
  if (isEnterprise) {
    if (!authTokenPromise) {
      return null;
    }
    return <DomainSsoWidget authTokenPromise={authTokenPromise} />;
  }

  // Show upgrade banner if not enterprise (only after we know for sure)
  return <UpgradeBanner />;
}

function SsoConnectionsContent() {
  const t = useTranslations("Settings.Pages");
  const { user, organizationId } = useWorkOSAuth();
  const { isAuthenticated } = useConvexAuth();
  const userHasPermission = useHasPermission("WIDGETS_DOMAIN_VERIFICATION_MANAGE");
  const [authTokenPromise, setAuthTokenPromise] = useState<Promise<string | null> | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Fetch plan info using useQuery
  const planInfo = useQuery(
    api.organizations.getCurrentOrganizationPlan,
    isAuthenticated ? {} : "skip"
  );

  const isEnterprise = planInfo?.plan === "enterprise";

  // Load WorkOS widget token when enterprise plan is confirmed
  // These hooks must be called before any conditional returns
  useEffect(() => {
    if (isEnterprise && user && organizationId && !authTokenPromise) {
      const promise = getWorkOSWidgetToken(
        ["widgets:sso:manage"] as const
      ).then((result) => {
        if (result.success) {
          return result.token;
        } else {
          console.error("Error al obtener el token:", result.error);
          return null;
        }
      });
      setAuthTokenPromise(promise);
    }
  }, [isEnterprise, user, organizationId, authTokenPromise]);

  useEffect(() => {
    if (authTokenPromise) {
      authTokenPromise.then((token) => {
        setAuthToken(token);
        setLoading(false);
      });
    }
  }, [authTokenPromise]);

  // Don't show anything while plan info is loading - wait until we know for sure
  if (planInfo === undefined) {
    return null;
  }

  if (!userHasPermission) {
    return (
      <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
        <p className="text-sm text-gray-500 dark:text-text-muted">
          {t("noAuditPermission")}
        </p>
      </div>
    );
  }

  if (!organizationId) {
    return (
      <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
        <p className="text-sm text-gray-500 dark:text-text-muted">
          {t("noOrganization")}
        </p>
      </div>
    );
  }

  // Now we know the plan info has loaded - check if enterprise
  if (isEnterprise) {
    // Wait for auth token to load before showing anything
    if (loading || !authToken) {
      return null;
    }
    return (
      <Flex direction="column" gap="3" width="100%">
        <WorkOsWidgets
          theme={{
            appearance: "inherit",
            accentColor: "blue",
            radius: "medium",
            fontFamily: "Inter",
            panelBackground: "solid",
          }}
        >
          <AdminPortalSsoConnection authToken={authToken} />
        </WorkOsWidgets>
      </Flex>
    );
  }

  // Show upgrade banner if not enterprise (only after we know for sure)
  return <UpgradeBanner />;
}
