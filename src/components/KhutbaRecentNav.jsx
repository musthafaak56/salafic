import { Link } from 'react-router-dom'
import { compactDate, latestThree } from '../lib/khutbaCatalog'

export default function KhutbaRecentNav({ currentDate, className, label = 'Last three khutbas', live = false }) {
  const classes = className ? `khutba-recent-nav ${className}` : 'khutba-recent-nav'
  return <nav className={classes} aria-label={label}>
    <span className="khutba-recent-nav-label">Last 3 khutbas</span>
    <div className="khutba-recent-nav-links">
      {latestThree.map(k => <Link
        key={k.date}
        to={`/uae/khutba/${k.date}${live ? '/live' : ''}`}
        aria-label={`${compactDate(k.date)} — ${k.title}`}
        aria-current={k.date === currentDate ? 'page' : undefined}
      >
        <time dateTime={k.date}>{compactDate(k.date)}</time>
        <span>{k.title}</span>
      </Link>)}
    </div>
  </nav>
}
