import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, ArrowRight } from '@phosphor-icons/react'
import { salahCategories } from '../data/salahPrayers'

export default function Salah() {
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [])

  return <div className="salah-page salah-catalog">
    <header className="salah-top">
      <div className="salah-top-bar">
        <Link className="salah-home" to="/" aria-label="Back to Salafic home">
          <ArrowLeft size={18} weight="bold" aria-hidden="true" />
          <span>Home</span>
        </Link>
        <div className="salah-heading">
          <h1>Salah prayers</h1>
          <p>Recite and follow along, word by word</p>
        </div>
        <span className="salah-top-tag" lang="ar" dir="rtl">الصلاة</span>
      </div>
    </header>

    <main className="salah-main salah-catalog-main">
      <section className="salah-catalog-hero">
        <p className="salah-eyebrow">Salah practice</p>
        <h2>Choose a prayer to begin</h2>
        <p>Open a prayer for a focused listening page. Recite aloud, follow each word as you speak, or hide the text and let the words appear as you confirm them.</p>
      </section>

      {salahCategories.map(category => <section
        key={category.id}
        className="salah-category"
        aria-labelledby={`salah-category-${category.id}`}
      >
        <div className="salah-picker-head">
          <div>
            <p className="salah-eyebrow">{category.arabicTitle}</p>
            <h2 id={`salah-category-${category.id}`}>{category.title}</h2>
          </div>
          <p className="salah-picker-intro">{category.intro}</p>
        </div>
        <div className="salah-picker-grid">
          {category.prayers.map((prayer, index) => <Link
            key={prayer.id}
            to={`/salah/${prayer.id}`}
            className="salah-picker-card"
            aria-label={`Open ${prayer.label} — ${prayer.summary}`}
          >
            <span className="salah-picker-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
            <span className="salah-picker-copy">
              <strong>{prayer.label}</strong>
              <span className="salah-picker-summary">{prayer.summary}</span>
              <span className="salah-picker-ar" lang="ar" dir="rtl">{prayer.arabicLabel}</span>
              <span className="salah-picker-source">{prayer.source}</span>
            </span>
            <span className="salah-picker-open" aria-hidden="true">
              <span>Open</span>
              <ArrowRight size={17} weight="bold" />
            </span>
          </Link>)}
        </div>
      </section>)}
    </main>
  </div>
}
