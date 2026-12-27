import { initials } from '../lib/format';
import type { Member } from '../lib/types';

/** Initials in a circle; a member without an account has a dashed ring, the person themselves the accent. */
export function Avatar({ member, me }: { member: Pick<Member, 'display_name' | 'placeholder'> | undefined; me?: boolean }) {
  const classes = ['avatar', member?.placeholder ? 'placeholder' : '', me ? 'me' : ''].filter(Boolean).join(' ');
  return (
    <span className={classes} aria-hidden="true">
      {initials(member?.display_name ?? '?')}
    </span>
  );
}
