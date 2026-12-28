import type { ReactNode } from 'react'

const Icon = ({ children, className = 'size-[18px]' }: { children: ReactNode; className?: string }) => (
  <svg aria-hidden viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
)
export const SunIcon = () => <Icon><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" /></Icon>
export const MoonIcon = () => <Icon><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" /></Icon>
export const WalletIcon = () => <Icon><rect x="3" y="6" width="18" height="13" rx="3" /><path d="M3 10h18M15.5 14.5h2" /></Icon>
export const ChartIcon = () => <Icon><path d="M4 19h16M6.5 15v-3M12 15V7M17.5 15v-5" /></Icon>
export const PlusIcon = ({ className }: { className?: string }) => <Icon className={className}><path d="M12 5v14M5 12h14" /></Icon>
export const RefreshIcon = () => <Icon><path d="M20 11a8 8 0 0 0-14-4.5L4 9M4 4v5h5M4 13a8 8 0 0 0 14 4.5l2-2.5M20 20v-5h-5" /></Icon>
export const BookmarkIcon = ({ filled }: { filled?: boolean }) => <Icon><path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1Z" fill={filled ? 'currentColor' : 'none'} /></Icon>
