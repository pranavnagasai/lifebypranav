import type { Metadata, Viewport } from 'next'
import { Urbanist } from 'next/font/google'
import type { ReactNode } from 'react'
import AppShell from '../src/shell/AppShell'
import './globals.css'

// Downloaded at build time and self-hosted. A rounded face; the system font covers any missing sign.
const sans = Urbanist({ subsets: ['latin', 'latin-ext'], variable: '--font-urbanist' })

export const metadata: Metadata = {
  title: 'LIFE', description: 'Personal execution and finance tracker',
  manifest: '/manifest.webmanifest', icons: { icon: '/icon.svg' }, robots: { index: false },
}
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#000000' }

/** Sets the saved theme before the first paint, so there is no flash. A fixed string: nothing is interpolated. */
const THEME = "try{if(localStorage.getItem('theme')==='light'){document.documentElement.dataset.theme='light';document.querySelector('meta[name=theme-color]')?.setAttribute('content','#ffffff')}}catch(e){}"

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={sans.variable} suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: THEME }} /></head>
      <body className="font-sans"><AppShell />{children}</body>
    </html>
  )
}
