import type { Rest } from './pauses';
import type { DueStatus, Rule } from './recurrence';

export interface GroupBrief {
  id: number;
  name: string;
  role: 'admin' | 'member';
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
  /** A person without an account (e.g. a child): others act for them */
  placeholder: boolean;
  /** Admins only: until when the open personal link of a placeholder works */
  link_expires_at: string | null;
}

export interface Group {
  id: number;
  name: string;
  timezone: string | null;
  effective_timezone: string;
  /** Until this hour of the night it is still the day before */
  day_end_hour: number;
  today: string;
  my_role: 'admin' | 'member';
  members: Member[];
}

export interface AuditEntry {
  id: number;
  user_id: number;
  entity: string;
  entity_id: number;
  action: string;
  diff: Record<string, unknown> | null;
  created_at: string;
}

export interface Meta {
  version: string;
  registration: 'invite' | 'open';
  setup_needed: boolean;
  links: { imprint_url: string | null; privacy_url: string | null; terms_url: string | null };
  limits: {
    groups_per_user: number | null;
    members_per_group: number | null;
  };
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
  /** The household's overview (VORZIMMA_URL); opened from there, the top bar links back */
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

export interface InvitationInfo {
  kind: InvitationKind;
  group_name: string | null;
  /** group, personal link: the member without an account whose place the link takes over */
  member_name?: string | null;
  username: string | null;
  /** verify_email, registration: the address being confirmed */
  email: string | null;
  expires_at: string;
}

/** Which reminders an account wants; the hour is in each household's time zone. */
export interface NotifySettings {
  digest: boolean;
  digest_hour: number;
  digest_open: boolean;
  assigned: boolean;
  /** Members without an account whose tasks the digest names as well */
  digest_for: number[];
}

/** A member without an account in one of the account's households */
export interface Dependant {
  user_id: number;
  display_name: string;
  group_id: number;
  group_name: string;
}

export interface NotificationsState {
  settings: NotifySettings;
  /** This login receives push notifications */
  this_device: boolean;
  devices: number;
  dependants: Dependant[];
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

// --- Lists and tasks (backend/app/schemas/tasks.py) ---------------------------

export type AssignMode = 'person' | 'rotation' | 'open';

/** Days someone is away, both included; user_id null: the whole household */
export interface Absence {
  id: number;
  user_id: number | null;
  from_on: string;
  to_on: string;
}

export interface TaskList {
  id: number;
  name: string;
  position: number;
  archived: boolean;
  version: number;
}

export interface Task {
  id: number;
  list_id: number;
  title: string;
  note: string | null;
  rule: Rule;
  anchor_on: string;
  /** The next regular date of the series; due_on differs after postponing */
  series_due: string | null;
  /** The date shown, moved past pauses and absences; null: some day */
  due_on: string | null;
  /** Both dates as the server keeps them, which a pause never changes (lib/pauses.ts) */
  stored_series_due: string | null;
  stored_due_on: string | null;
  /** Paused by someone: the first day it goes on */
  resume_on: string | null;
  /** While the task rests today (status "paused"): the day it goes on, and why */
  rest: Rest | null;
  last_done_on: string | null;
  closed: boolean;
  assign_mode: AssignMode;
  /** Who it is for now: the person, whose turn it is, or null (anyone) */
  assignee_id: number | null;
  rotation: number[];
  rotation_pos: number;
  status: DueStatus;
  overdue_days: number;
  /** Further dates of a fixed series that passed since the one that is due */
  missed: number;
  version: number;
}

export interface Completion {
  id: number;
  task_id: number | null;
  list_id: number | null;
  task_title: string;
  kind: 'done' | 'skipped';
  occurrence: string | null;
  done_on: string;
  done_at: string;
  /** Whom it counts for (a child, when a parent ticks it off) */
  done_by: number | null;
  /** Who tapped */
  recorded_by: number | null;
}

export interface TaskResult {
  task: Task;
  completion: Completion | null;
}

export interface Board {
  today: string;
  lists: TaskList[];
  tasks: Task[];
  /** The latest entries of the log, newest first */
  recent: Completion[];
  /** Who is away when; the dates of the tasks are moved by these */
  absences: Absence[];
}

export interface Distribution {
  start: string;
  end: string;
  /** Every member in the order of the household, never ranked */
  shares: { user_id: number; done: number }[];
  completions: Completion[];
}

export interface ApiKey {
  id: number;
  label: string;
  group_id: number;
  group_name: string;
  scopes: ('read' | 'tick' | 'calendar')[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
}

export interface ApiKeyCreated extends ApiKey {
  /** Shown once */
  token: string;
}
