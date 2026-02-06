import { getTranslations } from "next-intl/server";
import { MODELS } from "@/lib/ai/ai-providers";
import { AnthropicIcon } from "@/components/ui/icons/anthropic-icon";
import { TablerBrandOpenai } from "@/components/ui/icons/openai-icon";
import { GoogleIcon } from "@/components/ui/icons/google-icon";
import { XAiIcon } from "@/components/ui/icons/xai-icon";
import { DeepSeekIcon } from "@/components/ui/icons/deepseek-icon";
import { LogosMistralAiIcon } from "@/components/ui/icons/mistral-icon";
import { MoonshotIcon } from "@/components/ui/icons/moonshot-icon";
import { ZaiIcon } from "@/components/ui/icons/zai-icon";
import { PrimeIntellectIcon } from "@/components/ui/icons/prime-intellect-icon";
import { cn } from "@/lib/utils";

const PROVIDER_TRANSLATION_KEYS: Record<string, string> = {
  openai: "providerOpenai",
  anthropic: "providerAnthropic",
  google: "providerGoogle",
  xai: "providerXai",
  deepseek: "providerDeepseek",
  mistral: "providerMistral",
  moonshot: "providerMoonshot",
  moonshotai: "providerMoonshot",
  zai: "providerZai",
  "prime-intellect": "providerPrimeIntellect",
};

const MarqueeCard = ({
  model,
  providerLabel,
}: {
  model: (typeof MODELS)[0];
  providerLabel: string;
}) => {
  // Provider icon mapping
  const providerIcons = {
    openai: TablerBrandOpenai,
    anthropic: AnthropicIcon,
    google: GoogleIcon,
    xai: XAiIcon,
    deepseek: DeepSeekIcon,
    mistral: LogosMistralAiIcon,
    moonshot: MoonshotIcon,
    moonshotai: MoonshotIcon,
    zai: ZaiIcon,
    "prime-intellect": PrimeIntellectIcon,
  } as const;

  const ProviderIcon = providerIcons[model.provider as keyof typeof providerIcons];

  return (
    <div className="flex-shrink-0 w-[300px] mx-3 h-full" style={{ willChange: 'transform' }}>
      <div className="h-full relative overflow-hidden flex flex-col justify-between p-5" style={{ backfaceVisibility: 'hidden', WebkitBackfaceVisibility: 'hidden' }}>
         {/* Top border */}
        <div className="absolute inset-x-0 top-0 flex w-full items-center justify-center">
          <svg width="100%" height="1" fill="none" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none" className="inline-block h-auto w-full will-change-transform">
            <line x1="0" y1="0.5" x2="100%" y2="0.5" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" strokeOpacity="0.12" strokeDasharray="4 6" vectorEffect="non-scaling-stroke" className="stroke-[color(display-p3_0.1725490196_0.1764705882_0.1882352941/1)] dark:stroke-white" />
          </svg>
        </div>

        {/* Left border */}
        <div className="absolute inset-y-0 left-0 flex h-full items-center justify-center">
          <svg width="1" height="100%" fill="none" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none" className="inline-block h-full max-w-full will-change-transform">
            <line x1="0.5" y1="0" x2="0.5" y2="100%" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" strokeOpacity="0.12" strokeDasharray="4 6" vectorEffect="non-scaling-stroke" className="stroke-[color(display-p3_0.1725490196_0.1764705882_0.1882352941/1)] dark:stroke-white" />
          </svg>
        </div>

        {/* Right border */}
        <div className="absolute inset-y-0 right-0 flex h-full items-center justify-center">
          <svg width="1" height="100%" fill="none" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none" className="inline-block h-full max-w-full will-change-transform">
            <line x1="0.5" y1="0" x2="0.5" y2="100%" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" strokeOpacity="0.12" strokeDasharray="4 6" vectorEffect="non-scaling-stroke" className="stroke-[color(display-p3_0.1725490196_0.1764705882_0.1882352941/1)] dark:stroke-white" />
          </svg>
        </div>

        {/* Bottom border */}
        <div className="absolute inset-x-0 bottom-0 flex w-full items-center justify-center">
          <svg width="100%" height="1" fill="none" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none" className="inline-block h-auto w-full will-change-transform">
            <line x1="0" y1="0.5" x2="100%" y2="0.5" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" strokeOpacity="0.12" strokeDasharray="4 6" vectorEffect="non-scaling-stroke" className="stroke-[color(display-p3_0.1725490196_0.1764705882_0.1882352941/1)] dark:stroke-white" />
          </svg>
        </div>

        <div className="z-[2]">
          <div className="flex items-start justify-between mb-3">
            <div className="flex items-center space-x-2">
              {ProviderIcon ? (
                <ProviderIcon className="size-5 text-[color(display-p3_0.1725490196_0.1764705882_0.1882352941/1)] dark:text-white" />
              ) : null}
              <span className="text-xs font-medium text-[color(display-p3_0.1725490196_0.1764705882_0.1882352941/0.6)] dark:text-zinc-400 capitalize">
                {providerLabel}
              </span>
            </div>
          </div>
          
          <h4 className="font-semibold text-[color(display-p3_0.1725490196_0.1764705882_0.1882352941/1)] dark:text-white mb-2 text-base">
            {model.name}
          </h4>
          
          <p className="text-sm text-[color(display-p3_0.1725490196_0.1764705882_0.1882352941/0.6)] dark:text-zinc-400">
            {model.description}
          </p>
        </div>
      </div>
    </div>
  );
};

const MarqueeRow = ({
  models,
  getProviderLabel,
  reverse = false,
  duration = "40s",
}: {
  models: (typeof MODELS)[number][];
  getProviderLabel: (provider: string) => string;
  reverse?: boolean;
  duration?: string;
}) => {
  return (
    <div className="flex overflow-hidden w-full group relative py-3">
      <div
        className={cn(
          "flex min-w-full shrink-0 items-stretch gap-0",
          "animate-marquee"
        )}
        style={{
          animationDirection: reverse ? "reverse" : "normal",
          animationDuration: duration,
          willChange: "transform",
          backfaceVisibility: "hidden",
          WebkitBackfaceVisibility: "hidden",
        }}
      >
        {models.map((model, i) => (
          <MarqueeCard
            key={`${model.id}-${i}`}
            model={model}
            providerLabel={getProviderLabel(model.provider)}
          />
        ))}
      </div>
      <div
        className={cn(
          "flex min-w-full shrink-0 items-stretch gap-0",
          "animate-marquee"
        )}
        style={{
          animationDirection: reverse ? "reverse" : "normal",
          animationDuration: duration,
          willChange: "transform",
          backfaceVisibility: "hidden",
          WebkitBackfaceVisibility: "hidden",
        }}
        aria-hidden="true"
      >
        {models.map((model, i) => (
          <MarqueeCard
            key={`${model.id}-duplicate-${i}`}
            model={model}
            providerLabel={getProviderLabel(model.provider)}
          />
        ))}
      </div>
    </div>
  );
};

// Deterministic shuffle function
function seededShuffle<T>(array: T[], seed: number): T[] {
  const shuffled = [...array];
  let m = shuffled.length;
  let t: T;
  let i: number;

  // LCG parameters
  const a = 1664525;
  const c = 1013904223;
  const mod = 4294967296;
  let currentSeed = seed;

  const random = () => {
    currentSeed = (a * currentSeed + c) % mod;
    return currentSeed / mod;
  };

  // While there remain elements to shuffle…
  while (m) {
    // Pick a remaining element…
    i = Math.floor(random() * m--);

    // And swap it with the current element.
    t = shuffled[m];
    shuffled[m] = shuffled[i];
    shuffled[i] = t;
  }

  return shuffled;
}

export async function ModelsMarquee() {
  const t = await getTranslations("Landing.ModelsMarquee");
  const getProviderLabel = (provider: string) => {
    const key = PROVIDER_TRANSLATION_KEYS[provider];
    if (key) return t(key);
    return provider.charAt(0).toUpperCase() + provider.slice(1);
  };

  const shuffledModels = seededShuffle(MODELS, 12345);

  // Split models into 3 rows
  const chunkSize = Math.ceil(shuffledModels.length / 3);
  const row1 = shuffledModels.slice(0, chunkSize);
  const row2 = shuffledModels.slice(chunkSize, chunkSize * 2);
  const row3 = shuffledModels.slice(chunkSize * 2);

  return (
    <div className="w-full flex flex-col py-5">
      <MarqueeRow models={row1} getProviderLabel={getProviderLabel} duration="140s" />
      <MarqueeRow models={row2} getProviderLabel={getProviderLabel} reverse duration="210s" />
      <MarqueeRow models={row3} getProviderLabel={getProviderLabel} duration="100s" />
    </div>
  );
}
