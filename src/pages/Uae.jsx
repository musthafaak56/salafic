import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Shell } from '../components/PlatformUI'
import Button from '../components/Button'
import KhutbaRecentNav from '../components/KhutbaRecentNav'
import { cardDate, editions, fullDate, label, latestThree, months } from '../lib/khutbaCatalog'

export function Uae() {
  const [params] = useSearchParams()
  const month = months.includes(params.get('month')) ? params.get('month') : editions[0].date.slice(0, 7)
  const visible = editions.filter(k => k.date.startsWith(month))
  return <Shell title="UAE Friday khutba" description="Follow the imam’s Arabic with the English translation beside it.">
    <section className="khutba-archive" aria-label="Khutba archive">
      <section className="khutba-recent" aria-labelledby="khutba-recent-heading">
        <div className="khutba-recent-head">
          <h2 id="khutba-recent-heading">Latest khutbas</h2>
          <p>Select one of the last three Friday khutbas.</p>
        </div>
        <div className="khutba-recent-grid">
          {latestThree.map((k, i) => <article key={k.date} className={i === 0 ? 'khutba-recent-card is-latest' : 'khutba-recent-card'}>
            <div className="khutba-recent-meta">
              <time dateTime={k.date}>{cardDate(k.date)}</time>
              {!i && <span className="khutba-recent-badge">Latest</span>}
            </div>
            <h3>{k.title}</h3>
            <p lang="ar" dir="rtl">{k.arabicTitle}</p>
            <Link className="khutba-recent-open" aria-label={'Open khutba: ' + k.title} to={'/uae/khutba/' + k.date}>
              Open khutba <span aria-hidden="true">→</span>
            </Link>
          </article>)}
        </div>
      </section>
      <nav aria-label="Browse by month" className="khutba-months">
        <h2>Browse by month</h2>
        <div>{months.map(m => <Link key={m} to={'?month=' + m} aria-current={m === month ? 'page' : undefined}>
          {label(m + '-01', { month: 'short', year: 'numeric' })}
        </Link>)}</div>
      </nav>
      <div>
        <h2 className="khutba-month-heading">{label(month + '-01', { month: 'long', year: 'numeric' })}</h2>
        {visible.map(k => <article key={k.date} className="khutba-edition">
          <time dateTime={k.date}><span className="sr-only">{fullDate(k.date)}</span>
            <span aria-hidden="true">{k.date.slice(-2)}<small>{label(k.date, { weekday: 'short' })}</small></span>
          </time>
          <div>
            <h3>{k.title}</h3>
            <p lang="ar" dir="rtl">{k.arabicTitle}</p>
            <Link className="platform-button" aria-label={'Listen to khutba: ' + k.title} to={'/uae/khutba/' + k.date}>Listen to khutba</Link>
          </div>
        </article>)}
        {!visible.length && <div className="khutba-empty"><p>No khutbas have been added for this month yet.</p>
          <Link to={'?month=' + editions[0].date.slice(0, 7)}>Browse the latest khutba</Link>
        </div>}
      </div>
    </section>
  </Shell>
}

export function KhutbaReader() {
  const { date } = useParams()
  const khutba = date ? editions.find(k => k.date === date) : editions[0]
  if (!khutba) return <Shell title="Khutba not found"><Link to="/uae">Browse khutbas</Link></Shell>
  return <Reader key={khutba.date} khutba={khutba} />
}

function Reader({ khutba }) {
  const [index, setIndex] = useState(0)
  const passage = khutba.passages[index]

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [])

  function navigate(next) {
    setIndex(next)
    window.scrollTo(0, 0)
  }

  return <Shell title={khutba.title} description={fullDate(khutba.date)}>
    <div className="khutba-reader">
      <div className="khutba-reader-top">
        <Link className="khutba-back" to={'/uae?month=' + khutba.date.slice(0, 7)}>← UAE khutba archive</Link>
        <KhutbaRecentNav currentDate={khutba.date} className="khutba-reader-recent" />
      </div>

      <section className="khutba-console" aria-label="Live listening">
        <div className="khutba-console-copy">
          <p className="khutba-console-title">Listen live in the masjid</p>
          <p className="khutba-hint">Open the focused live screen to follow the Arabic sentence by sentence, with the English translation of the current sentence. Audio is sent to your browser’s speech service; this site does not save it.</p>
        </div>
        <div className="khutba-setup-actions">
          <Link className="platform-button khutba-live-link" to={`/uae/khutba/${khutba.date}/live`}>Open live listening</Link>
        </div>
        <ul className="khutba-steps">
          <li>Sit near a speaker</li>
          <li>Keep this screen open</li>
          <li>Use Chrome or Edge</li>
        </ul>
      </section>

      <article key={index} className="khutba-caption" aria-label="Prepared passage">
        <p className="khutba-caption-meta">
          <strong>{passage.part === 1 ? 'First khutbah' : 'Second khutbah'}</strong>
          <span>Passage {index + 1} of {khutba.passages.length}</span>
        </p>
        <p lang="ar" dir="rtl" className="khutba-caption-ar">{passage.ar}</p>
        <div className="khutba-translation">
          <span className="khutba-translation-label">English translation</span>
          <p lang="en" className="khutba-caption-en">{passage.en}</p>
        </div>
      </article>

      <div className="khutba-nav">
        <Button variant="outline" disabled={!index} onClick={() => navigate(index - 1)}>Previous</Button>
        <Button variant="outline" disabled={index === khutba.passages.length - 1} onClick={() => navigate(index + 1)}>Next</Button>
      </div>
    </div>
  </Shell>
}
