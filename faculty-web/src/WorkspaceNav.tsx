import type { ReactNode } from 'react';

type Icon = 'classes' | 'reports' | 'roster' | 'student' | 'device' | 'faculty' | 'review' | 'directory' | 'audit';
const drawings: Record<Icon, ReactNode> = {
  classes: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 4v3m8-3v3m-8 7h3m2 0h3"/></>,
  reports: <><path d="M4 20V5m0 15h16M8 16v-3m4 3V9m4 7V6"/></>,
  directory: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M3 14h18M9 9v11"/></>,
  roster: <><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8m-8 4h8m-8 4h5"/></>,
  student: <><circle cx="12" cy="8" r="3"/><path d="M5 20v-2a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v2"/></>,
  device: <><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 17h2"/></>,
  faculty: <><path d="M3 9l9-5 9 5-9 5-9-5zm3 2v5l6 4 6-4v-5m3-2v6"/></>,
  audit: <><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8m-8 4h8m-8 4h5"/></>,
  review: <><circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/></>,
};

export function WorkspaceNav({ title, current, links }: {
  title: string; current: Icon; links: {icon: Icon; label: string; select: () => void}[];
}) {
  return <aside className="workspace-sidebar">
    <p className="sidebar-label">{title}</p>
    <nav aria-label={title} className="workspace-nav">
      {links.map(({icon,label,select}) => <button key={icon} type="button" aria-current={current === icon ? 'page' : undefined}
        onClick={select}>
        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{drawings[icon]}</svg>
        <span>{label}</span>
      </button>)}
    </nav>
  </aside>;
}
