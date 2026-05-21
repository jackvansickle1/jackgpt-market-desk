import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  Bot,
  BriefcaseBusiness,
  CheckCircle2,
  Database,
  ExternalLink,
  FileText,
  Gauge,
  Layers,
  LineChart,
  Loader2,
  MessageSquare,
  Newspaper,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingDown,
  TrendingUp,
  Zap,
} from "lucide-react";

const EXAMPLES = ["NVDA", "MSFT", "AAPL", "CVS", "MCK", "WM", "JPM", "SPY", "BRK.B"];

function formatCurrency(value, currency = "USD") {
  if (typeof value !== "number" || Number.isNaN(value)) return "Unavailable";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: value >= 1000 ? 0 : 2,
  }).format(value);
}

function formatNumber(value) {
  if (typeof value !== "number" || Number.isNaN(value)) return "Unavailable";
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(value);
}

function formatCurrencyCompact(value, currency = "USD") {
  if (typeof value !== "number" || Number.isNaN(value)) return "Unavailable";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
}

function formatPercent(value) {
  if (typeof value !== "number" || Number.isNaN(value)) return "Unavailable";
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function formatRatio(value, suffix = "") {
  if (typeof value !== "number" || Number.isNaN(value)) return "Unavailable";
  return `${value.toFixed(2)}${suffix}`;
}

function formatDelta(value) {
  if (typeof value !== "number" || Number.isNaN(value)) return "0";
  return `${value > 0 ? "+" : ""}${value}`;
}

function formatDate(value) {
  if (!value) return "Unavailable";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(`${value}T00:00:00Z`));
}

function displayHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "source";
  }
}

function statusText(status) {
  if (status === "online") return "Online";
  if (status === "cached") return "Cached";
  if (status === "degraded") return "Degraded";
  if (status === "offline") return "Offline";
  return "Checking";
}

function sanitizeInput(value) {
  return value.toUpperCase().replace(/[\s/]+/g, ".").replace(/[^A-Z0-9.\-]/g, "").slice(0, 12);
}

function App() {
  const [tickerInput, setTickerInput] = useState("NVDA");
  const [activeTicker, setActiveTicker] = useState("NVDA");
  const [report, setReport] = useState(null);
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [recent, setRecent] = useState(["NVDA", "MSFT", "AAPL"]);
  const [chartRange, setChartRange] = useState("6M");
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState("");
  const [news, setNews] = useState(null);
  const [newsLoading, setNewsLoading] = useState(false);
  const [newsError, setNewsError] = useState("");
  const abortRef = useRef(null);
  const chatAbortRef = useRef(null);
  const newsAbortRef = useRef(null);

  async function loadTicker(ticker) {
    const clean = sanitizeInput(ticker || "");
    if (!clean) {
      setError("Enter a ticker symbol to generate a market brief.");
      setReport(null);
      setLoading(false);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError("");
    setActiveTicker(clean);
    setTickerInput(clean);
    setReport(null);
    setNews(null);
    setNewsError("");
    setChatError("");
    chatAbortRef.current?.abort();
    newsAbortRef.current?.abort();

    try {
      const response = await fetch(`/api/analyze?ticker=${encodeURIComponent(clean)}`, {
        headers: { accept: "application/json" },
        cache: "no-store",
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.detail || `Market Desk returned ${response.status}`);
      }
      setReport(payload);
      loadNews(clean);
      setRecent((current) => [clean, ...current.filter((item) => item !== clean)].slice(0, 6));
    } catch (requestError) {
      if (requestError.name !== "AbortError") {
        setError(requestError.message || "Market data is temporarily unavailable.");
        setNewsLoading(false);
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }

  async function loadNews(ticker) {
    const clean = sanitizeInput(ticker || "");
    if (!clean) return;

    newsAbortRef.current?.abort();
    const controller = new AbortController();
    newsAbortRef.current = controller;

    setNewsLoading(true);
    setNewsError("");

    try {
      const response = await fetch(`/api/news?ticker=${encodeURIComponent(clean)}`, {
        headers: { accept: "application/json" },
        cache: "no-store",
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || `News lookup returned ${response.status}`);
      setNews(payload.news);
    } catch (requestError) {
      if (requestError.name !== "AbortError") {
        setNewsError(requestError.message || "News is temporarily unavailable.");
      }
    } finally {
      if (!controller.signal.aborted) setNewsLoading(false);
    }
  }

  async function loadHealth() {
    try {
      const response = await fetch("/health", { headers: { accept: "application/json" }, cache: "no-store" });
      if (!response.ok) throw new Error(`Health check returned ${response.status}`);
      setHealth(await response.json());
    } catch {
      setHealth({
        status: "degraded",
        dependencies: {
          backend: { status: "degraded", message: "Health endpoint was unreachable." },
          marketApi: { status: "checking", message: "Waiting for API status." },
          ollama: { status: "checking", message: "Waiting for AI status." },
          webSearch: { status: "checking", message: "Waiting for SearXNG status." },
        },
      });
    }
  }

  async function askChat(event) {
    event.preventDefault();
    const question = chatInput.trim();
    const ticker = quote?.ticker || activeTicker;
    if (!question || chatLoading || !ticker) return;

    chatAbortRef.current?.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;

    setChatLoading(true);
    setChatError("");
    setChatInput("");
    setChatMessages((current) => [...current, { role: "user", content: question }]);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ ticker, question }),
        signal: controller.signal,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || `Market Desk chat returned ${response.status}`);
      setChatMessages((current) => [
        ...current,
        {
          role: "assistant",
          content: payload.answer,
          status: payload.dependencies?.ollama,
          webSearch: payload.webSearch,
        },
      ]);
    } catch (requestError) {
      if (requestError.name !== "AbortError") {
        setChatError(requestError.message || "Chat is temporarily unavailable.");
      }
    } finally {
      if (!controller.signal.aborted) setChatLoading(false);
    }
  }

  const quote = report?.quote;
  const brief = report?.brief;
  const dependencies = report?.dependencies || health?.dependencies;
  const movePositive = (quote?.change || 0) >= 0;
  const chartPoints = quote?.chartPoints?.length > 1 ? quote.chartPoints : quote?.sessionPoints || [];

  useEffect(() => {
    loadTicker("NVDA");
    loadHealth();
    const interval = window.setInterval(loadHealth, 60000);
    return () => {
      window.clearInterval(interval);
      abortRef.current?.abort();
      chatAbortRef.current?.abort();
      newsAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!quote) {
      setChatMessages([]);
      return;
    }
    setChatMessages([
      {
        role: "assistant",
        content: `Ask me about ${quote.companyName || quote.ticker}. I have the current snapshot, valuation fields, chart-derived risk metrics, SEC filing data, this page's research brief, and optional web search for current context when your question needs it.`,
      },
    ]);
  }, [quote?.ticker]);

  const statCards = useMemo(
    () => [
      {
        label: "Latest price",
        value: quote ? formatCurrency(quote.price, quote.currency || "USD") : loading ? "Loading" : "Unavailable",
        helper: quote?.lastUpdated || (loading ? "Delayed quote feed" : "No quote loaded"),
        icon: LineChart,
      },
      {
        label: "Session move",
        value: quote ? formatPercent(quote.changePercent) : loading ? "Loading" : "Unavailable",
        helper: quote?.change
          ? `${formatCurrency(quote.change, quote.currency || "USD")} vs ${quote.changeBasis || "reference price"}`
          : loading
            ? "Compared with session reference"
            : "No session move loaded",
        icon: movePositive ? TrendingUp : TrendingDown,
        tone: movePositive ? "positive" : "negative",
      },
      {
        label: "Volume",
        value: quote ? formatNumber(quote.volume) : loading ? "Loading" : "Unavailable",
        helper: "Available public feed value",
        icon: BarChart3,
      },
      {
        label: "Risk meter",
        value: brief ? brief.riskLabel : loading ? "Calculating" : "Unavailable",
        helper: brief
          ? `${brief.riskScore}/100 demo score`
          : loading
            ? "Generated with data quality checks"
            : "No risk brief loaded",
        icon: Gauge,
        tone: brief?.riskLabel === "Elevated" ? "warning" : "positive",
      },
    ],
    [quote, brief, movePositive, loading],
  );

  function onSubmit(event) {
    event.preventDefault();
    loadTicker(tickerInput);
  }

  return (
    <div className="desk-shell">
      <header className="hero-panel">
        <nav className="topbar" aria-label="Market Desk">
          <a className="brand-lockup" href="https://jackgpt.org" aria-label="Back to JackGPT homepage">
            <span className="brand-mark"><LineChart size={20} /></span>
            <span>JackGPT</span>
          </a>
          <div className="topbar-actions">
            <StatusPill label="Backend" status={dependencies?.backend?.status || health?.status || "checking"} />
            <a href="https://jackgpt.org" className="ghost-link">
              Portfolio <ArrowUpRight size={15} />
            </a>
          </div>
        </nav>

        <section className="hero-grid">
          <div className="hero-copy">
            <span className="eyebrow">Public finance intelligence terminal</span>
            <h1>JackGPT Market Desk</h1>
            <p>
              AI-powered market intelligence, risk snapshots, and equity research demos.
            </p>
            <div className="disclaimer-inline">
              <ShieldCheck size={16} />
              Portfolio demo only. Generated research is not financial advice.
            </div>
          </div>

          <div className="terminal-card">
            <div className="terminal-head">
              <span className="terminal-dot green" />
              <span className="terminal-dot amber" />
              <span className="terminal-dot violet" />
              <span className="terminal-title">market-desk/read-only</span>
            </div>
            <form className="ticker-form" onSubmit={onSubmit}>
              <label htmlFor="ticker">Ticker search</label>
              <div className="ticker-row">
                <Search size={19} />
                <input
                  id="ticker"
                  value={tickerInput}
                  onChange={(event) => setTickerInput(sanitizeInput(event.target.value))}
                  placeholder="AAPL, MSFT, NVDA..."
                  autoComplete="off"
                  spellCheck="false"
                />
                <button type="submit" disabled={loading}>
                  {loading ? <Loader2 size={18} className="spin" /> : <Sparkles size={18} />}
                  Analyze
                </button>
              </div>
            </form>
            <div className="example-row" aria-label="Recent query examples">
              {[...new Set([...recent, ...EXAMPLES])].slice(0, 8).map((item) => (
                <button key={item} type="button" onClick={() => loadTicker(item)} disabled={loading && item === activeTicker}>
                  {item}
                </button>
              ))}
            </div>
          </div>
        </section>
      </header>

      {error && (
        <section className="message-card error-card" role="alert">
          <AlertTriangle size={20} />
          <div>
            <strong>Market snapshot unavailable</strong>
            <p>{error}</p>
          </div>
        </section>
      )}

      <main className="dashboard-grid">
        <section className="snapshot-panel">
          <PanelTitle eyebrow="Snapshot" title={quote ? `${quote.companyName} (${quote.ticker})` : activeTicker} icon={BriefcaseBusiness} />
          <div className="stat-grid">
            {statCards.map((card) => (
              <StatCard key={card.label} {...card} loading={loading && !quote} />
            ))}
          </div>

          <div className="detail-grid">
            <DetailItem label="Sector" value={quote?.sector} />
            <DetailItem label="Industry" value={quote?.industry} />
            <DetailItem label="Market cap" value={formatCurrencyCompact(quote?.marketCap, quote?.currency)} />
            <DetailItem label="52-week high" value={formatCurrency(quote?.fiftyTwoWeekHigh, quote?.currency)} />
            <DetailItem label="52-week low" value={formatCurrency(quote?.fiftyTwoWeekLow, quote?.currency)} />
            <DetailItem label="Beta" value={formatRatio(quote?.beta)} />
            <DetailItem label="P/E" value={formatRatio(quote?.peRatio, "x")} />
            <DetailItem label="Dividend yield" value={quote?.dividendYield ? formatPercent(quote.dividendYield * 100) : null} />
            <DetailItem label="Latest filing" value={formatDate(quote?.latestFilingDate)} />
          </div>
        </section>

        <aside className="status-panel">
          <PanelTitle eyebrow="System" title="Live service status" icon={Activity} />
          <DependencyRow name="Market API" dependency={dependencies?.marketApi} />
          <DependencyRow name="Ollama / AI" dependency={dependencies?.ollama} />
          <DependencyRow name="JackGPT Search" dependency={dependencies?.webSearch} />
          <DependencyRow name="Backend" dependency={dependencies?.backend} />
          <p className="source-note">{quote?.sourceNote || "Loading dependency status and public quote feed availability."}</p>
        </aside>

        <section className="chart-panel">
          <PanelTitle eyebrow="Signal" title={quote?.chartPoints?.length > 1 ? "Advanced price path" : "Session range"} icon={Zap} />
          {loading && !quote ? (
            <SkeletonBlock />
          ) : (
            <AdvancedChart
              points={chartPoints}
              currency={quote?.currency || "USD"}
              range={chartRange}
              onRangeChange={setChartRange}
              technicals={quote?.technicals}
            />
          )}
        </section>

        <section className="news-panel">
          <PanelTitle eyebrow="Market news" title={quote ? `Latest ${quote.ticker} headlines` : "Latest headlines"} icon={Newspaper} />
          <NewsPanel news={news} loading={newsLoading} error={newsError} quote={quote} />
        </section>

        <section className="fundamentals-panel">
          <PanelTitle eyebrow="Fundamentals" title="Valuation and risk facts" icon={Database} />
          <FundamentalsPanel quote={quote} loading={loading && !quote} />
        </section>

        <section className="analyst-panel">
          <PanelTitle eyebrow="Analyst Lens" title="Data-driven rating view" icon={Target} />
          <AnalystLens view={quote?.analystView} loading={loading && !quote} />
        </section>

        <section className="signals-panel">
          <PanelTitle eyebrow="Buy / Sell Signals" title="Popular signal stack" icon={Gauge} />
          <BuySellSignals signals={quote?.buySellSignals} loading={loading && !quote} />
        </section>

        <section className="financials-panel">
          <PanelTitle eyebrow="SEC Statements" title="Balance sheet, income, and cash flow" icon={FileText} />
          <FinancialStatements financials={quote?.financials} currency={quote?.currency || "USD"} loading={loading && !quote} />
        </section>

        <section className="source-intel-panel">
          <PanelTitle eyebrow="Source Intelligence" title="Filings, peers, and watchlist" icon={FileText} />
          <SourceIntelligence quote={quote} brief={brief} news={news} loading={loading && !quote} onSelectTicker={loadTicker} />
        </section>

        <section className="brief-panel">
          <PanelTitle eyebrow="Research Brief" title="Analyst-style demo summary" icon={Bot} />
          {loading && !brief ? (
            <BriefSkeleton />
          ) : (
            <ResearchBrief brief={brief} />
          )}
        </section>

        <section className="case-grid">
          <CaseColumn title="Bull case" items={brief?.bullCase} tone="bull" icon={TrendingUp} loading={loading && !brief} />
          <CaseColumn title="Bear case" items={brief?.bearCase} tone="bear" icon={TrendingDown} loading={loading && !brief} />
        </section>

        <section className="chat-panel">
          <PanelTitle eyebrow="Ask the desk" title="Stock-aware AI chat" icon={MessageSquare} />
          <StockChat
            quote={quote}
            messages={chatMessages}
            value={chatInput}
            onChange={setChatInput}
            onSubmit={askChat}
            loading={chatLoading}
            error={chatError}
          />
        </section>
      </main>
    </div>
  );
}

function PanelTitle({ eyebrow, title, icon: Icon }) {
  return (
    <div className="panel-title">
      <div>
        <span className="eyebrow small">{eyebrow}</span>
        <h2>{title}</h2>
      </div>
      <span className="panel-icon"><Icon size={19} /></span>
    </div>
  );
}

function StatusPill({ label, status }) {
  return (
    <span className={`status-pill ${status || "checking"}`}>
      <CheckCircle2 size={14} />
      {label ? `${label}: ` : ""}{statusText(status)}
    </span>
  );
}

function DependencyRow({ name, dependency }) {
  const status = dependency?.status || "checking";
  const message = dependency?.message || "Checking dependency status.";
  return (
    <div className="dependency-row">
      <div>
        <strong>{name}</strong>
        <p title={message}>{message}</p>
      </div>
      <StatusPill label="" status={status} />
    </div>
  );
}

function StatCard({ label, value, helper, icon: Icon, tone = "", loading }) {
  return (
    <article className={`stat-card ${tone}`}>
      <div className="stat-head">
        <span>{label}</span>
        <Icon size={18} />
      </div>
      {loading ? <span className="skeleton-line wide" /> : <strong>{value}</strong>}
      <p>{helper}</p>
    </article>
  );
}

function DetailItem({ label, value }) {
  const resolved = value || "Unavailable";
  return (
    <div className={resolved === "Unavailable" ? "detail-item muted" : "detail-item"}>
      <span>{label}</span>
      <strong>{resolved}</strong>
    </div>
  );
}

function AdvancedChart({ points, currency, range, onRangeChange, technicals }) {
  const cleanPoints = (points || []).filter((point) => typeof point.value === "number");
  if (cleanPoints.length < 2) {
    return (
      <div className="empty-chart">
        <AlertTriangle size={18} />
        <span>Chart data is unavailable from public feeds right now. The quote panel remains live when the delayed feed responds.</span>
      </div>
    );
  }

  const rangeOptions = [
    ["1M", 24],
    ["3M", 72],
    ["6M", 145],
    ["1Y", 270],
  ];
  const lookback = rangeOptions.find(([label]) => label === range)?.[1] || 145;
  const visiblePoints = cleanPoints.slice(-Math.min(lookback, cleanPoints.length));
  const width = 920;
  const height = 360;
  const priceHeight = 250;
  const volumeTop = 275;
  const values = visiblePoints.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const spread = max - min || 1;
  const volumes = visiblePoints.map((point) => point.volume || 0);
  const maxVolume = Math.max(...volumes, 1);
  const xFor = (index) => (index / (visiblePoints.length - 1)) * width;
  const yFor = (value) => priceHeight - ((value - min) / spread) * (priceHeight - 42) + 16;
  const path = visiblePoints
    .map((point, index) => {
      const x = xFor(index);
      const y = yFor(point.value);
      return `${index === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
  const areaPath = `${path} L ${width} ${priceHeight + 18} L 0 ${priceHeight + 18} Z`;
  const ma20Path = visiblePoints
    .map((point, index) => {
      if (typeof point.ma20 !== "number") return null;
      return `${index === 0 ? "M" : "L"} ${xFor(index).toFixed(2)} ${yFor(point.ma20).toFixed(2)}`;
    })
    .filter(Boolean)
    .join(" ");
  const ma50Path = visiblePoints
    .map((point, index) => {
      if (typeof point.ma50 !== "number") return null;
      return `${index === 0 ? "M" : "L"} ${xFor(index).toFixed(2)} ${yFor(point.ma50).toFixed(2)}`;
    })
    .filter(Boolean)
    .join(" ");
  const start = visiblePoints[0].value;
  const end = visiblePoints.at(-1).value;
  const rangeReturn = start ? ((end - start) / start) * 100 : null;

  return (
    <div className="chart-wrap advanced">
      <div className="chart-toolbar">
        <div>
          <strong>{formatCurrency(end, currency)}</strong>
          <span>{formatPercent(rangeReturn)} over {range}</span>
        </div>
        <div className="range-tabs" aria-label="Chart range">
          {rangeOptions.map(([label]) => (
            <button key={label} type="button" className={range === label ? "active" : ""} onClick={() => onRangeChange(label)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Ticker price chart">
        <defs>
          <linearGradient id="chartLine" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0%" stopColor="#6be4ff" />
            <stop offset="55%" stopColor="#67f7be" />
            <stop offset="100%" stopColor="#d18bff" />
          </linearGradient>
          <linearGradient id="chartArea" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#67f7be" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#67f7be" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 1, 2, 3].map((line) => (
          <line key={line} x1="0" x2={width} y1={42 + line * 58} y2={42 + line * 58} className="grid-line" />
        ))}
        {visiblePoints.map((point, index) => {
          const barWidth = Math.max(2, width / visiblePoints.length - 3);
          const barHeight = ((point.volume || 0) / maxVolume) * 62;
          return (
            <rect
              key={`${point.date}-volume`}
              x={xFor(index) - barWidth / 2}
              y={volumeTop + 68 - barHeight}
              width={barWidth}
              height={barHeight}
              rx="2"
              className="volume-bar"
            />
          );
        })}
        <path d={areaPath} className="chart-area" />
        <path d={path} fill="none" stroke="url(#chartLine)" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
        {ma50Path && <path d={ma50Path} className="ma-line ma50" />}
        {ma20Path && <path d={ma20Path} className="ma-line ma20" />}
        <circle cx={width} cy={yFor(end)} r="7" className="latest-dot" />
      </svg>
      <div className="chart-meta">
        <span>Low {formatCurrency(min, currency)}</span>
        <span>High {formatCurrency(max, currency)}</span>
        <span>20D MA {formatCurrency(technicals?.ma20, currency)}</span>
        <span>Volatility {technicals?.volatility ? formatPercent(technicals.volatility * 100) : "Unavailable"}</span>
      </div>
    </div>
  );
}

function NewsPanel({ news, loading, error, quote }) {
  const items = news?.results || [];
  if (loading && !items.length) {
    return (
      <div className="news-grid">
        {[0, 1, 2].map((item) => (
          <article className="news-card loading" key={item}>
            <span className="skeleton-line wide" />
            <span className="skeleton-line" />
            <span className="skeleton-line wide short" />
          </article>
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="empty-state">
        <AlertTriangle size={18} />
        <span>{error}</span>
      </div>
    );
  }

  if (!items.length) {
    return (
      <div className="empty-state">
        <Newspaper size={18} />
        <span>{quote ? `No public news results loaded for ${quote.ticker}.` : "Run a ticker search to load market news."}</span>
      </div>
    );
  }

  return (
    <div className="news-stack">
      <div className="news-grid">
        {items.slice(0, 6).map((item, index) => (
          <a className="news-card" href={item.url} target="_blank" rel="noreferrer" key={`${item.url}-${index}`}>
            <div className="news-meta">
              <span>{displayHost(item.url)}</span>
              {item.publishedDate && <span>{item.publishedDate}</span>}
            </div>
            <strong>{item.title}</strong>
            {item.snippet && <p>{item.snippet}</p>}
            <span className="news-link">
              Open source <ExternalLink size={13} />
            </span>
          </a>
        ))}
      </div>
      <p className="source-note compact">{news.message || "News loaded through public web search."}</p>
    </div>
  );
}

function FundamentalsPanel({ quote, loading }) {
  if (loading) return <BriefSkeleton />;
  const technicals = quote?.technicals || {};
  const items = [
    ["Market cap", formatCurrencyCompact(quote?.marketCap, quote?.currency)],
    ["Trailing P/E", formatRatio(quote?.peRatio, "x")],
    ["EPS TTM", formatCurrency(quote?.epsTtm, quote?.currency)],
    ["Beta vs SPY", formatRatio(quote?.beta)],
    ["Dividend yield", quote?.dividendYield ? formatPercent(quote.dividendYield * 100) : "Unavailable"],
    ["1Y return", technicals.oneYearReturn ? formatPercent(technicals.oneYearReturn * 100) : "Unavailable"],
    ["Avg. volume", formatNumber(technicals.averageVolume)],
    ["Net margin", quote?.financials?.netMargin ? formatPercent(quote.financials.netMargin * 100) : "Unavailable"],
  ];
  return (
    <div className="fundamental-grid">
      {items.map(([label, value]) => (
        <DetailItem key={label} label={label} value={value} />
      ))}
    </div>
  );
}

function AnalystLens({ view, loading }) {
  if (loading) return <BriefSkeleton />;
  if (!view) {
    return <div className="empty-state"><Target size={18} /><span>Run a ticker search to load the rating view.</span></div>;
  }
  const score = Math.max(0, Math.min(100, Number(view.score) || 0));
  const breakdown = view.scoreBreakdown?.length ? view.scoreBreakdown : view.factors || [];
  return (
    <div className="analyst-lens-body">
      <div className="rating-score">
        <div>
          <span className="rating-label">Market Desk rating</span>
          <strong>{view.grade || view.stance}</strong>
          <p>{view.signal || view.stance}</p>
        </div>
        <div className="score-badge">
          <span>{score}</span>
          <small>/100</small>
        </div>
      </div>
      <div className="score-track" aria-label={`Rating score ${score} out of 100`}>
        <span style={{ width: `${score}%` }} />
      </div>
      {view.thesis?.length > 0 && (
        <div className="rating-thesis">
          {view.thesis.map((item) => (
            <p key={item}>{item}</p>
          ))}
        </div>
      )}
      <p>{view.method}</p>
      <div className="factor-list expanded">
        {breakdown.map((factor) => (
          <article key={`${factor.label}-${factor.detail}`} className={`factor ${factor.status}`}>
            <div className="factor-topline">
              <span>{factor.label}</span>
              <strong>{formatDelta(factor.scoreDelta)}</strong>
            </div>
            {factor.evidence && <small>{factor.evidence}</small>}
            <p>{factor.detail}</p>
          </article>
        ))}
      </div>
      <p className="source-note compact">{view.consensusStatus}</p>
    </div>
  );
}

function BuySellSignals({ signals, loading }) {
  if (loading) return <BriefSkeleton />;
  if (!signals) {
    return <div className="empty-state"><Gauge size={18} /><span>Run a ticker search to load buy and sell signals.</span></div>;
  }
  const items = signals.signals || [];
  return (
    <div className="signal-stack-body">
      <div className={`signal-summary ${String(signals.bias || "mixed").toLowerCase().replace(/[^a-z]+/g, "-")}`}>
        <div>
          <span>Signal bias</span>
          <strong>{signals.bias || "Mixed"}</strong>
          <p>{signals.summary}</p>
        </div>
        <div className="signal-score">
          <span>{formatDelta(signals.scoreDelta)}</span>
          <small>rating pts</small>
        </div>
      </div>
      <div className="signal-counts" aria-label="Buy and sell signal counts">
        <span><b>{signals.buyCount || 0}</b> Buy</span>
        <span><b>{signals.sellCount || 0}</b> Sell</span>
        <span><b>{signals.neutralCount || 0}</b> Mixed</span>
      </div>
      {items.length ? (
        <div className="market-signal-grid">
          {items.map((item) => (
            <article key={`${item.label}-${item.evidence}`} className={`market-signal ${item.type || "neutral"}`}>
              <div className="market-signal-topline">
                <span>{item.label}</span>
                <strong>{formatDelta(item.scoreDelta)}</strong>
              </div>
              <div className="signal-tags">
                <small>{item.type || "mixed"}</small>
                <small>{item.strength || "standard"}</small>
              </div>
              {item.evidence && <b>{item.evidence}</b>}
              <p>{item.detail}</p>
            </article>
          ))}
        </div>
      ) : (
        <div className="empty-state"><Gauge size={18} /><span>No popular buy/sell signal crossed a threshold with the available data.</span></div>
      )}
      <p className="source-note compact">{signals.method}</p>
    </div>
  );
}

function FinancialStatements({ financials, currency, loading }) {
  if (loading) return <BriefSkeleton />;
  const hasRows = Boolean(
    financials &&
      [financials.balanceSheet, financials.incomeStatement, financials.cashFlow].some((section) =>
        section?.some((item) => typeof item.value === "number")
      )
  );
  if (!hasRows) {
    return <div className="empty-state"><FileText size={18} /><span>SEC statement data is unavailable for this ticker.</span></div>;
  }
  return (
    <div className="statement-grid">
      <StatementColumn title="Balance sheet" items={financials.balanceSheet} currency={currency} />
      <StatementColumn title="Income statement" items={financials.incomeStatement} currency={currency} />
      <StatementColumn title="Cash flow" items={financials.cashFlow} currency={currency} />
    </div>
  );
}

function statementMeta(item) {
  const parts = [];
  if (item.form) parts.push(item.form);
  if (item.fiscalYear) parts.push(`FY ${item.fiscalYear}`);
  if (item.periodEnd) parts.push(`ended ${formatDate(item.periodEnd)}`);
  if (item.sourceTag?.startsWith("derived:")) parts.push("derived from SEC fields");
  return parts.join(" / ") || "Period unavailable";
}

function StatementColumn({ title, items = [], currency }) {
  const rows = items.filter((item) => typeof item.value === "number");
  return (
    <article className="statement-column">
      <h3>{title}</h3>
      {rows.length > 0 ? (
        rows.map((item) => (
          <div className={`statement-row ${item.sourceTag?.startsWith("derived:") ? "derived" : ""}`} key={`${item.label}-${item.periodEnd || "na"}`}>
            <span>{item.label}</span>
            <strong>{formatCurrencyCompact(item.value, currency)}</strong>
            <small>{statementMeta(item)}</small>
          </div>
        ))
      ) : (
        <div className="statement-empty">No clean SEC rows loaded for this statement.</div>
      )}
    </article>
  );
}

function SourceIntelligence({ quote, brief, news, loading, onSelectTicker }) {
  if (loading) return <BriefSkeleton />;
  if (!quote) {
    return <div className="empty-state"><FileText size={18} /><span>Search a ticker to load filings, comparable context, and watch items.</span></div>;
  }
  const filings = quote.secFilings || [];
  const peers = quote.peerContext?.peers || [];
  const watchItems = [
    ...(brief?.watchNext || []),
    ...(news?.results?.slice(0, 2).map((item) => `News watch: ${item.title}`) || []),
  ].slice(0, 5);

  return (
    <div className="source-intel-grid">
      <article className="source-intel-column">
        <div className="source-intel-head">
          <h3>SEC citation trail</h3>
          {quote.secCompanyUrl && <a href={quote.secCompanyUrl} target="_blank" rel="noreferrer">Company page <ExternalLink size={13} /></a>}
        </div>
        {filings.length ? (
          filings.slice(0, 5).map((filing) => (
            <a className="filing-row" href={filing.url || quote.secCompanyUrl} target="_blank" rel="noreferrer" key={`${filing.form}-${filing.filingDate}-${filing.url}`}>
              <span>{filing.form}</span>
              <strong>{filing.description || filing.form}</strong>
              <small>Filed {formatDate(filing.filingDate)}{filing.reportDate ? ` / report ${formatDate(filing.reportDate)}` : ""}</small>
            </a>
          ))
        ) : (
          <p className="source-intel-empty">No recent SEC filing rows loaded for this ticker.</p>
        )}
      </article>

      <article className="source-intel-column">
        <h3>Comparable watchlist</h3>
        {peers.length ? (
          peers.map((peer) => (
            <button className="peer-row" type="button" key={peer.ticker} onClick={() => onSelectTicker?.(peer.ticker)}>
              <span>{peer.ticker}</span>
              <strong>{peer.name}</strong>
              <small>{peer.industry}</small>
            </button>
          ))
        ) : (
          <p className="source-intel-empty">No clean no-key comparable set is available yet.</p>
        )}
        <p className="source-note compact">{quote.peerContext?.method}</p>
      </article>

      <article className="source-intel-column">
        <h3>Earnings and watchlist</h3>
        {watchItems.length ? (
          <ul className="watch-items">
            {watchItems.map((item) => <li key={item}>{item}</li>)}
          </ul>
        ) : (
          <p className="source-intel-empty">Watchlist will populate after filings, statement data, or news are available.</p>
        )}
        <div className="earnings-note">
          <strong>Earnings date</strong>
          <span>No-key public feeds do not provide reliable future earnings dates here; Market Desk flags this honestly instead of faking consensus.</span>
        </div>
      </article>
    </div>
  );
}

function ResearchBrief({ brief }) {
  if (!brief) {
    return (
      <div className="empty-state">
        <Search size={18} />
        <span>Search a ticker to generate a research brief.</span>
      </div>
    );
  }

  return (
    <div className="research-body">
      <p className="summary">{brief.summary}</p>
      <EvidenceStrip items={brief.evidence} />
      {brief.ratingRationale && <p className="rating-rationale">{brief.ratingRationale}</p>}
      <DriverGrid items={brief.ratingDrivers} />
      <div className="brief-callout">
        <Gauge size={18} />
        <div>
          <strong>{brief.riskLabel} risk profile</strong>
          <span>{brief.riskScore}/100 score - {brief.confidenceLabel}</span>
        </div>
      </div>
      <section>
        <h3>Business overview</h3>
        <p>{brief.businessOverview}</p>
      </section>
      <section className="watch-list">
        <h3>What to watch next</h3>
        <ul>
          {brief.watchNext?.map((item) => <li key={item}>{item}</li>)}
        </ul>
      </section>
      <p className="disclaimer">{brief.disclaimer}</p>
    </div>
  );
}

function DriverGrid({ items }) {
  if (!items?.length) return null;
  return (
    <div className="driver-grid">
      {items.slice(0, 5).map((item) => (
        <article className={`driver-card ${item.tone || "neutral"}`} key={`${item.label}-${item.detail}`}>
          <span>{item.label}</span>
          <p>{item.detail}</p>
        </article>
      ))}
    </div>
  );
}

function EvidenceStrip({ items }) {
  if (!items?.length) return null;
  return (
    <div className="evidence-strip">
      {items.slice(0, 4).map((item) => (
        <div className={`evidence-chip ${item.tone || "neutral"}`} key={`${item.label}-${item.value}`}>
          <span>{item.label}</span>
          <strong>{item.value}</strong>
        </div>
      ))}
    </div>
  );
}

function CaseColumn({ title, items, tone, icon: Icon, loading }) {
  return (
    <article className={`case-card ${tone}`}>
      <div className="case-head">
        <Icon size={19} />
        <h2>{title}</h2>
      </div>
      {loading ? (
        <BriefSkeleton compact />
      ) : (
        <ul>
          {(items || ["Run a ticker search to populate this side of the brief."]).map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </article>
  );
}

function StockChat({ quote, messages, value, onChange, onSubmit, loading, error }) {
  return (
    <div className="stock-chat">
      <div className="chat-context">
        <Layers size={17} />
        <span>
          {quote
            ? `Context loaded for ${quote.companyName || quote.ticker}: snapshot, filings, chart metrics, rating lens, research brief, and on-demand web search.`
            : "Load a ticker to activate contextual chat."}
        </span>
      </div>
      <div className="chat-log" aria-live="polite">
        {(messages || []).map((message, index) => (
          <article className={`chat-bubble ${message.role}`} key={`${message.role}-${index}-${message.content.slice(0, 16)}`}>
            <p>{message.content}</p>
            {message.status && (
              <small>
                {statusText(message.status.status)} via {message.status.model}
                {message.webSearch?.used ? ` - web context: ${message.webSearch.results?.length || 0} source(s)` : ""}
              </small>
            )}
            {message.webSearch?.used && (
              <div className="chat-sources">
                <span>Search context</span>
                {(message.webSearch.results || []).slice(0, 4).map((result, sourceIndex) => (
                  <a href={result.url} target="_blank" rel="noreferrer" key={`${result.url}-${sourceIndex}`}>
                    [{sourceIndex + 1}] {result.title || displayHost(result.url)}
                    <ExternalLink size={12} />
                  </a>
                ))}
              </div>
            )}
          </article>
        ))}
        {loading && (
          <article className="chat-bubble assistant">
            <span className="skeleton-line wide" />
            <span className="skeleton-line wide short" />
          </article>
        )}
      </div>
      {error && <p className="chat-error">{error}</p>}
      <form className="chat-form" onSubmit={onSubmit}>
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={quote ? `Ask about ${quote.ticker}'s valuation, risks, or filings...` : "Load a ticker first"}
          disabled={!quote || loading}
          maxLength={700}
        />
        <button type="submit" disabled={!quote || !value.trim() || loading}>
          {loading ? <Loader2 size={18} className="spin" /> : <Send size={18} />}
          Ask
        </button>
      </form>
    </div>
  );
}

function SkeletonBlock() {
  return (
    <div className="skeleton-block">
      <span />
      <span />
      <span />
    </div>
  );
}

function BriefSkeleton({ compact = false }) {
  return (
    <div className={compact ? "brief-skeleton compact" : "brief-skeleton"}>
      <span />
      <span />
      <span />
      {!compact && <span />}
    </div>
  );
}

export default App;
