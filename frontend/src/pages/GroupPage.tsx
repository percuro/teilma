import type { ReactNode } from 'react';
import { Avatar } from '../components/Avatar';
import { DownloadIcon, GlobeIcon, HomeIcon, LogoutIcon, PlusIcon, ReceiptIcon, ScaleIcon, SlidersIcon, SyncIcon, TrashIcon } from '../components/Icons';
import { queryState } from '../components/queryState';
import { SettingGroup, SettingRow } from '../components/SettingRow';
import { Sheet } from '../components/Sheet';
import { useFormat } from '../hooks/useFormat';
import { useGroup } from '../hooks/useGroupData';
import { usePeople } from '../hooks/usePeople';
import { useOpenSheet } from '../hooks/useOpenSheet';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import type { Group, Member } from '../lib/types';
import { sayUsual } from '../lib/usual';
import { DeleteGroup, Downloads, LeaveGroup } from './group/Data';
import { InviteToGroup } from './group/GroupLink';
import { AddPerson, LinkCreator, MemberDetails, RenameMember } from './group/Members';
import { Currency, GroupName, Simplify, Timezone } from './group/Settings';
import { UsualSplit } from './group/UsualSplit';

/** Who belongs to the group, and what is set for everyone. */
export function GroupPage() {
  const group = useGroup();
  return queryState([group], !!group.data) ?? <GroupSettings group={group.data!} />;
}

function GroupSettings({ group }: { group: Group }) {
  const [open, show] = useOpenSheet();
  const isAdmin = group.my_role === 'admin';
  return (
    <>
      <h1>{group.name}</h1>
      <div className="settings">
        <div>
          <Members group={group} isAdmin={isAdmin} show={show} />
        </div>
        <div>
          {isAdmin && <Settings group={group} show={show} />}
          <Data group={group} isAdmin={isAdmin} show={show} />
        </div>
      </div>
      {open && <OpenSheet name={open} group={group} isAdmin={isAdmin} show={show} />}
    </>
  );
}

interface Show {
  show: (sheet: string | null) => void;
}

function Members({ group, isAdmin, show }: { group: Group; isAdmin: boolean } & Show) {
  const g = useT().group;
  const f = useFormat();
  const me = useSession();
  const describe = (m: Member) =>
    m.deleted
      ? g.deletedAccount
      : [
          m.placeholder ? g.withoutAccount : `@${m.username}`,
          m.role === 'admin' && g.admin,
          !m.active && g.left,
          m.link_expires_at && g.linkOpen(f.date(m.link_expires_at)),
        ].filter(Boolean).join(' · ');
  return (
    <SettingGroup title={g.members}>
      {group.members.map((m) => (
        <SettingRow
          key={m.user_id}
          icon={<Avatar member={m} me={m.user_id === me.id} />}
          title={m.display_name}
          value={describe(m)}
          onOpen={() => show(`member-${m.user_id}`)}
        />
      ))}
      {isAdmin && (
        <>
          <SettingRow icon={<PlusIcon />} title={g.invite} value={g.inviteShort} onOpen={() => show('invite')} />
          <SettingRow icon={<PlusIcon />} title={g.addPerson} value={g.addPersonShort} onOpen={() => show('person')} />
        </>
      )}
    </SettingGroup>
  );
}

function Settings({ group, show }: { group: Group } & Show) {
  const g = useT().group;
  const f = useFormat();
  const people = usePeople();
  const zone = group.effective_timezone.replace(/_/g, ' ');
  const usual = group.default_split;
  return (
    <SettingGroup title={g.settings}>
      <SettingRow icon={<HomeIcon />} title={g.rename} value={group.name} onOpen={() => show('name')} />
      <SettingRow icon={<GlobeIcon />} title={g.timezone} value={group.timezone ? zone : g.timezoneDefault(zone)} onOpen={() => show('timezone')} />
      <SettingRow icon={<ReceiptIcon />} title={g.currency} value={group.currency} onOpen={() => show('currency')} />
      <SettingRow icon={<SlidersIcon />} title={g.usual} value={!usual ? g.usualEqual : usual.applies ? sayUsual(usual, people.name, f) : g.usualOutdated} onOpen={() => show('usual')} />
      <SettingRow icon={<ScaleIcon />} title={g.simplify} value={group.simplify ? g.simplifyOn : g.simplifyOff} onOpen={() => show('simplify')} />
    </SettingGroup>
  );
}

function Data({ group, isAdmin, show }: { group: Group; isAdmin: boolean } & Show) {
  const g = useT().group;
  return (
    <SettingGroup title={g.data}>
      {isAdmin && !group.currency_locked && <SettingRow icon={<SyncIcon />} title={g.importing} value={g.importingShort} to={`/g/${group.id}/import`} />}
      <SettingRow icon={<DownloadIcon />} title={g.exportJson} value={g.dataShort} onOpen={() => show('data')} />
      <SettingRow icon={<LogoutIcon />} title={g.leaveTitle} danger onOpen={() => show('leave')} />
      {isAdmin && <SettingRow icon={<TrashIcon />} title={g.deleteTitle} danger onOpen={() => show('delete')} />}
    </SettingGroup>
  );
}

interface OpenSheetProps extends Show {
  name: string;
  group: Group;
  isAdmin: boolean;
}

/** The sheet of that name; nothing for one that is not there (any more) or not for this person. */
function OpenSheet({ name, group, isAdmin, show }: OpenSheetProps) {
  const t = useT();
  const g = t.group;
  const close = () => show(null);
  // "member-3-link" is a step of the sheet "member-3"
  const [kind, id, part] = name.split('-');
  const sheet = (row: string, title: string, children: ReactNode, more: { text?: string; fields?: boolean } = {}) => (
    <Sheet key={id ? `${kind}-${id}` : kind} step={name} name={row} title={title} onClose={close} {...more}>{children}</Sheet>
  );
  if (kind === 'member') {
    const member = group.members.find((m) => String(m.user_id) === id);
    if (!member) return null;
    const row = member.placeholder ? g.withoutAccount : `@${member.username}`;
    const back = () => show(`member-${id}`);
    if (part && isAdmin && member.placeholder) {
      if (part === 'link') {
        return sheet(member.display_name, g.personalLink, <LinkCreator path={`/members/${member.user_id}/invite`} label={g.personalLink} />, {
          text: g.personalLinkHint(member.display_name),
        });
      }
      return sheet(member.display_name, g.renameMember, <RenameMember member={member} onDone={back} />, { fields: true });
    }
    return sheet(
      member.deleted ? g.members : row,
      member.display_name,
      <MemberDetails member={member} isAdmin={isAdmin} onLink={() => show(`member-${id}-link`)} onRename={() => show(`member-${id}-name`)} />,
    );
  }
  if (kind === 'data') {
    return sheet(g.data, g.dataTitle, <Downloads group={group} />, { text: g.dataHint });
  }
  if (kind === 'leave') {
    return sheet(g.leaveTitle, g.leaveQuestion(group.name), <LeaveGroup group={group} />, { text: g.leaveIntro });
  }
  if (!isAdmin) return null;
  switch (kind) {
    case 'invite':
      return sheet(g.members, g.inviteTitle, <InviteToGroup group={group} />, { text: g.groupLinkHint });
    case 'person':
      return sheet(g.members, g.addPersonTitle, <AddPerson onDone={close} />, { text: g.addPersonHint, fields: true });
    case 'name':
      return sheet(g.settings, g.nameTitle, <GroupName group={group} onDone={close} />, { fields: true });
    case 'timezone':
      return sheet(g.timezone, g.timezoneTitle, <Timezone group={group} onDone={close} />, { text: g.timezoneHint });
    case 'currency':
      return sheet(g.settings, g.currencyTitle, <Currency group={group} onDone={close} />, { fields: true });
    case 'usual':
      return sheet(g.settings, g.usualTitle, <UsualSplit group={group} onDone={close} />, { text: g.usualHint, fields: true });
    case 'simplify':
      return sheet(g.settings, g.simplify, <Simplify group={group} />);
    case 'delete':
      return sheet(g.deleteTitle, g.deleteQuestion(group.name), <DeleteGroup group={group} />, { text: g.deleteIntro, fields: true });
    default:
      return null;
  }
}
