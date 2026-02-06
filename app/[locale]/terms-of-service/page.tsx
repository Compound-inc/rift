import { getTranslations } from "next-intl/server";

const sectionClassName = "font-semibold text-xl leading-7 text-gray-900 dark:text-white mb-3";
const paragraphClassName = "text-gray-700 dark:text-gray-300 text-sm leading-6";

export default async function TermsOfServicePage() {
  const t = await getTranslations("Legal.Terms");

  return (
    <div className="min-h-screen bg-background dark:bg-popover-main">
      <div className="fixed top-0 left-0 right-0 z-50 bg-background/80 dark:bg-popover-main/80 backdrop-blur-sm border-b border-gray-200 dark:border-border">
        <div className="max-w-4xl mx-auto px-6 py-4 flex justify-between items-center">
          <h1 className="font-semibold text-lg text-gray-900 dark:text-white">{t("title")}</h1>
        </div>
      </div>

      <div className="pt-24 pb-12 px-6">
        <div className="max-w-4xl mx-auto">
          <div className="flex flex-col">
            <h1 className="font-semibold text-3xl leading-9 text-gray-900 dark:text-white mb-2">
              {t("title").toUpperCase()}
            </h1>
            <p className="text-gray-500 dark:text-text-muted text-sm leading-5 mb-8">{t("lastUpdated")}</p>

            <div className="prose prose-sm dark:prose-invert max-w-none space-y-8">
              <section>
                <h2 className={sectionClassName}>{t("s1Title")}</h2>
                <div className={`space-y-4 ${paragraphClassName}`}>
                  <p>{t("s1P1")}</p>
                  <p>{t("s1P2")}</p>
                  <p>{t("s1P3")}</p>
                  <p>{t("s1P4")}</p>
                  <p className="font-medium">{t("s1P5")}</p>
                  <p>{t("s1P6")}</p>
                </div>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s2Title")}</h2>
                <p className={paragraphClassName}>{t("s2Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s3Title")}</h2>
                <div className={`space-y-4 ${paragraphClassName}`}>
                  <p>{t("s3P1")}</p>
                  <p>{t("s3P2")}</p>
                </div>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s4Title")}</h2>
                <p className={paragraphClassName}>{t("s4Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s5Title")}</h2>
                <p className={paragraphClassName}>{t("s5Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s6Title")}</h2>
                <p className={paragraphClassName}>{t("s6Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s7Title")}</h2>
                <p className={paragraphClassName}>{t("s7Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s8Title")}</h2>
                <p className={paragraphClassName}>{t("s8Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s9Title")}</h2>
                <p className={paragraphClassName}>{t("s9Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s10Title")}</h2>
                <div className={`space-y-4 ${paragraphClassName}`}>
                  <p className="font-medium uppercase">{t("s10Content")}</p>
                </div>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s11Title")}</h2>
                <div className={`space-y-4 ${paragraphClassName}`}>
                  <p className="font-medium uppercase">{t("s11Content")}</p>
                </div>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s12Title")}</h2>
                <p className={paragraphClassName}>{t("s12Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s13Title")}</h2>
                <p className={paragraphClassName}>{t("s13Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s14Title")}</h2>
                <p className={paragraphClassName}>{t("s14Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s15Title")}</h2>
                <p className={paragraphClassName}>{t("s15Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s16Title")}</h2>
                <p className={paragraphClassName}>{t("s16Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s17Title")}</h2>
                <p className={paragraphClassName}>{t("s17Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s18Title")}</h2>
                <p className={paragraphClassName}>{t("s18Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s19Title")}</h2>
                <div className={`space-y-3 ${paragraphClassName}`}>
                  <p>{t("s19Content")}</p>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
