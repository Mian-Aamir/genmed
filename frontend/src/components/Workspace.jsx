// Shared building blocks for the Admin and Pharmacy workspaces, so both look the same:
// a page header, icon tabs, compact status pills, label/value details and quiet
// loading / empty / error states. All content is rendered as escaped React text.
import Icon from './Icon';

export function WorkspaceHeader({ eyebrow, title, intro, roleLabel, icon }) {
  return <header className="ws-header">
    <div>
      <span className="eyebrow">{eyebrow}</span>
      <h1>{title}</h1>
      {intro && <p className="dashboard-intro">{intro}</p>}
    </div>
    {roleLabel && <span className="ws-role"><Icon name={icon} size={18} />{roleLabel}</span>}
  </header>;
}

/** Accessible tab bar. tabs: [{ key, label, icon, count? }] */
export function WorkspaceTabs({ tabs, active, onChange, label }) {
  return <nav className="ws-tabs" aria-label={label}>
    {tabs.map(tab => (
      <button key={tab.key} type="button" aria-current={active === tab.key ? 'page' : undefined}
        className={`ws-tab ${active === tab.key ? 'is-active' : ''}`} onClick={() => onChange(tab.key)}>
        <Icon name={tab.icon} size={17} />
        <span>{tab.label}</span>
        {typeof tab.count === 'number' && tab.count > 0 && <span className="ws-tab-count">{tab.count}</span>}
      </button>
    ))}
  </nav>;
}

const TONES = {
  approved: 'success', completed: 'success', confirmed: 'info', ready: 'info',
  pending: 'warning', rejected: 'danger', suspended: 'danger', cancelled: 'neutral', removed: 'neutral',
};
export function StatusPill({ status, label }) {
  const tone = TONES[String(status).toLowerCase()] || 'neutral';
  return <span className={`ws-pill tone-${tone}`}><span className="ws-pill-dot" aria-hidden="true" />{label || status}</span>;
}

/** Label/value pairs. items: [[label, value], ...]; empty values are skipped. */
export function DetailList({ items }) {
  return <dl className="ws-details">
    {items.filter(([, value]) => value !== undefined && value !== null && value !== '').map(([label, value]) => (
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
    ))}
  </dl>;
}

/** Compact loading / error / empty message (never a large dashed box). */
export function StateMessage({ kind = 'empty', title, children, onRetry }) {
  const icon = kind === 'error' ? 'alert' : kind === 'loading' ? 'clock' : 'box';
  return <div className={`ws-state is-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
    <span className="ws-state-icon"><Icon name={icon} size={20} /></span>
    <div>
      {title && <strong>{title}</strong>}
      {children && <p>{children}</p>}
      {onRetry && <button type="button" className="ws-link" onClick={onRetry}>Try again</button>}
    </div>
  </div>;
}

/** Result of an action, shown under a form or card. */
export function Feedback({ result }) {
  if (!result?.text) return <p className="ws-feedback" role="status" />;
  return <p className={`ws-feedback ${result.ok ? 'is-ok' : 'is-error'}`} role="status">
    <Icon name={result.ok ? 'check' : 'alert'} size={16} />{result.text}
  </p>;
}
