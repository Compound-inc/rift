import { AppLogo } from "@/components/ui/icons/svg-icons";
import NavbarAuthButtons from "./navbar-auth-buttons";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { Link } from "@/i18n/navigation";
import { getTranslations } from "next-intl/server";

export default async function Navbar() {
  const t = await getTranslations("Landing.Navbar");
  return (
    <header className="fixed top-0 left-0 right-0 z-50 w-full border-b border-gray-200 bg-white/80 backdrop-blur-md dark:bg-popover-main/80 dark:border-border">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between items-center h-16">
          {/* Logo */}
          <div className="flex items-center gap-8">
            <Link href="/" className="flex items-center" aria-label={t("goHome")}>
              <AppLogo className="h-8 w-auto" />
              <span className="sr-only">RIFT</span>
            </Link>
            <nav className="hidden md:flex items-center gap-12 text-md font-medium text-muted-foreground" aria-label={t("mainNavAriaLabel")}>
              <Link href="/#about" className="hover:text-foreground transition-colors">
                {t("about")}
              </Link>
              <Link href="/#pricing" className="hover:text-foreground transition-colors">
                {t("pricing")}
              </Link>
              <Link href="/models" className="hover:text-foreground transition-colors">
                {t("models")}
              </Link>
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <ThemeToggle size="md" styleType="ghost" />
            <NavbarAuthButtons />
          </div>
        </div>
      </div>
    </header>
  );
}
