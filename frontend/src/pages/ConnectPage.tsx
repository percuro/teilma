import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ME_KEY } from '../hooks/useMe';
import { useMeta } from '../hooks/useMeta';
import { useSession } from '../hooks/useSession';
import { useT } from '../i18n';
import { ApiError, apiFetch, errorText } from '../lib/api';
import { connectBody, connectRequest, declinedUrl, dropConnectRequest, keepConnectRequest, type ConnectRequest } from '../lib/connect';
import type { InvitationInfo } from '../lib/types';
import { Loading } from '../components/Status';

const isGone = (error: Error) => error instanceof ApiError && error.code === 'invite_invalid';

/**
 * The household's overview (vorzimma) asks to act for the person here: says in words what it may
 * do, and hands it a one-time code when they agree (connect_service in the backend).
 *
 * With a link into a group (`invite`) agreeing also joins it; one that only makes an account is of
 * no use to somebody who has theirs. Who agreed on JoinConnectPage a moment ago, and got their
 * account there, is not asked a second time.
 *
 * Whoever lets the overview invite people says here where these get in: into one of the groups they
 * manage, or only to an account.
 */
export function ConnectPage() {
  const t = useT();
  const c = t.connect;
  const me = useSession();
  const meta = useMeta();
  const queryClient = useQueryClient();
  const [request] = useState(connectRequest);
  const token = request?.agreed ? '' : request?.invite ?? '';
  const invited = useQuery({
    queryKey: ['invite', token],
    queryFn: () => apiFetch<InvitationInfo>('/v1/invites/inspect', { method: 'POST', body: JSON.stringify({ token }) }),
    enabled: token.length > 0,
    retry: false,
    staleTime: Infinity,
  });
  const [joined, setJoined] = useState(false);
  const joins = joined ? '' : invited.data?.group_name ?? '';
  // null: only an account here
  const targets: (number | null)[] = me.groups.filter((group) => group.role === 'admin').map((group) => group.id);
  if (me.role === 'admin') targets.push(null);
  const [picked, setPicked] = useState<number | null | undefined>();
  const target = picked !== undefined && targets.includes(picked) ? picked : targets[0];
  const mayInvite = !request?.invite && target !== undefined;

  const confirm = useMutation({
    mutationFn: async (asked: ConnectRequest) => {
      if (joins) {
        await apiFetch('/v1/invites/accept', { method: 'POST', body: JSON.stringify({ token }) });
        // In: from here on it is an ordinary request, also when the next step fails
        setJoined(true);
        keepConnectRequest(connectBody(asked));
      }
      return apiFetch<{ redirect_to: string }>('/v1/connect', {
        method: 'POST',
        body: JSON.stringify({ ...connectBody(asked), group_id: mayInvite ? target : null }),
      });
    },
    onSuccess: ({ redirect_to }) => {
      dropConnectRequest();
      window.location.replace(redirect_to);
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ME_KEY });
    },
  });
  const { mutate } = confirm;
  const agreed = useRef(!!request?.agreed);
  useEffect(() => {
    if (!agreed.current || !request) return;
    agreed.current = false;
    mutate(request);
  }, [mutate, request]);

  if (meta.isPending || (token && invited.isPending)) return <Loading />;
  const home = meta.data?.vorzimma_url;
  const asked = request?.scopes.filter((scope) => scope in c.may && (scope !== 'invite' || mayInvite)) ?? [];
  if (!home || !request || !asked.length) {
    return (
      <>
        <h1>{c.title}</h1>
        <p>{home ? c.startThere : c.off}</p>
        {home ? <a className="button primary" href={home}>{c.open}</a> : <Link className="button" to="/">{t.app.toStart}</Link>}
      </>
    );
  }
  if (request.agreed && !confirm.isError) return <p role="status">{c.connecting}</p>;
  const decline = () => {
    dropConnectRequest();
    window.location.replace(declinedUrl(home, request.state));
  };
  return (
    <>
      <h1>{c.title}</h1>
      <div className="card form">
        <p className="m-0">{c.intro(new URL(home).host)}</p>
        <ul className="m-0">{asked.map((scope) => <li key={scope}>{c.may[scope]}</li>)}</ul>
        {asked.includes('invite') && (
          <label className="field">
            <span>{c.inviteInto}</span>
            <select value={target ?? ''} onChange={(e) => setPicked(e.target.value ? Number(e.target.value) : null)}>
              {targets.map((id) => (
                <option key={id ?? ''} value={id ?? ''}>
                  {id === null ? c.accountOnly : me.groups.find((group) => group.id === id)?.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {joins && <p className="m-0">{c.joins(joins)}</p>}
        {invited.isError && <p className="m-0">{isGone(invited.error) ? c.expiredButHere : errorText(invited.error)}</p>}
        <p className="subtle small m-0">{c.notMore}</p>
        {confirm.isError && <p className="error m-0" role="alert">{errorText(confirm.error)}</p>}
        <div className="button-row">
          <button type="button" className="button primary" onClick={() => mutate({ ...request, scopes: asked })} disabled={confirm.isPending || confirm.isSuccess}>
            {joins ? c.joinSubmit : c.confirm}
          </button>
          <button type="button" className="button quiet" onClick={decline} disabled={confirm.isPending}>{t.common.cancel}</button>
        </div>
      </div>
    </>
  );
}
