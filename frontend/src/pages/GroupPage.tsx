import { useEffect, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Avatar } from '../components/Avatar';
import { CalendarIcon, DownloadIcon, GlobeIcon, HomeIcon, ListIcon, MoonIcon, PlusIcon, TrashIcon, UsersIcon } from '../components/Icons';
import { queryState } from '../components/queryState';
import { SettingGroup, SettingRow } from '../components/SettingRow';
import { Sheet } from '../components/Sheet';
import { useAbsences, type Absences } from '../hooks/useAbsences';
import { useFormat } from '../hooks/useFormat';
import { useGroup } from '../hooks/useGroupData';
import { useOpenSheet } from '../hooks/useOpenSheet';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { apiUrl } from '../lib/api';
import type { Group, Member } from '../lib/types';
import { AbsenceActions, AwayForm } from './group/Away';
import { AuditLog, DeleteGroup } from './group/Data';
import { AddPerson, LinkCreator, MemberDetails, RenameMember } from './group/Members';
import { DayEnd, GroupName, Timezone } from './group/Settings';

/** Who belongs to the household, who is away, and what is set for everyone. */
export function GroupPage() {
  const group = useGroup();
  return queryState([group], !!group.data) ?? <Household group={group.data!} />;
}

function Household({ group }: { group: Group }) {
  const [open, show] = useOpenSheet();
  const absences = useAbsences();
  const isAdmin = group.my_role === 'admin';
  return (
    <>
      <h1>{group.name}</h1>
      <div className="settings">
        <div>
          <Members group={group} isAdmin={isAdmin} show={show} />
          <Away absences={absences} show={show} />
        </div>
        <div>
          {isAdmin && <Settings group={group} show={show} />}
          <Data isAdmin={isAdmin} show={show} />
        </div>
      </div>
      {open && <OpenSheet name={open} group={group} isAdmin={isAdmin} absences={absences} show={show} />}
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

function Away({ absences, show }: { absences: Absences } & Show) {
  const a = useT().group.away;
  const part = useRef<HTMLDivElement>(null);
  const { hash } = useLocation();
  // A link from a resting task leads here
  useEffect(() => {
    if (hash === '#away') part.current?.scrollIntoView({ block: 'start' });
  }, [hash]);
  return (
    <div id="away" ref={part}>
      <SettingGroup title={a.title}>
        {absences.entries.map((absence) => (
          <SettingRow
            key={absence.id}
            icon={absence.user_id === null ? <UsersIcon /> : <CalendarIcon />}
            title={absences.name(absence)}
            value={absences.days(absence)}
            badge={absences.running(absence) && <span className="badge">{a.now}</span>}
            onOpen={() => show(`away-${absence.id}`)}
          />
        ))}
        <SettingRow icon={<PlusIcon />} title={a.enter} value={absences.entries.length ? undefined : a.none} onOpen={() => show('away')} />
      </SettingGroup>
    </div>
  );
}

function Settings({ group, show }: { group: Group } & Show) {
  const g = useT().group;
  const zone = group.effective_timezone.replace(/_/g, ' ');
  return (
    <SettingGroup title={g.settings}>
      <SettingRow icon={<HomeIcon />} title={g.rename} value={group.name} onOpen={() => show('name')} />
      <SettingRow icon={<GlobeIcon />} title={g.timezone} value={group.timezone ? zone : g.timezoneDefault(zone)} onOpen={() => show('timezone')} />
      <SettingRow icon={<MoonIcon />} title={g.dayEnd} value={group.day_end_hour === 0 ? g.dayEndMidnight : g.dayEndAt(group.day_end_hour)} onOpen={() => show('dayend')} />
    </SettingGroup>
  );
}

function Data({ isAdmin, show }: { isAdmin: boolean } & Show) {
  const g = useT().group;
  return (
    <SettingGroup title={g.data}>
      <SettingRow icon={<DownloadIcon />} title={g.exportJson} value={g.dataShort} onOpen={() => show('data')} />
      <SettingRow icon={<ListIcon />} title={g.audit} value={g.auditShort} onOpen={() => show('log')} />
      {isAdmin && <SettingRow icon={<TrashIcon />} title={g.deleteTitle} danger onOpen={() => show('delete')} />}
    </SettingGroup>
  );
}

interface OpenSheetProps extends Show {
  name: string;
  group: Group;
  isAdmin: boolean;
  absences: Absences;
}

/** The sheet of that name; nothing for one that is not there (any more) or not for this person. */
function OpenSheet({ name, group, isAdmin, absences, show }: OpenSheetProps) {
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
  if (kind === 'away') {
    if (!id) return sheet(g.away.title, g.away.question, <AwayForm absences={absences} onDone={close} />, { text: g.away.intro, fields: true });
    const absence = absences.entries.find((entry) => String(entry.id) === id);
    return absence
      ? sheet(g.away.title, absences.name(absence), <AbsenceActions absence={absence} absences={absences} onDone={close} />, { text: absences.days(absence) })
      : null;
  }
  if (kind === 'data') {
    return sheet(g.data, g.dataTitle, <a className="button wide" href={apiUrl(`/v1/groups/${group.id}/export.json`)} download>{g.exportJson}</a>, { text: g.dataHint });
  }
  if (kind === 'log') return sheet(g.data, g.audit, <AuditLog />);
  if (!isAdmin) return null;
  switch (kind) {
    case 'invite':
      return sheet(g.members, g.inviteTitle, <LinkCreator path="/invites" label={g.inviteLink} />, { text: g.inviteHint, fields: true });
    case 'person':
      return sheet(g.members, g.addPersonTitle, <AddPerson onDone={close} />, { text: g.addPersonHint, fields: true });
    case 'name':
      return sheet(g.settings, g.nameTitle, <GroupName group={group} onDone={close} />, { fields: true });
    case 'timezone':
      return sheet(g.timezone, g.timezoneTitle, <Timezone group={group} onDone={close} />, { text: g.timezoneHint });
    case 'dayend':
      return sheet(g.settings, g.dayEndTitle, <DayEnd group={group} />, { text: g.dayEndHint });
    case 'delete':
      return sheet(g.deleteTitle, g.deleteQuestion(group.name), <DeleteGroup group={group} />, { text: g.deleteIntro, fields: true });
    default:
      return null;
  }
}
