'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Flex } from "@radix-ui/themes";
import { UsersManagement, WorkOsWidgets } from "@workos-inc/widgets";
import { SettingsSection } from "@/components/settings/SettingsSection";

interface MembersWidgetProps {
  authTokenPromise: Promise<string | null>;
}

export function MembersWidget({ authTokenPromise }: MembersWidgetProps) {
  const t = useTranslations('Settings.Widgets');
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    authTokenPromise.then((token) => {
      setAuthToken(token);
      setLoading(false);
    });
  }, [authTokenPromise]);

  return (
    <SettingsSection
      title={t('membersTitle')}
      description={t('membersDescription')}
    >
      {loading || !authToken ? (
        <div>
          {/* Show nothing while loading or if no token */}
        </div>
      ) : (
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
            <UsersManagement authToken={authToken} />
          </WorkOsWidgets>
        </Flex>
      )}
    </SettingsSection>
  );
}
