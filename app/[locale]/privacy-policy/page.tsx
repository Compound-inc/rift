import { getTranslations } from "next-intl/server";

const sectionClassName = "font-semibold text-xl leading-7 text-gray-900 dark:text-white mb-3";
const subsectionClassName = "font-semibold text-base leading-6 text-gray-900 dark:text-white mb-2";
const paragraphClassName = "text-gray-700 dark:text-gray-300 text-sm leading-6";
const listClassName = "list-disc pl-6 space-y-1 text-gray-700 dark:text-gray-300 text-sm leading-6";
const linkClassName = "text-blue-600 dark:text-blue-400 hover:underline";

export default async function PrivacyPolicyPage() {
  const t = await getTranslations("Legal.Privacy");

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
                <p className={paragraphClassName}>{t("s1Content")}</p>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s2Title")}</h2>
                <p className={`${paragraphClassName} mb-4`}>{t("s2Intro")}</p>
                <div className="space-y-4">
                  <div>
                    <h3 className={subsectionClassName}>{t("s2UserTitle")}</h3>
                    <p className={`${paragraphClassName} mb-2`}>{t("s2UserIntro")}</p>
                    <ul className={listClassName}>
                      <li>{t("s2UserL1")}</li>
                      <li>{t("s2UserL2")}</li>
                    </ul>
                  </div>
                  <div>
                    <h3 className={subsectionClassName}>{t("s2GeneralTitle")}</h3>
                    <p className={`${paragraphClassName} mb-2`}>{t("s2GeneralIntro")}</p>
                    <ul className={listClassName}>
                      <li>{t("s2GeneralL1")}</li>
                      <li>{t("s2GeneralL2")}</li>
                      <li>{t("s2GeneralL3")}</li>
                      <li>{t("s2GeneralL4")}</li>
                      <li>{t("s2GeneralL5")}</li>
                      <li>{t("s2GeneralL6")}</li>
                      <li>{t("s2GeneralL7")}</li>
                    </ul>
                  </div>
                  <div>
                    <h3 className={subsectionClassName}>{t("s2ThirdPartyTitle")}</h3>
                    <p className={paragraphClassName}>{t("s2ThirdPartyContent")}</p>
                  </div>
                  <div>
                    <h3 className={subsectionClassName}>{t("s2AutoTitle")}</h3>
                    <p className={paragraphClassName}>{t("s2AutoContent")}</p>
                  </div>
                  <div>
                    <h3 className={subsectionClassName}>{t("s2CookiesTitle")}</h3>
                    <p className={paragraphClassName}>{t("s2CookiesContent")}</p>
                  </div>
                  <div>
                    <h3 className={subsectionClassName}>{t("s2AnalyticsTitle")}</h3>
                    <p className={paragraphClassName}>{t("s2AnalyticsContent")}</p>
                  </div>
                  <div>
                    <h3 className={subsectionClassName}>{t("s2AdditionalTitle")}</h3>
                    <p className={paragraphClassName}>{t("s2AdditionalContent")}</p>
                  </div>
                </div>
              </section>

              <section>
                <h2 className={sectionClassName}>{t("s3Title")}</h2>
                <p className={paragraphClassName}>{t("s3Content")}</p>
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
                <p className={`${paragraphClassName} mb-2`}>{t("s10Intro")}</p>
                <div className={`${paragraphClassName} whitespace-pre-line`}>{t("s10Address")}</div>
                <p className={`${paragraphClassName} mt-2`}>
                  {t("s10EmailLabel")}{" "}
                  <a href="mailto:privacy@rift.mx" className={linkClassName}>
                    {t("s10EmailAddress")}
                  </a>
                </p>
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
