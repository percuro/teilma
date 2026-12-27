import {
  BasketIcon, BoltIcon, CarIcon, GlobeIcon, HeartIcon, HomeIcon, KeyIcon, PotIcon, ReceiptIcon, SunIcon,
} from './Icons';

const line = {
  viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2,
  strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true,
};

// Only this app needs these; Icons.tsx is the same file in all apps
const KiteIcon = () => (
  <svg {...line}><path d="M14 3l6 6-7 6-5-5z" /><path d="M10.500 12.500c-3 1-1 4-3.500 5s-1.500 2.500-3 3" /></svg>
);
const GiftIcon = () => (
  <svg {...line}><path d="M4 11h16v10H4zM3 7h18v4H3zM12 7v14" /><path d="M12 7c-5 0-5-4-2.500-4S12 7 12 7s0-4 2.500-4S17 7 12 7z" /></svg>
);

/** Money that went from one person to another */
export const PaymentIcon = () => (
  <svg {...line}><rect x="2.500" y="6" width="19" height="12" rx="2" /><circle cx="12" cy="12" r="2.500" /><path d="M6 12h.01M18 12h.01" /></svg>
);

const ICONS: Record<string, () => React.JSX.Element> = {
  groceries: BasketIcon, eating_out: PotIcon, household: HomeIcon, rent: KeyIcon, utilities: BoltIcon, transport: CarIcon,
  travel: GlobeIcon, leisure: SunIcon, children: KiteIcon, health: HeartIcon, gifts: GiftIcon,
};

/** The sign of a category; one the app does not know (yet) looks like "other". */
export function CategoryIcon({ category }: { category: string }) {
  const Icon = ICONS[category] ?? ReceiptIcon;
  return <Icon />;
}
