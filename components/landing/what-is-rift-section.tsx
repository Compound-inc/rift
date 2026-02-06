import { getTranslations } from "next-intl/server";

export default async function WhatIsRIFTSection() {
  const t = await getTranslations("Landing.WhatIsRift");
  return (
    <section id="about" aria-labelledby="about-heading" className="scroll-mt-20 pt-24 md:pt-0">
      <div className="flex flex-col gap-8">
        <div className="flex flex-col gap-2 w-full -mb-4">
          <span className="transition-opacity duration-150 ease-out text-blue-500 font-semibold gap-1.5 items-center flex">
            {t("badge")}
          </span>
          <h2 id="about-heading" className="text-4xl leading-[54.4px] tracking-[-0.5px] font-bold m-0">
            {t("heading")}
          </h2>
        </div>
        <p className="text-landing-text-secondary select-text text-gray-600 text-pretty m-0">
          {t.rich("body", {
            b: (chunk) => <strong className="font-bold text-gray-900 dark:text-gray-100">{chunk}</strong>,
          })}
        </p>
      </div>
    </section>
  );
}
