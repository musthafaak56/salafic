import { useRef, useState } from 'react'
import { Link, NavLink } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useCenter } from '../context/CenterContext'
import { useLanguage } from '../context/LanguageContext'
import ThemeToggle from './ThemeToggle'
import Button from './Button'
import { inputClass } from './Field'
import { act } from '../lib/platform'
import { useManagementShell } from './ManagementShell'

export function Shell({
  children,
  title,
  eyebrow,
  description,
  actions,
  dir,
  lang,
  sidebar,
}) {
  const managed = useManagementShell()
  const localSidebar = !managed && sidebar
  return (
    <>
      <PlatformHeader />
      <main className={localSidebar ? 'platform-page dashboard-layout' : 'platform-page'} dir={dir} lang={lang}>
        {localSidebar && <aside className="dashboard-sidebar">{localSidebar}</aside>}
        <div className="dashboard-content">
        <header className="platform-heading">
          <div>
            {eyebrow && <p className="eyebrow">{eyebrow}</p>}
            <h1>{title}</h1>
            {description && <p className="lede">{description}</p>}
          </div>
          {actions}
        </header>
        {children}
        </div>
      </main>
      <footer className="platform-footer">
        Salafic · A place for every community.
      </footer>
    </>
  )
}
export function PlatformHeader() {
  const { user, profile, logout } = useAuth()
  const context = useCenter()
  const { language, setLanguage } = useLanguage()
  const managed = useManagementShell()
  const [open, setOpen] = useState(false)
  const mine = profile?.centers?.find((c) => c.id === context?.centerId)
  return (
    <header className="platform-header">
      <div className="platform-nav">
        <Link className="platform-brand" to="/">
          Salafic<span>Community, connected.</span>
        </Link>
        <button
          className="mobile-menu"
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls="platform-nav"
        >
          Menu
        </button>
        <nav
          id="platform-nav"
          className={open ? 'is-open' : ''}
          aria-label="Main navigation"
        >
          <NavLink to="/centers">Find a center</NavLink>
          <NavLink to="/quran">Quran</NavLink>
          <NavLink to="/salah">Salah</NavLink>
          {!user && <NavLink to="/register">Register a center</NavLink>}
          {!managed && <>
          {user && <NavLink to="/onboarding">My requests</NavLink>}
          {user && !!profile?.centers?.length && <NavLink to="/centers">My centers</NavLink>}
          {profile?.role === 'superadmin' && (
            <NavLink to="/platform">Review requests</NavLink>
          )}
          {context && (mine || profile?.role === 'superadmin') && (
            <Link to={`${context.base}/admin`}>Manage center</Link>
          )}
          </>}
        </nav>
        <div className="platform-account">
          <select
            aria-label="Interface language"
            className="language-select"
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
          >
            <option value="">Center language</option>
            <option value="en">English</option>
            <option value="ml">മലയാളം</option>
            <option value="ar">العربية</option>
          </select>
          <ThemeToggle />
          {user ? (
            <Button className={managed ? 'management-header-signout' : undefined} variant="ghost" onClick={logout}>
              Sign out
            </Button>
          ) : (
            <Link to="/login">Sign in</Link>
          )}
        </div>
      </div>
    </header>
  )
}
export function Input({ label, value, onChange, options, ...props }) {
  const id = props.id || label.toLowerCase().replace(/[^a-z0-9]+/g, '-')
  return (
    <label className="platform-field" htmlFor={id}>
      <span>{label}</span>
      {options ? (
        <select
          id={id}
          className={inputClass}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          {...props}
        >
          {options.map((o) => (
            <option
              key={typeof o === 'string' ? o : o.value}
              value={typeof o === 'string' ? o : o.value}
            >
              {typeof o === 'string' ? o : o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          className={inputClass}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          {...props}
        />
      )}
    </label>
  )
}
export function Message({ error, children }) {
  return (
    <p
      className={error ? 'platform-error' : 'platform-message'}
      role={error ? 'alert' : 'status'}
    >
      {children}
    </p>
  )
}
export function useAction() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('')
  async function run(task, success = 'Saved.') {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await task()
      setMessage(success)
      return result
    } catch (e) {
      setError(e.message)
      return null
    } finally {
      setBusy(false)
    }
  }
  return {
    busy,
    run,
    feedback: (
      <>
        {error && <Message error>{error}</Message>}
        {message && <Message>{message}</Message>}
      </>
    ),
  }
}
export const CENTER_INITIAL = {
  displayName: '',
  type: 'masjid',
  city: '',
  countryCode: '',
  address: '',
  latitude: '',
  longitude: '',
  mapsUrl: '',
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  currency: 'USD',
  locale: 'en',
  description: '',
  slug: '',
  designatedAdminEmail: '',
}
export function CenterFields({
  value,
  onChange,
  request = false,
  designatedAdmin = true,
  currencyLocked = false,
}) {
  const set = (key) => (val) => onChange({ ...value, [key]: val })
  return (
    <div className="platform-fields">
      <Input
        label="Center name"
        value={value.displayName}
        onChange={set('displayName')}
        required
        maxLength={120}
      />
      <Input
        label="Type"
        value={value.type}
        onChange={set('type')}
        options={['masjid', 'center']}
      />
      <Input label="City" value={value.city} onChange={set('city')} required />
      <Input
        label="Country code"
        placeholder="IN, AE, GB…"
        value={value.countryCode}
        onChange={set('countryCode')}
        required
        maxLength={2}
      />
      <Input
        label="Address"
        value={value.address}
        onChange={set('address')}
        required
        maxLength={300}
      />
      <MapLocationField value={value} onChange={onChange} required={request} />
      <Input
        label="Currency"
        value={value.currency}
        onChange={set('currency')}
        disabled={currencyLocked}
        options={Intl.supportedValuesOf('currency')}
      />
      <Input
        label="Display language"
        value={value.locale}
        onChange={set('locale')}
        options={[
          { value: 'en', label: 'English' },
          { value: 'ml', label: 'Malayalam' },
          { value: 'ar', label: 'Arabic' },
        ]}
      />
      <Input
        label="Description"
        value={value.description}
        onChange={set('description')}
        maxLength={1000}
      />
      {!request && (
        <>
          <Input
            label="Center URL"
            value={value.slug}
            onChange={set('slug')}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            required
          />
          <Input
            label="Time format"
            value={value.timeFormat || '12'}
            onChange={set('timeFormat')}
            options={[
              { value: '12', label: '12-hour' },
              { value: '24', label: '24-hour' },
            ]}
          />
          <Input
            label="Hijri date adjustment (days)"
            type="number"
            min="-2"
            max="2"
            step="1"
            value={value.hijriAdjustment || 0}
            onChange={set('hijriAdjustment')}
          />
          {['finances', 'events', 'forms'].map((key) => (
            <label className="platform-check" key={key}>
              <input
                type="checkbox"
                checked={value.modules?.[key] !== false}
                onChange={(e) =>
                  onChange({
                    ...value,
                    modules: { ...value.modules, [key]: e.target.checked },
                  })
                }
              />
              Show {key} publicly
            </label>
          ))}
        </>
      )}
      {request && (
        <>
          <Input
            label="Center URL"
            placeholder="your-center-name"
            value={value.slug}
            onChange={set('slug')}
            pattern="[a-z0-9]+(-[a-z0-9]+)*"
            required
          />
          {designatedAdmin && <Input
            label="Designated admin email"
            type="email"
            value={value.designatedAdminEmail}
            onChange={set('designatedAdminEmail')}
            required
          />}
        </>
      )}
      {!request && (
        <>
          <Input
            label="Logo URL (HTTPS)"
            type="url"
            value={value.logoUrl}
            onChange={set('logoUrl')}
          />
          <Input
            label="Cover image URL (HTTPS)"
            type="url"
            value={value.coverUrl}
            onChange={set('coverUrl')}
          />
          <Input
            label="Public contact email"
            type="email"
            value={value.contactEmail}
            onChange={set('contactEmail')}
          />
          <Input
            label="Public phone number"
            type="tel"
            value={value.phone}
            onChange={set('phone')}
          />
          <Input
            label="Website (HTTPS)"
            type="url"
            value={value.websiteUrl}
            onChange={set('websiteUrl')}
          />
        </>
      )}
    </div>
  )
}

function MapLocationField({ value, onChange, required }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sequence = useRef(0)
  async function check() {
    const current = ++sequence.current
    setBusy(true)
    setError('')
    try {
      const location = await act('resolveLocation', { mapsUrl: value.mapsUrl })
      if (current === sequence.current) onChange((previous) => ({ ...previous, ...location }))
    } catch (e) {
      if (current === sequence.current) setError(e.message)
    } finally {
      if (current === sequence.current) setBusy(false)
    }
  }
  return <div className="map-location-field">
    <Input label="Google Maps link" type="url" placeholder="https://maps.app.goo.gl/…" value={value.mapsUrl} required={required} maxLength={8192} onChange={(mapsUrl) => {
      sequence.current++
      setBusy(false)
      setError('')
      onChange({ ...value, mapsUrl, latitude: '', longitude: '', timezone: '' })
    }} />
    <p className="platform-hint">Open your center or dropped pin in Google Maps and copy the full address from your browser. If you have a short share link, open it first. The full place URL must include coordinates; we’ll find the timezone without a paid map service.</p>
    <Button type="button" variant="outline" loading={busy} disabled={!value.mapsUrl} onClick={check}>Check location</Button>
    {error && <Message error>{error}</Message>}
    {value.latitude !== '' && value.latitude != null && value.longitude !== '' && value.longitude != null && <p className="platform-hint" role="status">
      Location ready · {value.timezone} · <a target="_blank" rel="noopener noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${value.latitude},${value.longitude}`}>View selected pin</a>
    </p>}
  </div>
}
