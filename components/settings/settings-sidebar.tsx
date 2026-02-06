"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import authkitSignOut from "@/actions/signout";
import {
  Users,
  ReceiptText,
  MessageSquare,
  Bot,
  Palette,
  Bell,
  Mail,
  LogOut,
  Shield,
  Building2,
  BarChart3,
  File,
  Bug,
  TrendingUp,
  Brain,
} from "lucide-react";
import { usePermissionsContext } from "@/contexts/permissions-context";
import { PERMISSIONS } from "@/lib/permissions";

interface SettingsNavItem {
  titleKey: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
}

interface SettingsSection {
  titleKey: string;
  items: SettingsNavItem[];
}

// Inline components to avoid import issues
function SettingItem({
  titleKey,
  href,
  icon: Icon,
  onClick,
  isLogout = false,
  t,
}: {
  titleKey: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick?: () => void;
  isLogout?: boolean;
  t: (key: string) => string;
}) {
  const pathname = usePathname();
  const isActive = pathname === href;
  const title = t(titleKey);

  const baseClasses = `
    w-full flex items-center px-2 py-1.5 mb-0.5 rounded-lg text-sm font-medium transition-colors border-2 border-transparent focus:outline-none focus-visible:border-blue-500 dark:focus-visible:border-border
    ${
      isLogout
        ? "text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/20"
        : isActive
          ? "text-gray-900 bg-gray-200 dark:text-white dark:bg-popover-secondary"
          : "text-gray-600 hover:bg-hover dark:text-text-secondary dark:hover:bg-hover/60"
    }
  `;

  const iconClasses = `
    w-5 h-5 mr-2 flex-shrink-0
    ${isLogout ? "text-red-500 dark:text-red-400" : isActive ? "text-gray-700 dark:text-white" : "text-gray-500 dark:text-text-muted"}
  `;

  // If it's a logout button or has onClick, render as button
  if (isLogout || onClick) {
    return (
      <button
        className={baseClasses}
        onClick={onClick}
        type={isLogout ? "button" : undefined}
      >
        <Icon className={iconClasses} />
        <span className="flex-1 text-left truncate">{title}</span>
      </button>
    );
  }

  // For external links (mailto, http, etc.), render as anchor tag
  if (href.startsWith('mailto:') || href.startsWith('http')) {
    return (
      <a 
        href={href}
        className={baseClasses}
        target={href.startsWith('http') ? '_blank' : undefined}
        rel={href.startsWith('http') ? 'noopener noreferrer' : undefined}
      >
        <Icon className={iconClasses} />
        <span className="flex-1 text-left truncate">{title}</span>
      </a>
    );
  }

  // For internal navigation items, render as Link with proper styling
  // Next.js Link automatically prefetches on hover/focus, which is critical for production latency
  return (
    <Link 
      href={href}
      className={baseClasses}
      prefetch={true}
    >
      <Icon className={iconClasses} />
      <span className="flex-1 text-left truncate">{title}</span>
    </Link>
  );
}

function SettingSection({
  titleKey,
  items,
  isLast = false,
  t,
}: {
  titleKey: string;
  items: SettingsNavItem[];
  isLast?: boolean;
  t: (key: string) => string;
}) {
  return (
    <div className="">
      <span className="text-xs font-semibold text-gray-500 dark:text-text-muted px-2 py-1.5 mt-4 mb-1.5 block">
        {t(titleKey)}
      </span>

      {items.map((item) => (
        <SettingItem
          key={item.href}
          titleKey={item.titleKey}
          href={item.href}
          icon={item.icon}
          t={t}
        />
      ))}

      {!isLast && (
        <div className="px-2 my-4">
          <hr className="border-gray-200 dark:border-border" />
        </div>
      )}
    </div>
  );
}

const settingsSections: SettingsSection[] = [
  {
    titleKey: "sectionOrganization",
    items: [
      { titleKey: "members", href: "/settings/members", icon: Users },
      { titleKey: "domainSso", href: "/settings/domain-sso", icon: Building2 },
      { titleKey: "analytics", href: "/settings/insights", icon: TrendingUp },
      { titleKey: "subscription", href: "/settings/billing", icon: ReceiptText },
    ],
  },
  {
    titleKey: "sectionAccount",
    items: [
      { titleKey: "profile", href: "/settings/profile", icon: Users },
      { titleKey: "security", href: "/settings/security", icon: Shield },
      { titleKey: "usage", href: "/settings/usage", icon: BarChart3 },
      { titleKey: "files", href: "/settings/files", icon: File },
    ],
  },
  {
    titleKey: "sectionAppConfig",
    items: [
      { titleKey: "instructions", href: "/settings/custom-instructions", icon: MessageSquare },
      { titleKey: "models", href: "/settings/models", icon: Bot },
      { titleKey: "appearance", href: "/settings/appearance", icon: Palette },
      { titleKey: "memoria", href: "/settings/memoria", icon: Brain },
    ],
  },
];

const footerItems: SettingsNavItem[] = [
  { titleKey: "updates", href: "/settings/updates", icon: Bell },
  { titleKey: "reportErrors", href: "/settings/reportar-errores", icon: Bug },
  { titleKey: "contactUs", href: "mailto:soporte@rift.mx", icon: Mail },
];
export function SettingsSidebar() {
  const t = useTranslations("Settings.Sidebar");
  const { permissions } = usePermissionsContext();
  
  // Check permissions from context
  const canManageMembers = permissions.has(PERMISSIONS.WIDGETS_USERS_TABLE_MANAGE);
  const canManageDomainSso = permissions.has(PERMISSIONS.WIDGETS_DOMAIN_VERIFICATION_MANAGE);
  const isProduction = process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
  const canViewAnalytics = isProduction ? false : permissions.has(PERMISSIONS.VIEW_ORG_ANALYTICS);
  const canManageBilling = permissions.has(PERMISSIONS.MANAGE_BILLING);

  const handleLogout = async () => {
    try {
      await authkitSignOut();
    } catch (error) {
      console.error("Error signing out:", error);
    }
  };

  return (
    <div className="w-full md:w-80 bg-background-settings dark:bg-popover-main dark:backdrop-blur-sm h-full md:h-screen overflow-y-auto scrollbar-hide select-none px-4 md:px-0 md:pr-6">
      <nav className="py-6 md:py-12 flex flex-col w-full md:w-48 md:ml-auto">
        <div className="relative">
          <ul className="flex flex-col -mt-1.5 list-none p-0">
            {/* Navigation Sections */}
            {settingsSections.map((section, sectionIndex) => {
              const filteredItems =
                section.titleKey === "sectionOrganization"
                  ? section.items.filter((item) => {
                      if (item.href === "/settings/members") {
                        return canManageMembers;
                      }
                      if (item.href === "/settings/domain-sso") {
                        return canManageDomainSso;
                      }
                      if (item.href === "/settings/insights") {
                        return canViewAnalytics;
                      }
                      if (item.href === "/settings/billing") {
                        return canManageBilling;
                      }
                      return true;
                    })
                  : section.items;

              // Don't render the section if there are no filtered items
              if (filteredItems.length === 0) {
                return null;
              }

              return (
                <SettingSection
                  key={section.titleKey}
                  titleKey={section.titleKey}
                  items={filteredItems}
                  isLast={sectionIndex === settingsSections.length - 1}
                  t={t}
                />
              );
            })}

            {/* Footer Divider */}
            <div className="px-2 my-2.5">
              <hr className="border-gray-200 dark:border-border" />
            </div>

            {/* Footer Items */}
            {footerItems.map((item) => (
              <SettingItem
                key={item.href}
                titleKey={item.titleKey}
                href={item.href}
                icon={item.icon}
                t={t}
              />
            ))}

            {/* Final Divider */}
            <div className="px-2 my-2.5">
              <hr className="border-gray-200 dark:border-border" />
            </div>

            {/* Logout Button */}
            <SettingItem
              titleKey="signOut"
              href="#"
              icon={LogOut}
              onClick={handleLogout}
              isLogout={true}
              t={t}
            />
          </ul>
        </div>
      </nav>
    </div>
  );
}
