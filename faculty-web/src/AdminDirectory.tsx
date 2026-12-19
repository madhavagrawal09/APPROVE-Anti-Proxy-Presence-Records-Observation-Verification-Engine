import { useEffect, useRef, useState } from 'react';
import type { AdminAccount } from './api';
import { DirectoryEdit, type EditTarget } from './DirectoryEdit';
import { EnrollmentEdit, type RosterTarget } from './EnrollmentEdit';
import { StudentActivation } from './StudentActivation';

const size = 25;
type Student = {student_id:number; full_name:string; enrollment_number:string; section_id:number | null;
  section:string | null; branch:string | null; semester:number | null; academic_year:string | null};
type Faculty = {id:number; full_name:string; employee_code:string; assignments: {
  id:number; subject:string; subject_code:string; section:string; branch:string; semester:number; academic_year:string;
}[]};
type Page<T> = {rows:T[]; has_more:boolean};
type Result<T> = {path:string; data?:Page<T>; error?:boolean};

function useDirectory<T>(read:AdminAccount['read'], path:string) {
  const [result,setResult] = useState<Result<T>>();
  const [retry,setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    read<Page<T>>(path).then(data => { if (live) setResult({path,data}); })
      .catch(() => { if (live) setResult({path,error:true}); });
    return () => { live = false; };
  }, [read,path,retry]);
  return {result:result?.path === path ? result : undefined,
    reload:() => { setResult(undefined); setRetry(value => value + 1); }};
}

function Pager({offset,more,setOffset}: {offset:number;more:boolean;setOffset:(n:number)=>void}) {
  return <div className="actions" aria-label="Directory pagination">
    <button type="button" className="secondary" disabled={!offset} onClick={() => setOffset(offset - size)}>Previous page</button>
    <span>Page {offset / size + 1}</span>
    <button type="button" className="secondary" disabled={!more} onClick={() => setOffset(offset + size)}>Next page</button>
  </div>;
}

function DirectoryStatus<T>({result,reload}: {result?:Result<T>;reload:()=>void}) {
  if (!result) return <p role="status">Loading directory…</p>;
  if (result.error) return <div><p role="alert">The directory could not be loaded.</p>
    <button type="button" className="secondary" onClick={reload}>Try again</button></div>;
  return result.data?.rows.length ? null : <p role="status">No matching records.</p>;
}

function StudentDirectory({account}: {account:AdminAccount}) {
  const [showActivation,setShowActivation] = useState(false);
  const [search,setSearch] = useState('');
  const [query,setQuery] = useState('');
  const [year,setYear] = useState(''), [term,setTerm] = useState(''), [branch,setBranch] = useState('');
  const [section,setSection] = useState('');
  const [offset,setOffset] = useState(0);
  const unique = (xs:string[]) => [...new Set(xs)].sort();
  const years = unique(account.workspace.map(s => s.academic_year)).reverse();
  const branches = unique(account.workspace.map(s => s.branch));
  const terms = [...new Set(account.workspace.map(s => s.semester))].sort((a,b) => a-b);
  const sections = account.workspace.filter(s => (!year || year === s.academic_year) &&
    (!term || term === String(s.semester)) && (!branch || branch === s.branch));
  const params = new URLSearchParams({offset:String(offset),limit:String(size)});
  if (query) params.set('q',query);
  if (year) params.set('year',year);
  if (term) params.set('semester',term);
  if (branch) params.set('branch',branch);
  if (section) params.set('section_id',section);
  const {result,reload} = useDirectory<Student>(account.read,'admin/directory/students?' + params);
  const data = result?.data;
  const [editor,setEditor] = useState<EditTarget>();
  const [rosterEdit,setRosterEdit] = useState<RosterTarget>();
  const [notice,setNotice] = useState('');
  const trigger = useRef<HTMLButtonElement | null>(null);
  function openEdit(target: EditTarget, button: HTMLButtonElement) {
    trigger.current = button; setNotice(''); setEditor(target);
  }
  function endEdit(message?:string) {
    setEditor(undefined);
    if (message) { setNotice(message); reload(); }
    else requestAnimationFrame(() => trigger.current?.focus());
  }

  const resetSection = () => {setSection('');setOffset(0);};
  return <section className="card" aria-labelledby="student-directory">
    <h2 id="student-directory">Students</h2>
    <button type="button" className="secondary" aria-expanded={showActivation}
      onClick={() => setShowActivation(open => !open)}>
      {showActivation ? 'Close code reissue' : 'Reissue a student code'}
    </button>
    {showActivation && <StudentActivation account={account}/>}
    <form onSubmit={e => {e.preventDefault();setQuery(search.trim());setOffset(0);}}>
      <label>Search students<input type="search" value={search} maxLength={100}
        placeholder="Name or enrollment number" onChange={e => setSearch(e.target.value)}/></label>
      <button type="submit">Search students</button>
    </form>
    <div className="history-filter directory-filters">
      <label>Academic year<select aria-label="Academic year" value={year} onChange={e => {setYear(e.target.value);resetSection();}}>
        <option value="">All years</option>{years.map(y => <option key={y}>{y}</option>)}</select></label>
      <label>Semester<select aria-label="Semester" value={term} onChange={e => {setTerm(e.target.value);resetSection();}}>
        <option value="">All semesters</option>{terms.map(t => <option key={t}>{t}</option>)}</select></label>
      <label>Branch<select aria-label="Branch" value={branch} onChange={e => {setBranch(e.target.value);resetSection();}}>
        <option value="">All branches</option>{branches.map(b => <option key={b}>{b}</option>)}</select></label>
      <label>Section<select aria-label="Section" value={section} onChange={e => {setSection(e.target.value);setOffset(0);}}>
        <option value="">All sections</option>{sections.map(s => <option key={s.id} value={s.id}>
          {s.name} · {s.branch} · Sem {s.semester} · {s.academic_year}</option>)}</select></label>
    </div>
    {notice && <p role="status">{notice}</p>}
    {editor && <DirectoryEdit key={editor.action + ':' + editor.id} target={editor} account={account}
      cancel={() => endEdit()} changed={endEdit}/>}
    {rosterEdit && <EnrollmentEdit key={rosterEdit.kind + ':' + rosterEdit.sectionId + ':' + rosterEdit.id}
      account={account} target={rosterEdit} cancel={() => {
        setRosterEdit(undefined); requestAnimationFrame(() => trigger.current?.focus());
      }} finish={message => {setRosterEdit(undefined);setNotice(message);reload();}}/>}
    <DirectoryStatus result={result} reload={reload}/>
    {!!data?.rows.length && <div className="roster-table"><table aria-label="Student directory">
      <thead><tr>{['Name','Enrollment number','Academic year','Semester','Branch','Section','Actions'].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{data.rows.map(r => <tr key={r.student_id + ':' + r.section_id}>
        <th scope="row">{r.full_name}</th><td>{r.enrollment_number}</td><td>{r.academic_year ?? '—'}</td>
        <td>{r.semester ?? '—'}</td><td>{r.branch ?? '—'}</td><td>{r.section ?? 'Not assigned'}</td><td>
          <button type="button" className="secondary" disabled={!!editor || !!rosterEdit} aria-label={`Correct name for ${r.full_name}`}
            onClick={e => openEdit({id:r.student_id,name:r.full_name,kind:'students',action:'name'}, e.currentTarget)}>Correct name</button>
          {r.section_id !== null && (['transfer','end'] as const).map(kind =>
            <button key={kind} type="button" className="secondary" disabled={!!editor || !!rosterEdit}
              aria-label={`${kind === 'transfer' ? 'Transfer' : 'De-enroll'} ${r.full_name}`}
              onClick={e => {trigger.current=e.currentTarget;setNotice('');
                setRosterEdit({id:r.student_id,name:r.full_name,sectionId:r.section_id!,kind});}}>
              {kind === 'transfer' ? 'Transfer' : 'De-enroll'}
            </button>)}
        </td>
      </tr>)}</tbody>
    </table></div>}
    {data && (data.has_more || offset > 0) && <Pager offset={offset} more={data.has_more} setOffset={setOffset}/>}
  </section>;
}

function FacultyDirectory({account}: {account:AdminAccount}) {
  const [search,setSearch] = useState(''), [query,setQuery] = useState('');
  const [offset,setOffset] = useState(0);
  const params = new URLSearchParams({q:query,offset:String(offset),limit:String(size)});
  const {result,reload} = useDirectory<Faculty>(account.read,'admin/directory/faculty?' + params);
  const data = result?.data;
  const [editor,setEditor] = useState<EditTarget>();
  const [notice,setNotice] = useState('');
  const trigger = useRef<HTMLButtonElement | null>(null);
  function openEdit(target: EditTarget, button: HTMLButtonElement) {
    trigger.current = button; setNotice(''); setEditor(target);
  }
  function endEdit(message?:string) {
    setEditor(undefined);
    if (message) { setNotice(message); reload(); }
    else requestAnimationFrame(() => trigger.current?.focus());
  }

  return <section className="card" aria-labelledby="faculty-directory">
    <h2 id="faculty-directory">Faculty</h2>
    <form onSubmit={e => {e.preventDefault();setQuery(search.trim());setOffset(0);}}>
      <label>Search faculty<input type="search" value={search} maxLength={100}
        placeholder="Name or employee code" onChange={e => setSearch(e.target.value)}/></label>
      <button type="submit">Search faculty</button>
    </form>
    {notice && <p role="status">{notice}</p>}
    {editor && <DirectoryEdit key={editor.action + ':' + editor.id} target={editor} account={account}
      cancel={() => endEdit()} changed={endEdit}/>}
    <DirectoryStatus result={result} reload={reload}/>
    {!!data?.rows.length && <div className="roster-table"><table aria-label="Faculty directory">
      <thead><tr><th scope="col">Name</th><th scope="col">Employee code</th><th scope="col">Teaching assignments</th><th scope="col">Actions</th></tr></thead>
      <tbody>{data.rows.map(r => <tr key={r.id}><th scope="row">{r.full_name}</th><td>{r.employee_code}</td>
        <td>{r.assignments.length ? <ul>{r.assignments.map(a => <li key={a.id}>{a.subject} ({a.subject_code}) ·
          {' '}{a.branch} / {a.section} · Sem {a.semester} · {a.academic_year}</li>)}</ul> : 'No teaching assignments'}</td>
        <td><div className="actions">
          <button type="button" className="secondary" disabled={!!editor} aria-label={`Correct name for ${r.full_name}`}
            onClick={e => openEdit({id:r.id,name:r.full_name,kind:'faculty',action:'name'}, e.currentTarget)}>Correct name</button>
          <button type="button" className="secondary" disabled={!!editor} aria-label={`Add assignment for ${r.full_name}`}
            onClick={e => openEdit({id:r.id,name:r.full_name,kind:'faculty',action:'assign'}, e.currentTarget)}>Add assignment</button>
        </div></td>
      </tr>)}</tbody>
    </table></div>}
    {data && (data.has_more || offset > 0) && <Pager offset={offset} more={data.has_more} setOffset={setOffset}/>}
  </section>;
}

export function AdminDirectory({account}: {account:AdminAccount}) {
  const [faculty,setFaculty] = useState(false);
  return <>
    <nav className="actions directory-views" aria-label="Directory views">
      <button type="button" className={faculty ? 'secondary' : undefined} aria-pressed={!faculty}
        onClick={() => setFaculty(false)}>Students</button>
      <button type="button" className={faculty ? undefined : 'secondary'} aria-pressed={faculty}
        onClick={() => setFaculty(true)}>Faculty</button>
    </nav>
    {faculty ? <FacultyDirectory account={account}/> : <StudentDirectory account={account}/>}
  </>;
}
