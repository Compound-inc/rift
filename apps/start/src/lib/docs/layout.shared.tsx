import type { ComponentProps } from 'react'
import BookOpen from 'lucide-react/dist/esm/icons/book-open'
import CircleHelp from 'lucide-react/dist/esm/icons/circle-help'
import TerminalSquare from 'lucide-react/dist/esm/icons/terminal-square'
import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared'
import type { ThemeSwitchProps } from 'fumadocs-ui/layouts/shared/slots/theme-switch'
import { cn } from '@rift/utils'
import { ThemeToggle } from '@rift/ui/theme-toggle'
import {
  buildDocsPath,
  docsI18n,
  type DocsLocale,
} from './i18n'

const docsChromeCopy = {
  en: {
    title: 'Rift Docs',
    productGuide: 'Guide',
    technical: 'Technical',
    pricing: 'Pricing',
    openApp: 'Open App',
  },
  es: {
    title: 'Documentación de Rift',
    productGuide: 'Guía',
    technical: 'Técnico',
    pricing: 'Precios',
    openApp: 'Abrir app',
  },
  he: {
    title: 'התיעוד של Rift',
    productGuide: 'מדריך',
    technical: 'טכני',
    pricing: 'מחירים',
    openApp: 'פתיחת האפליקציה',
  },
} satisfies Record<
  DocsLocale,
  {
    title: string
    productGuide: string
    technical: string
    pricing: string
    openApp: string
  }
>

function RiftDocsTitle(props: ComponentProps<'a'> & { locale: DocsLocale }) {
  const copy = docsChromeCopy[props.locale]
  const { className, locale: _locale, ...rest } = props

  return (
    <a
      {...rest}
      className={cn(
        'inline-flex min-h-10 items-center gap-2 text-[0.9375rem] font-medium text-foreground-strong',
        className,
      )}
    >
      <span className="inline-flex size-8 items-center justify-center rounded-lg border border-border-base bg-surface-overlay text-accent-primary shadow-[0_1px_2px_rgba(5,5,5,0.04)]">
        <BookOpen className="size-4" />
      </span>
      <span className="text-balance">{copy.title}</span>
    </a>
  )
}

function RiftDocsThemeSwitch({ className, ...props }: ThemeSwitchProps) {
  return (
    <div className={cn('inline-flex items-center', className)} {...props}>
      <ThemeToggle />
    </div>
  )
}

/**
 * Shared layout options for the docs shell.
 *
 * The structure intentionally mirrors the product chrome: compact title block,
 * neutral navigation, and the app's existing theme switch instead of a second
 * theme state managed by Fumadocs.
 */
export function baseOptions(locale: DocsLocale): BaseLayoutProps {
  const copy = docsChromeCopy[locale]

  return {
    i18n: docsI18n,
    nav: {
      title: (props) => <RiftDocsTitle {...props} locale={locale} />,
      url: buildDocsPath([], locale),
      transparentMode: 'top',
    },
    links: [
      {
        type: 'main',
        text: copy.productGuide,
        icon: <CircleHelp className="size-4" />,
        url: buildDocsPath(['getting-started'], locale),
        on: 'menu',
      },
      {
        type: 'main',
        text: copy.technical,
        icon: <TerminalSquare className="size-4" />,
        url: buildDocsPath(['operators'], locale),
        on: 'menu',
      },
      {
        type: 'main',
        text: copy.pricing,
        url: '/pricing',
        on: 'nav',
      },
      {
        type: 'button',
        text: copy.openApp,
        url: '/chat',
        on: 'nav',
      },
    ],
    searchToggle: {
      enabled: true,
    },
    themeSwitch: {
      enabled: true,
    },
    slots: {
      themeSwitch: RiftDocsThemeSwitch,
    },
  }
}
