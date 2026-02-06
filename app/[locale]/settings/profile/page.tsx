"use client";

import { SettingsSection, SettingsDivider } from "@/components/settings";
import { AdvancedDebugWidget } from "@/components/settings/widgets/AdvancedDebugWidget";
import { ProfileDisplay, ProfileFormContent, ProfileFormProvider } from "@/components/settings/ProfileFormClient";
import { Skeleton } from "@/components/ai/ui/skeleton";
import { Button } from "@/components/ai/ui/button";
import { useAuth } from "@/components/auth/auth-context";
import { useTranslations } from "next-intl";
import { type CurrentUserProfile } from "@/actions/getCurrentUserProfile";

function ProfileSkeleton({ editLabel }: { editLabel: string }) {
  return (
    <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
      <div className="space-y-4">
        <div className="flex items-center gap-4">
          <Skeleton className="h-16 w-16 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-4 w-64" />
          </div>
          <Button
            type="button"
            disabled
            variant="accent"
            className="gap-2 border border-border/60 shadow-sm shadow-black/5 dark:shadow-black/30 text-white hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {editLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

function ProfileContent() {
  const t = useTranslations("Settings.Profile");
  const { user, isLoading } = useAuth();

  if (isLoading) {
    return <ProfileSkeleton editLabel={t("editProfile")} />;
  }

  if (!user) {
    return (
      <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
        <div className="text-center space-y-2">
          <p className="text-sm font-medium text-gray-900 dark:text-white">
            {t("loadErrorTitle")}
          </p>
          <p className="text-sm text-gray-500 dark:text-text-muted">
            {t("loadErrorDescription")}
          </p>
        </div>
      </div>
    );
  }

  const profileUser: CurrentUserProfile = {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    profilePictureUrl: user.profilePictureUrl,
  };

  return (
    <ProfileFormProvider initialUser={profileUser}>
      <div className="p-6 bg-white dark:bg-popover-secondary rounded-lg border border-gray-200 dark:border-border shadow-sm">
        <div className="space-y-4">
          <ProfileDisplay />
          <ProfileFormContent />
        </div>
      </div>
    </ProfileFormProvider>
  );
}

export default function ProfilePage() {
  const t = useTranslations("Settings.Profile");
  return (
    <div className="py-6 px-4 md:py-12 md:px-12 flex flex-col max-w-4xl min-w-0 md:min-w-[520px] w-full min-h-full box-border">
      <SettingsSection
        title={t("title")}
        description={t("description")}
      >
        <ProfileContent />
      </SettingsSection>

      <SettingsDivider />

      {process.env.NODE_ENV !== "production" && (
        <SettingsSection
          title={t("advanced")}
          description={t("advancedDescription")}
        >
          <AdvancedDebugWidget />
        </SettingsSection>
      )}
    </div>
  );
}
