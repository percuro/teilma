export interface GroupBrief {
  id: number;
  name: string;
  role: 'admin' | 'member';
  /** How many are in it, the person included */
  members: number;
}

export interface Me {
  id: number;
  username: string;
  display_name: string;
  locale: 'de' | 'en' | null;
  role: 'admin' | 'user';
  /** Confirmed address, and one waiting for confirmation */
  email: string | null;
  email_pending: string | null;
  groups: GroupBrief[];
  today: string;
  timezone: string;
  /** false: logs in through the OIDC provider only */
  has_password: boolean;
  oidc?: OidcLink | null;
}

/** The account's link to the OIDC provider, as the provider last described it */
export interface OidcLink {
  email: string | null;
  preferred_username: string | null;
  linked_at: string;
}

export interface Member {
  user_id: number;
  username: string;
  display_name: string;
  role: 'admin' | 'member';
  active: boolean;
  /** The account was deleted; what it entered stays under an anonymous name */
  deleted: boolean;
  /** A person without an account: others act for them */
  placeholder: boolean;
  /** Admins only: until when the open personal link of a placeholder works */
  link_expires_at: string | null;
}

/** How a group usually divides: hundredths of a percent or of a share; 0 = usually no part */
export interface DefaultSplit {
  method: 'percent' | 'shares';
  shares: { user_id: number; value: number }[];
}

export interface Group {
  id: number;
  name: string;
  timezone: string | null;
  effective_timezone: string;
  currency: string;
  /** The currency stands once something is entered */
  currency_locked: boolean;
  /** Settle up with as few payments as possible */
  simplify: boolean;
  /** null: equally; it applies as long as exactly these people are in the group */
  default_split: (DefaultSplit & { applies: boolean }) | null;
  today: string;
  my_role: 'admin' | 'member';
  members: Member[];
}

export type Method = 'equal' | 'amounts' | 'percent' | 'shares';

export interface PayerWrite {
  user_id: number;
  /** In the expense's currency */
  amount_cents: number;
}

export interface ShareWrite {
  user_id: number;
  /** Cents of the expense's currency, hundredths of a percent or of a share; not for "equal" */
  value?: number | null;
}

/** An expense without its date: a recurring one keeps exactly this. */
export interface ExpenseBody {
  title: string;
  note: string | null;
  category: string;
  amount_cents: number;
  currency: string;
  /** Another currency than the group's: the rate, or the total as it was charged; neither: the rate of the day */
  rate?: string | null;
  total_cents?: number | null;
  payers: PayerWrite[];
  method: Method;
  shares: ShareWrite[];
}

export interface ExpenseWrite extends ExpenseBody {
  date: string;
}

export interface PaymentWrite {
  date: string;
  from_user_id: number;
  to_user_id: number;
  /** In the group's currency */
  amount_cents: number;
  note: string | null;
}

export interface Receipt {
  id: number;
  content_type: string;
  bytes: number;
  width: number;
  height: number;
  created_by: number;
  created_at: string;
}

export interface Entry {
  id: number;
  kind: 'expense' | 'payment';
  date: string;
  title: string;
  note: string | null;
  category: string;
  amount_cents: number;
  currency: string;
  rate: string | null;
  /** none: the group's own currency; total: the total was entered itself */
  rate_source: 'none' | 'ecb' | 'manual' | 'total';
  rate_date: string | null;
  /** In the group's currency */
  total_cents: number;
  method: Method;
  /** Of a payment: the one who gave the money */
  payers: { user_id: number; amount_cents: number; total_cents: number }[];
  /** Of a payment: the one who got it */
  shares: { user_id: number; value: number | null; total_cents: number }[];
  receipts: Receipt[];
  version: number;
  recurring_id: number | null;
  /** Entered by another app: the name of its key */
  source: string | null;
  created_by: number;
  created_at: string;
  updated_at: string | null;
  deleted_at: string | null;
  deleted_by: number | null;
}

/** What a month cost everyone and whoever asks, without payments */
export interface Month {
  month: string;
  total_cents: number;
  my_share_cents: number;
}

export interface EntryPage {
  items: Entry[];
  next: string | null;
  months: Month[];
}

export interface PersonBalance {
  user_id: number;
  /** Above 0: gets money; below 0: owes some */
  balance_cents: number;
  paid_cents: number;
  share_cents: number;
  sent_cents: number;
  received_cents: number;
}

export interface Transfer {
  from_user_id: number;
  to_user_id: number;
  amount_cents: number;
  /** The receiver stored where to send it, and whoever asks is the one to pay */
  payout: boolean;
}

export interface Balances {
  currency: string;
  simplify: boolean;
  people: PersonBalance[];
  transfers: Transfer[];
}

/** Over all groups; currencies are never added up */
export interface Overview {
  groups: { id: number; name: string; currency: string; my_balance_cents: number }[];
  totals: { currency: string; owed_to_me_cents: number; i_owe_cents: number }[];
  people: { user_id: number; display_name: string; currency: string; cents: number; group_ids: number[] }[];
}

export interface Rate {
  currency: string;
  rate: string | null;
  rate_date: string | null;
}

export type RecurringUnit = 'week' | 'month' | 'year';

export interface RecurringWrite {
  expense: ExpenseBody;
  unit: RecurringUnit;
  every: number;
  starts_on: string;
  ends_on: string | null;
}

export interface Recurring {
  id: number;
  expense: ExpenseBody;
  unit: RecurringUnit;
  every: number;
  starts_on: string;
  ends_on: string | null;
  next_on: string | null;
  paused_at: string | null;
  pause_reason: 'manual' | 'person_left' | 'no_rate' | 'invalid' | null;
  /** Dates that passed while it was paused */
  missed: number;
  version: number;
  created_by: number;
  created_at: string;
}

/** What someone who owes money needs to pay it */
export interface PayTo {
  amount_cents: number;
  currency: string;
  iban: string | null;
  holder: string | null;
  reference: string;
  /** The code for banking apps: modules per side, and the dark ones as an SVG path */
  girocode: { size: number; path: string } | null;
  paypal_url: string | null;
  updated_at: string;
}

/** Where the others can pay this account back */
export interface Payout {
  iban: string | null;
  holder: string | null;
  paypal: string | null;
  updated_at: string | null;
  /** Stored with another key than the server has now: enter it again */
  unreadable: boolean;
}

export interface AuditEntry {
  id: number;
  user_id: number;
  entity: string;
  entity_id: number;
  action: string;
  diff: Record<string, unknown> | null;
  created_at: string;
  /** Deleted an entry that is still deleted */
  restorable: boolean;
}

export interface AuditPage {
  items: AuditEntry[];
  next: number | null;
}

export interface Meta {
  version: string;
  registration: 'invite' | 'open';
  setup_needed: boolean;
  links: { imprint_url: string | null; privacy_url: string | null; terms_url: string | null };
  limits: {
    groups_per_user: number | null;
    members_per_group: number | null;
    receipt_mb_per_group: number | null;
  };
  /** Photos of receipts can be attached */
  receipts: boolean;
  /** E-mail is set up: forgotten password, addresses, links by mail */
  mail: boolean;
  /** Web Push: the key for subscribing; null = push notifications are off on this instance */
  vapid_public_key: string | null;
  /** Accounts unused for this many months are deleted after a warning; null = never */
  inactive_delete_months: number | null;
  /** Passwords can be used */
  password_login: boolean;
  /** Login through an OIDC provider; null = not set up. label: name on the button */
  oidc: { label: string | null } | null;
  /** The overview of the home apps (VORZIMMA_URL); opened from there, the top bar links back */
  vorzimma_url?: string | null;
}

export interface DeviceSession {
  id: number;
  created_at: string;
  last_seen_at: string | null;
  device: string | null;
  current: boolean;
  /** How the session was started */
  auth_method: 'password' | 'oidc';
}

export interface DeletionPreview {
  groups_deleted: { id: number; name: string }[];
  admin_handover: { group_id: number; group_name: string; new_admin_name: string }[];
  groups_kept: { id: number; name: string }[];
}

export interface AdminUser {
  id: number;
  username: string;
  display_name: string;
  email: string | null;
  role: 'admin' | 'user';
  is_active: boolean;
  created_at: string;
  last_seen_at: string | null;
  group_count: number;
  /** The day a warned, unused account will be deleted */
  deletion_due: string | null;
  /** false = logs in through the OIDC provider only */
  has_password: boolean;
  oidc_linked: boolean;
}

export interface InvitationCreated {
  id: number;
  purpose: 'signup' | 'password_reset';
  url: string;
  expires_at: string;
  email_sent: boolean;
}

export interface GroupInviteCreated {
  url: string;
  expires_at: string;
  email_sent: boolean;
}

/** The link of a group that several people can use; `url` null: it works, but cannot be shown again */
export interface GroupLink {
  url: string | null;
  expires_at: string | null;
  uses: number | null;
  max_uses: number;
}

export interface InvitationRead {
  id: number;
  purpose: 'signup' | 'password_reset';
  role: 'admin' | 'user' | null;
  note: string | null;
  email: string | null;
  target_username: string | null;
  created_by_username: string | null;
  created_at: string;
  expires_at: string;
}

/** Open registration with e-mail: the account follows once the link in the mail is used */
export interface RegistrationPending {
  email: string;
}

export type InvitationKind = 'group' | 'signup' | 'password_reset' | 'verify_email' | 'registration';

/** Somebody of the group without an account */
export interface Place {
  user_id: number;
  name: string;
}

export interface InvitationInfo {
  kind: InvitationKind;
  group_name: string | null;
  /** group, personal link: the member without an account whose place the link takes over */
  member_name?: string | null;
  /** group: whoever asks is in it already */
  group_id?: number | null;
  /** group, a link for everyone: the members without an account, one of which may be whoever asks */
  places?: Place[];
  username: string | null;
  /** verify_email, registration: the address being confirmed */
  email: string | null;
  expires_at: string;
}

/** Which notifications an account wants. */
export interface NotifySettings {
  expenses: boolean;
  changes: boolean;
  payments: boolean;
  recurring: boolean;
}

export interface NotificationsState {
  settings: NotifySettings;
  /** This login receives push notifications */
  this_device: boolean;
  devices: number;
}

/** Security log: logins and changes to accounts */
export type SecurityDetails = Record<string, string | number | boolean | null>;

export interface SecurityEvent {
  id: number;
  created_at: string;
  event: string;
  actor_user_id: number | null;
  actor_username: string | null;
  target_user_id: number | null;
  target_username: string | null;
  /** Only for failed attempts and blocks, shortened: IPv4 /24, IPv6 /48 */
  ip_prefix: string | null;
  details: SecurityDetails;
}

export interface SecurityEventPage {
  events: SecurityEvent[];
  next_before_id: number | null;
  /** SECURITY_LOG_DAYS: how long entries are kept */
  retention_days: number;
}

/** An entry about the own account; an instance admin who acted stays unnamed */
export interface OwnSecurityEvent {
  id: number;
  created_at: string;
  event: string;
  actor: 'self' | 'admin' | null;
  ip_prefix: string | null;
  details: SecurityDetails;
}

export interface OwnSecurityEventPage {
  events: OwnSecurityEvent[];
  next_before_id: number | null;
}

export interface ApiKey {
  id: number;
  label: string;
  /** null: for all groups of the account */
  group_id: number | null;
  group_name: string | null;
  /** Where a key with `invite` lets people in; null: only to an account */
  invite_group_name: string | null;
  // `groups` and `invite` only by connecting the overview
  scopes: ('balance' | 'expenses' | 'groups' | 'invite')[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
}

export interface ApiKeyCreated extends ApiKey {
  /** Shown once */
  token: string;
}
