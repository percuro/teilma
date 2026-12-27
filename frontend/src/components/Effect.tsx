import { useFormat } from '../hooks/useFormat';
import { useT } from '../i18n';

interface EffectProps {
  /** Above 0: gets money; below 0: owes it */
  cents: number;
  currency: string;
  /** Someone else: "gets" instead of "you get" */
  other?: boolean;
}

/** An amount and which way it goes. The word says it; the colour only helps. */
export function Effect({ cents, currency, other }: EffectProps) {
  const w = useT().effect;
  const f = useFormat();
  if (cents === 0) return <span className="effect"><span className="word">{w.even}</span></span>;
  const gets = cents > 0;
  const word = other ? (gets ? w.gets : w.owes) : gets ? w.youGet : w.youOwe;
  return (
    <span className={`effect ${gets ? 'plus' : 'minus'}`}>
      <span className="word">{word}</span> <b>{f.money(cents, currency)}</b>
    </span>
  );
}
