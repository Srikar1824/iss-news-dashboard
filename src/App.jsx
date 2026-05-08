import { useEffect, useMemo, useRef, useState } from 'react'
import {
  MapContainer,
  Marker,
  Polyline,
  Popup,
  TileLayer,
  Tooltip,
  useMap,
} from 'react-leaflet'
import L from 'leaflet'
import { Doughnut, Line } from 'react-chartjs-2'
import {
  ArcElement,
  CategoryScale,
  Chart as ChartJS,
  Legend,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip as ChartTooltip,
} from 'chart.js'
import toast, { Toaster } from 'react-hot-toast'
import './App.css'

ChartJS.register(
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  ArcElement,
  Legend,
  ChartTooltip,
)

const ISS_API_BASE = 'https://api.open-notify.org'
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/reverse'
const CHAT_API_URL =
  'https://api-inference.huggingface.co/models/mistralai/Mistral-7B-Instruct-v0.2'
const NEWS_CACHE_KEY = 'dashboard_news_cache_v1'
const CHAT_HISTORY_KEY = 'dashboard_chat_messages_v1'
const THEME_KEY = 'dashboard_theme_v1'
const ISS_LAST_POINT_KEY = 'dashboard_iss_last_point_v1'
const ASTRO_CACHE_KEY = 'dashboard_astro_cache_v1'
const ISS_MAX_TRAJECTORY = 15
const ISS_MAX_SPEED_POINTS = 30
const CHAT_MAX_MESSAGES = 30
const NEWS_TTL_MS = 15 * 60 * 1000
const ISS_POLL_MS = 15 * 1000

const NEWS_CATEGORIES = ['technology', 'science']
const NEWS_PAGE_SIZE = 5

const defaultCenter = [0, 0]
const REQUEST_TIMEOUT_MS = 10000

const ISS_PATHS = ['iss-now.json', 'astros.json']
const ISS_POSITION_FALLBACK_URL = 'https://api.wheretheiss.at/v1/satellites/25544'
const ISS_ASTROS_FALLBACK_URL = 'https://corquaid.github.io/international-space-station-APIs/JSON/people-in-space.json'
const ISS_ASTROS_FALLBACK_URL_2 = 'https://api.wheretheiss.at/v1/astronauts'
const ISS_PROXY_PREFIXES = [
  'https://corsproxy.io/?',
  'https://api.allorigins.win/raw?url=',
]

function buildIssUrls(path, nonce) {
  const cacheBust = `t=${nonce}`
  const directHttp = `http://api.open-notify.org/${path}?${cacheBust}`
  const directHttps = `${ISS_API_BASE}/${path}?${cacheBust}`
  return [
    directHttps,
    ...ISS_PROXY_PREFIXES.map((proxy) => `${proxy}${encodeURIComponent(directHttp)}`),
  ]
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchJson(
  url,
  { timeoutMs = REQUEST_TIMEOUT_MS, headers = {}, requestInit = {} } = {},
) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      ...requestInit,
      headers: { ...(requestInit.headers || {}), ...headers },
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

async function fetchJsonWithRetries(
  urls,
  {
    retries = 2,
    timeoutMs = REQUEST_TIMEOUT_MS,
    headers = {},
    backoffMs = 500,
    requestInit = {},
  } = {},
) {
  let lastError = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    for (const url of urls) {
      try {
        return await fetchJson(url, { timeoutMs, headers, requestInit })
      } catch (error) {
        lastError = error
      }
    }
    if (attempt < retries) {
      await sleep(backoffMs * (attempt + 1))
    }
  }
  throw lastError || new Error('Request failed')
}

function calculateSpeed(pos1, pos2, timeDiffSeconds) {
  const R = 6371
  const toRad = (deg) => deg * (Math.PI / 180)
  const dLat = toRad(pos2.lat - pos1.lat)
  const dLon = toRad(pos2.lng - pos1.lng)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(pos1.lat)) *
      Math.cos(toRad(pos2.lat)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  const distance = R * c
  const speedKmh = (distance / Math.max(timeDiffSeconds, 1)) * 3600
  return speedKmh
}

function formatDate(iso) {
  if (!iso) return 'Unknown date'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? 'Unknown date' : date.toLocaleString()
}

function getCachedNews() {
  try {
    const raw = localStorage.getItem(NEWS_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed?.savedAt || !parsed?.data) return null
    if (Date.now() - parsed.savedAt > NEWS_TTL_MS) return null
    return parsed.data
  } catch {
    return null
  }
}

function setCachedNews(data) {
  localStorage.setItem(
    NEWS_CACHE_KEY,
    JSON.stringify({ savedAt: Date.now(), data }),
  )
}

function getCachedIssPoint() {
  try {
    const raw = localStorage.getItem(ISS_LAST_POINT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (
      typeof parsed?.lat !== 'number' ||
      typeof parsed?.lon !== 'number' ||
      typeof parsed?.timestamp !== 'number'
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function setCachedIssPoint(point) {
  localStorage.setItem(ISS_LAST_POINT_KEY, JSON.stringify(point))
}

function getCachedAstros() {
  try {
    const raw = localStorage.getItem(ASTRO_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (typeof parsed?.total !== 'number' || !Array.isArray(parsed?.names)) return null
    return parsed
  } catch {
    return null
  }
}

function setCachedAstros(astros) {
  localStorage.setItem(ASTRO_CACHE_KEY, JSON.stringify(astros))
}

function normalizeNewsArticle(article, category) {
  return {
    id: article.url || `${category}-${article.title}-${article.publishedAt}`,
    title: article.title || 'Untitled',
    source: article.source?.name || 'Unknown source',
    author: article.author || 'Unknown author',
    date: article.publishedAt || '',
    image:
      article.urlToImage ||
      'https://images.unsplash.com/photo-1446776811953-b23d57bd21aa?auto=format&fit=crop&w=800&q=60',
    description: article.description || 'No description available.',
    url: article.url || '#',
    category,
  }
}

function MapRecenter({ center }) {
  const map = useMap()

  useEffect(() => {
    if (!center) return
    map.setView(center)
  }, [center, map])

  return null
}

function App() {
  const messageIdRef = useRef(0)
  const latestIssRef = useRef(null)
  const issIntervalRef = useRef(null)
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem(THEME_KEY)
    return saved || 'light'
  })
  const [issPoints, setIssPoints] = useState(() => {
    const cached = getCachedIssPoint()
    return cached ? [cached] : []
  })
  const [speedPoints, setSpeedPoints] = useState([])
  const [currentPlace, setCurrentPlace] = useState('Unknown location')
  const [isIssLoading, setIsIssLoading] = useState(false)
  const [issError, setIssError] = useState('')
  const [astroError, setAstroError] = useState('')
  const [lastIssUpdate, setLastIssUpdate] = useState(null)
  const [peopleInSpace, setPeopleInSpace] = useState(
    () => getCachedAstros() || { total: 0, names: [] },
  )

  const [newsByCategory, setNewsByCategory] = useState(() => getCachedNews() || {})
  const [newsLoading, setNewsLoading] = useState(false)
  const [newsError, setNewsError] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [sortBy, setSortBy] = useState('date')
  const [activeCategoryFilter, setActiveCategoryFilter] = useState('all')
  const [expandedNewsId, setExpandedNewsId] = useState(null)

  const [isChatOpen, setIsChatOpen] = useState(false)
  const [chatInput, setChatInput] = useState('')
  const [chatLoading, setChatLoading] = useState(false)
  const [chatMessages, setChatMessages] = useState(() => {
    try {
      const raw = localStorage.getItem(CHAT_HISTORY_KEY)
      return raw ? JSON.parse(raw) : []
    } catch {
      return []
    }
  })

  const latestIssPoint = issPoints.at(-1)
  const latestSpeed = speedPoints.at(-1)?.speedKmh || 0

  function nextMessageId() {
    const id = `m-${messageIdRef.current}`
    messageIdRef.current += 1
    return id
  }

  const issMarker = useMemo(
    () =>
      L.divIcon({
        className: 'iss-marker',
        html: '🛰️',
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      }),
    [],
  )

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    localStorage.setItem(THEME_KEY, theme)
  }, [theme])

  useEffect(() => {
    localStorage.setItem(
      CHAT_HISTORY_KEY,
      JSON.stringify(chatMessages.slice(-CHAT_MAX_MESSAGES)),
    )
  }, [chatMessages])

  async function reverseGeocode(lat, lon) {
    try {
      const url = `${NOMINATIM_URL}?format=jsonv2&lat=${lat}&lon=${lon}`
      const data = await fetchJsonWithRetries([url], {
        retries: 1,
        timeoutMs: 8000,
        headers: { Accept: 'application/json' },
      })
      const place =
        data?.address?.city ||
        data?.address?.town ||
        data?.address?.village ||
        data?.address?.state ||
        data?.address?.country ||
        data?.name ||
        data?.display_name?.split(',')[0] ||
        'Ocean / Unnamed region'
      return place
    } catch {
      return 'Ocean / Unnamed region'
    }
  }

  async function fetchIssPosition() {
    setIsIssLoading(true)
    setIssError('')
    try {
      const nonce = Date.now()
      let payload = null
      let lat = NaN
      let lon = NaN
      let timestamp = Math.floor(Date.now() / 1000)
      const observedAt = Math.floor(Date.now() / 1000)

      try {
        payload = await fetchJsonWithRetries(buildIssUrls(ISS_PATHS[0], nonce), {
          retries: 2,
          timeoutMs: 10000,
        })
        lat = Number(payload?.iss_position?.latitude)
        lon = Number(payload?.iss_position?.longitude)
        timestamp = Number(payload?.timestamp || timestamp)
      } catch {
        const fallbackPayload = await fetchJsonWithRetries([ISS_POSITION_FALLBACK_URL], {
          retries: 2,
          timeoutMs: 10000,
        })
        lat = Number(fallbackPayload?.latitude)
        lon = Number(fallbackPayload?.longitude)
        timestamp = Number(fallbackPayload?.timestamp || timestamp)
        toast('Using fallback ISS source')
      }

      if (Number.isNaN(lat) || Number.isNaN(lon)) {
        throw new Error('Invalid ISS coordinates received')
      }

      // Use local observation time for stable chart updates even if remote timestamps are stale.
      const nextPoint = { lat, lon, timestamp: observedAt, sourceTimestamp: timestamp }
      const prevPoint = latestIssRef.current
      latestIssRef.current = nextPoint
      setCachedIssPoint(nextPoint)
      setLastIssUpdate(new Date().toLocaleTimeString())
      setIssPoints((prev) => [...prev, nextPoint].slice(-ISS_MAX_TRAJECTORY))
      setCurrentPlace(await reverseGeocode(lat, lon))

      setSpeedPoints((prevSpeeds) => {
        if (!prevPoint) {
          return [...prevSpeeds, { timestamp: observedAt, speedKmh: 0 }].slice(
            -ISS_MAX_SPEED_POINTS,
          )
        }

        const timeDiffSeconds = Math.max(observedAt - prevPoint.timestamp, 1)
        const speedKmh = calculateSpeed(
          { lat: prevPoint.lat, lng: prevPoint.lon },
          { lat, lng: lon },
          timeDiffSeconds,
        )

        return [...prevSpeeds, { timestamp: observedAt, speedKmh }].slice(
          -ISS_MAX_SPEED_POINTS,
        )
      })
    } catch (error) {
      const cachedPoint = getCachedIssPoint()
      if (cachedPoint && issPoints.length === 0) {
        latestIssRef.current = cachedPoint
        setIssPoints([cachedPoint])
        setCurrentPlace('Last known ISS location (cached)')
      }
      const errorMessage = String(error?.message || 'network issue')
      if (errorMessage.includes('429')) {
        setIssError(
          'ISS API is rate-limited right now (HTTP 429). Showing last known position and auto-retrying every 15s.',
        )
      } else {
        setIssError(`ISS fetch failed (${errorMessage}). Retry using the button.`)
        toast.error('ISS update failed')
      }
    } finally {
      setIsIssLoading(false)
    }
  }

  async function fetchPeopleInSpace() {
    setAstroError('')
    try {
      let data
      try {
        data = await fetchJsonWithRetries(buildIssUrls(ISS_PATHS[1], Date.now()), {
          retries: 2,
          timeoutMs: 10000,
        })
      } catch {
        try {
          data = await fetchJsonWithRetries([ISS_ASTROS_FALLBACK_URL], {
            retries: 2,
            timeoutMs: 10000,
          })
        } catch {
          data = await fetchJsonWithRetries([ISS_ASTROS_FALLBACK_URL_2], {
            retries: 2,
            timeoutMs: 10000,
          })
        }
      }
      const peopleArray = Array.isArray(data?.people)
        ? data.people
        : Array.isArray(data)
          ? data
          : Array.isArray(data?.astronauts)
            ? data.astronauts
            : []
      const names = peopleArray
        .map((p) => p?.name || p?.fullname || p?.person?.name)
        .filter(Boolean)
      const total = Number(data?.number || data?.total || names.length || 0)

      const normalized = { total, names }
      setPeopleInSpace(normalized)
      setCachedAstros(normalized)
    } catch (error) {
      const cached = getCachedAstros()
      if (cached) {
        setPeopleInSpace(cached)
      }
      setAstroError(
        `Astronaut data unavailable (${error.message || 'request failed'}). Showing cached value.`,
      )
      toast.error('Failed to load people in space')
    }
  }

  async function fetchNewsCategory(category, forceRefresh = false) {
    const gnewsApiKey =
      import.meta.env.VITE_GNEWS_API_KEY || import.meta.env.VITE_NEWS_API_KEY
    const newsApiKey = import.meta.env.VITE_NEWS_API_KEY
    if (!gnewsApiKey && !newsApiKey) {
      throw new Error('Set VITE_GNEWS_API_KEY (or VITE_NEWS_API_KEY) in .env')
    }

    const gnewsParams = new URLSearchParams({
      category,
      max: String(NEWS_PAGE_SIZE),
      lang: 'en',
      apikey: gnewsApiKey || '',
    })
    const gnewsUrl = `https://gnews.io/api/v4/top-headlines?${gnewsParams.toString()}`

    const newsApiParams = new URLSearchParams({
      category,
      pageSize: String(NEWS_PAGE_SIZE),
      language: 'en',
      apiKey: newsApiKey || '',
    })
    const newsApiUrl = `https://newsapi.org/v2/top-headlines?${newsApiParams.toString()}`

    let data
    try {
      data = await fetchJsonWithRetries([gnewsUrl], {
        retries: 2,
        timeoutMs: 12000,
      })
      if (data?.errors?.length) {
        throw new Error(data.errors[0])
      }
    } catch {
      if (!newsApiKey) {
        throw new Error(`GNews fetch failed for ${category}`)
      }
      data = await fetchJsonWithRetries([newsApiUrl], {
        retries: 2,
        timeoutMs: 12000,
      })
    }
    const incoming = Array.isArray(data?.articles) ? data.articles : []
    const normalized = incoming
      .slice(0, NEWS_PAGE_SIZE)
      .map((article) => normalizeNewsArticle(article, category))

    setNewsByCategory((prev) => {
      const next = { ...prev, [category]: normalized }
      setCachedNews(next)
      return next
    })

    if (forceRefresh) toast.success(`${category} news refreshed`)
  }

  async function fetchAllNews(forceRefresh = false) {
    const cached = getCachedNews()
    if (cached && !forceRefresh) {
      setNewsByCategory(cached)
      return
    }
    setNewsLoading(true)
    setNewsError('')
    try {
      await Promise.all(
        NEWS_CATEGORIES.map((category) => fetchNewsCategory(category, forceRefresh)),
      )
    } catch (error) {
      if (cached) {
        setNewsByCategory(cached)
      }
      setNewsError(error.message || 'Failed to load news')
    } finally {
      setNewsLoading(false)
    }
  }

  async function refreshCategory(category) {
    try {
      setNewsError('')
      await fetchNewsCategory(category, true)
    } catch (error) {
      setNewsError(error.message || `Failed to refresh ${category}`)
    }
  }

  useEffect(() => {
    // Initial one-time hydration from APIs.
    fetchIssPosition()
    fetchPeopleInSpace()
    fetchAllNews()

    if (issIntervalRef.current) {
      clearInterval(issIntervalRef.current)
    }
    issIntervalRef.current = setInterval(() => {
      fetchIssPosition()
    }, ISS_POLL_MS)

    return () => {
      if (issIntervalRef.current) {
        clearInterval(issIntervalRef.current)
        issIntervalRef.current = null
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const allArticles = useMemo(() => {
    const flat = Object.values(newsByCategory).flat()
    return flat
      .filter((article) => {
        const inCategory =
          activeCategoryFilter === 'all' || article.category === activeCategoryFilter
        const query = searchQuery.trim().toLowerCase()
        const matchesQuery =
          !query ||
          article.title.toLowerCase().includes(query) ||
          article.description.toLowerCase().includes(query) ||
          article.source.toLowerCase().includes(query)
        return inCategory && matchesQuery
      })
      .sort((a, b) => {
        if (sortBy === 'source') return a.source.localeCompare(b.source)
        return new Date(b.date).getTime() - new Date(a.date).getTime()
      })
  }, [activeCategoryFilter, newsByCategory, searchQuery, sortBy])

  const speedChartData = {
    labels: speedPoints.map((p) => new Date(p.timestamp * 1000).toLocaleTimeString()),
    datasets: [
      {
        label: 'ISS Speed (km/h)',
        data: speedPoints.map((p) => Number(p.speedKmh.toFixed(2))),
        borderColor: '#4f46e5',
        backgroundColor: 'rgba(79, 70, 229, 0.18)',
        tension: 0.3,
        fill: true,
      },
    ],
  }

  const newsDistributionData = {
    labels: NEWS_CATEGORIES,
    datasets: [
      {
        data: NEWS_CATEGORIES.map((cat) => newsByCategory[cat]?.length || 0),
        backgroundColor: ['#06b6d4', '#14b8a6'],
      },
    ],
  }

  async function sendChat() {
    const question = chatInput.trim()
    if (!question || chatLoading) return

    const userMessage = { role: 'user', text: question, ts: nextMessageId() }
    setChatMessages((prev) => [...prev, userMessage].slice(-CHAT_MAX_MESSAGES))
    setChatInput('')
    setChatLoading(true)

    const aiToken = import.meta.env.VITE_AI_TOKEN
    if (!aiToken) {
      setChatMessages((prev) =>
        [
          ...prev,
          {
            role: 'assistant',
            text: 'AI token missing. Add VITE_AI_TOKEN in .env to enable chat.',
            ts: nextMessageId(),
          },
        ].slice(-CHAT_MAX_MESSAGES),
      )
      setChatLoading(false)
      return
    }

    const context = {
      iss: {
        latitude: latestIssPoint?.lat || 0,
        longitude: latestIssPoint?.lon || 0,
        speedKmh: Number(latestSpeed.toFixed(2)),
        place: currentPlace,
        positionsTracked: issPoints.length,
      },
      astronauts: peopleInSpace,
      news: allArticles.slice(0, 10).map((a) => ({
        title: a.title,
        source: a.source,
        date: a.date,
        summary: a.description,
        category: a.category,
      })),
    }

    const prompt = `
You are a strict dashboard assistant.
You can ONLY answer from the JSON context below.
If answer is not in context, reply exactly: "I can only answer from ISS and News dashboard data."

Context JSON:
${JSON.stringify(context, null, 2)}

Question: ${question}
Answer:
`.trim()

    try {
      const requestBody = {
        inputs: prompt,
        parameters: { max_new_tokens: 180, temperature: 0.2 },
      }
      const headers = {
        Authorization: `Bearer ${aiToken}`,
        'Content-Type': 'application/json',
      }

      let data = await fetchJsonWithRetries([CHAT_API_URL], {
        retries: 1,
        timeoutMs: 30000,
        headers,
        requestInit: {
          method: 'POST',
          body: JSON.stringify(requestBody),
        },
      }).catch(async () => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), 30000)
        const response = await fetch(CHAT_API_URL, {
          method: 'POST',
          headers,
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        })
        clearTimeout(timer)
        if (!response.ok) {
          throw new Error(`AI request failed with ${response.status}`)
        }
        return response.json()
      })

      if (data?.error && data?.estimated_time) {
        await sleep(Math.ceil(Number(data.estimated_time) * 1000))
        const response = await fetch(CHAT_API_URL, {
          method: 'POST',
          headers,
          body: JSON.stringify(requestBody),
        })
        if (!response.ok) throw new Error('AI still loading, please retry')
        data = await response.json()
      }

      if (data?.error) {
        throw new Error(data.error)
      }

      const rawText = Array.isArray(data)
        ? data[0]?.generated_text || ''
        : data?.generated_text || ''
      const answer = rawText.includes('Answer:')
        ? rawText.split('Answer:').pop().trim()
        : rawText.trim()

      setChatMessages((prev) =>
        [...prev, { role: 'assistant', text: answer, ts: nextMessageId() }].slice(
          -CHAT_MAX_MESSAGES,
        ),
      )
    } catch (error) {
      setChatMessages((prev) =>
        [
          ...prev,
          {
            role: 'assistant',
            text: `AI request failed: ${error.message || 'temporary issue'}`,
            ts: nextMessageId(),
          },
        ].slice(-CHAT_MAX_MESSAGES),
      )
    } finally {
      setChatLoading(false)
    }
  }

  return (
    <div className="app">
      <Toaster position="top-right" />
      <header className="header card">
        <h1>Space and News Dashboard</h1>
        <button
          type="button"
          className="btn"
          onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        >
          {theme === 'dark' ? 'Switch to Light' : 'Switch to Dark'}
        </button>
      </header>

      <main className="grid">
        <section className="card">
          <div className="section-title">
            <h2>Live ISS Tracking</h2>
            <button
              type="button"
              className="btn"
              onClick={() => fetchIssPosition(true)}
              disabled={isIssLoading}
            >
              {isIssLoading ? 'Refreshing...' : 'Refresh ISS'}
            </button>
          </div>
          {issError && (
            <div className="error-box">
              <p>{issError}</p>
              <button type="button" className="btn" onClick={() => fetchIssPosition(true)}>
                Retry ISS
              </button>
            </div>
          )}
          {astroError && (
            <div className="error-box">
              <p>{astroError}</p>
              <button type="button" className="btn" onClick={fetchPeopleInSpace}>
                Retry Astronauts
              </button>
            </div>
          )}
          <div className="stats">
            <p>
              <strong>Latitude:</strong> {latestIssPoint?.lat?.toFixed(4) || '--'}
            </p>
            <p>
              <strong>Longitude:</strong> {latestIssPoint?.lon?.toFixed(4) || '--'}
            </p>
            <p>
              <strong>Speed:</strong> {latestSpeed.toFixed(2)} km/h
            </p>
            <p>
              <strong>Nearest place:</strong> {currentPlace || 'Ocean / Unnamed region'}
            </p>
            <p>
              <strong>Positions tracked:</strong> {issPoints.length}
            </p>
            <p>
              <strong>People in space:</strong> {peopleInSpace.total}
            </p>
            <p>
              <strong>Last update:</strong> {lastIssUpdate || 'Waiting for first update...'}
            </p>
          </div>
          <div className="astro-list">
            {peopleInSpace.names.slice(0, 10).map((name) => (
              <span key={name}>{name}</span>
            ))}
          </div>
          <MapContainer
            center={latestIssPoint ? [latestIssPoint.lat, latestIssPoint.lon] : defaultCenter}
            zoom={3}
            scrollWheelZoom
            className="map"
          >
            <MapRecenter
              center={latestIssPoint ? [latestIssPoint.lat, latestIssPoint.lon] : null}
            />
            <TileLayer
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
            {latestIssPoint && (
              <Marker position={[latestIssPoint.lat, latestIssPoint.lon]} icon={issMarker}>
                <Popup>
                  ISS is near {currentPlace}
                  <br />
                  {latestIssPoint.lat.toFixed(3)}, {latestIssPoint.lon.toFixed(3)}
                </Popup>
                <Tooltip permanent direction="top">
                  ISS Live
                </Tooltip>
              </Marker>
            )}
            {issPoints.length > 1 && (
              <Polyline
                positions={issPoints.map((p) => [p.lat, p.lon])}
                pathOptions={{ color: '#f97316', weight: 3 }}
              />
            )}
          </MapContainer>
        </section>

        <section className="card">
          <div className="section-title">
            <h2>Latest News</h2>
            <button type="button" className="btn" onClick={() => fetchAllNews(true)}>
              Refresh All
            </button>
          </div>
          <div className="category-refresh">
            {NEWS_CATEGORIES.map((category) => (
              <button
                key={category}
                type="button"
                className="btn"
                onClick={() => refreshCategory(category)}
              >
                Refresh {category}
              </button>
            ))}
          </div>
          <div className="news-controls">
            <input
              type="text"
              placeholder="Search articles..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
              <option value="date">Sort by Date</option>
              <option value="source">Sort by Source</option>
            </select>
          </div>
          {newsLoading && <p className="loading">Loading news...</p>}
          {newsError && (
            <div className="error-box">
              <p>{newsError}</p>
              <button type="button" className="btn" onClick={() => fetchAllNews(true)}>
                Retry
              </button>
            </div>
          )}
          <div className="news-grid">
            {allArticles.slice(0, 10).map((article) => (
              <article key={article.id} className="news-row">
                <div className="news-row-main">
                  <img src={article.image} alt={article.title} className="news-thumb" />
                  <h3 className="news-headline">{article.title}</h3>
                  <button
                    type="button"
                    className="expand-btn"
                    aria-label={
                      expandedNewsId === article.id
                        ? 'Collapse article details'
                        : 'Expand article details'
                    }
                    onClick={() =>
                      setExpandedNewsId((prev) => (prev === article.id ? null : article.id))
                    }
                  >
                    {expandedNewsId === article.id ? '▴' : '▾'}
                  </button>
                </div>
                <div
                  className={`news-row-details ${
                    expandedNewsId === article.id ? 'expanded' : ''
                  }`}
                >
                  <p className="meta">
                    {article.source} | {article.author} | {formatDate(article.date)}
                  </p>
                  <p>{article.description}</p>
                  <a href={article.url} target="_blank" rel="noreferrer" className="btn-link">
                    Read More
                  </a>
                </div>
              </article>
            ))}
            {!newsLoading && allArticles.length === 0 && (
              <p className="loading">No articles available right now.</p>
            )}
          </div>
        </section>

        <section className="card">
          <h2>ISS Speed Trend (last 30)</h2>
          <Line data={speedChartData} />
        </section>

        <section className="card">
          <h2>News Distribution</h2>
          <Doughnut
            data={newsDistributionData}
            options={{
              onClick: (_, elements) => {
                if (!elements.length) {
                  setActiveCategoryFilter('all')
                  return
                }
                const idx = elements[0].index
                setActiveCategoryFilter(NEWS_CATEGORIES[idx] || 'all')
              },
            }}
          />
          <p className="filter-note">Active filter: {activeCategoryFilter}</p>
        </section>
      </main>

      <button
        type="button"
        className="chat-fab"
        onClick={() => setIsChatOpen((prev) => !prev)}
      >
        {isChatOpen ? 'Close Chat' : 'AI Chat'}
      </button>

      {isChatOpen && (
        <section className="chat-window">
          <div className="chat-header">
            <h3>Dashboard AI</h3>
            <button
              type="button"
              className="btn"
              onClick={() => setChatMessages([])}
            >
              Clear
            </button>
          </div>
          <div className="chat-messages">
            {chatMessages.map((message) => (
              <div key={`${message.ts}-${message.role}`} className={`msg ${message.role}`}>
                {message.text}
              </div>
            ))}
            {chatLoading && <div className="msg assistant">Typing...</div>}
          </div>
          <div className="chat-input-wrap">
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Ask about ISS or news..."
              onKeyDown={(e) => {
                if (e.key === 'Enter') sendChat()
              }}
            />
            <button type="button" className="btn" onClick={sendChat}>
              Send
            </button>
          </div>
        </section>
      )}
    </div>
  )
}

export default App
