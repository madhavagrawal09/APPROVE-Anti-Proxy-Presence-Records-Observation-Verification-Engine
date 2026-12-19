import { useEffect, useState } from 'react';
import type { AdminAccount } from './api';

const kinds = {
  'roster.confirm':'Roster imports',
  'directory.name.correct':'Name corrections',
  'directory.enrollment.transfer':'Student transfers',
  'directory.enrollment.end':'De-enrollments',
  'teaching_assignment.create':'Teaching assignments',
  'attendance.review':'Attendance corrections',
};
const labels: Record<string,string> = {
  previous_name:'Previous name', full_name:'Corrected name', from_section:'From section', to_section:'To section',
  previous:'Previous decision', status:'New decision', session_id:'Class', student_id:'Student record',
};
const decisionLabels: Record<string,string> = {PRESENT:'Present', ABSENT:'Absent', PENDING_REVIEW:'Pending review'};
function changeValue(key:string, value:string|number) {
  return (key === 'previous' || key === 'status') && typeof value === 'string' ? decisionLabels[value] ?? value : value;
}
type Item = {id:number;label:string;actor:string | null;actor_user_id:number | null;entity_type:string;entity_id:string | null;
  created_at:string;reason:string | null;changes:Record<string,string|number>};
type Result = {items:Item[];before_id:number | null};

export function AuditHistory({account}: {account:AdminAccount}) {
  const [kind,setKind] = useState(''), [cursor,setCursor] = useState<number>(), [refresh,setRefresh] = useState(0);
  const [data,setData] = useState<Result>(), [error,setError] = useState(false);
  useEffect(() => {
    let current = true;
    const params = new URLSearchParams();
    if (kind) params.set('action',kind);
    if (cursor) params.set('before_id',String(cursor));
    account.read<Result>('admin/audit-history?' + params).then(result => {if(current)setData(result);})
      .catch(() => {if(current)setError(true);});
    return () => {current = false;};
  }, [account.read,kind,cursor,refresh]);
  function reset() {setData(undefined);setError(false);}
  return <section className="card" aria-labelledby="audit-events">
    <h2 id="audit-events">Recorded admin and attendance actions</h2>
    <p>Read-only history. Credential and security events are not shown here.</p>
    <label>Event type<select aria-label="Event type" value={kind}
      onChange={e => {reset(); setKind(e.target.value);setCursor(undefined);}}>
      <option value="">All operational events</option>
      {Object.entries(kinds).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <button type="button" className="secondary" onClick={() => {reset();setCursor(undefined);setRefresh(x=>x+1);}}>
      Load latest events
    </button>
    {error ? <p role="alert">Audit history could not be loaded. Try again.</p> : !data ? <p role="status">Loading audit history…</p> :
      !data.items.length ? <p role="status">No matching audit events.</p> : <div className="roster-table">
        <table aria-label="Audit events">
          <thead><tr>{['Event','Actor','Record','When','Change and reason'].map(h => <th scope="col" key={h}>{h}</th>)}</tr></thead>
          <tbody>{data.items.map(row => <tr key={row.id}><th scope="row">{row.label}</th>
            <td>{row.actor ?? (row.actor_user_id ? `User #${row.actor_user_id}` : 'System')}</td>
            <td>{row.entity_type.replaceAll('_',' ')} {row.entity_id ? `#${row.entity_id}` : ''}</td>
            <td><time dateTime={row.created_at}>{new Date(row.created_at).toLocaleString()}</time></td>
            <td>{Object.entries(row.changes).map(([key,value]) => <div key={key}>{labels[key] || key}: {changeValue(key,value)}</div>)}
              <div>Reason: {row.reason || 'Not recorded'}</div></td></tr>)}</tbody>
        </table>
      </div>}
    {!!data?.before_id && <button type="button" onClick={() => {reset();setCursor(data.before_id!);}}>Load older events</button>}
  </section>;
}
