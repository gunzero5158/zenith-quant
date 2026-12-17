const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

export const ANALYSIS_CACHE_VERSION = 10;
export const ACTIVE_MARKET_ANALYSIS_MAX_AGE_MS = 10 * 60 * 1000;
export const MARKET_DATA_CACHE_MAX_RETENTION_MS = 4 * 24 * 60 * 60 * 1000;

interface MarketSessionDefinition {
  timeZone: string;
  sessions: ReadonlyArray<readonly [startMinute: number, endMinute: number]>;
}

export interface MarketDateParts {
  dateKey: string;
  weekday: string;
  minuteOfDay: number;
}

const MARKET_SESSIONS = {
  cn: {
    timeZone: "Asia/Shanghai",
    sessions: [[9 * 60 + 30, 11 * 60 + 30], [13 * 60, 15 * 60]],
  },
  hk: {
    timeZone: "Asia/Hong_Kong",
    sessions: [[9 * 60 + 30, 12 * 60], [13 * 60, 16 * 60 + 10]],
  },
  jp: {
    timeZone: "Asia/Tokyo",
    sessions: [[9 * 60, 11 * 60 + 30], [12 * 60 + 30, 15 * 60 + 30]],
  },
  us: {
    timeZone: "America/New_York",
    sessions: [[9 * 60 + 30, 16 * 60]],
  },
} as const satisfies Record<string, MarketSessionDefinition>;

const marketDateFormatters = new Map<string, Intl.DateTimeFormat>();

// Annual exchange notices: SSE, HKEX CT/075/25, JPX and NYSE. Unknown years use weekdays.
const closures = new Map<MarketSessionDefinition, Set<string>>([
  [MARKET_SESSIONS.cn, new Set("0101 0102 0216 0217 0218 0219 0220 0223 0406 0501 0504 0505 0619 0925 1001 1002 1005 1006 1007".split(" "))],
  [MARKET_SESSIONS.hk, new Set("0101 0217 0218 0219 0403 0406 0407 0501 0525 0619 0701 1001 1019 1225".split(" "))],
  [MARKET_SESSIONS.jp, new Set("0101 0102 0112 0211 0223 0320 0429 0504 0505 0506 0720 0811 0921 0922 0923 1012 1103 1123 1231".split(" "))],
  [MARKET_SESSIONS.us, new Set("0101 0119 0216 0403 0525 0619 0703 0907 1126 1225".split(" "))],
]);

function sessionsOn(market: MarketSessionDefinition, date: string): MarketSessionDefinition["sessions"] {
  const day = new Date(date + "T00:00:00Z").getUTCDay();
  if (day === 0 || day === 6 || date.endsWith("-01-01")) return [];
  if (!date.startsWith("2026-")) return market.sessions;
  const md = date.slice(5).replace("-", "");
  if (closures.get(market)?.has(md)) return [];
  if (market === MARKET_SESSIONS.hk && ["0216", "1224", "1231"].includes(md)) return [[570, 730]];
  if (market === MARKET_SESSIONS.us && ["1127", "1224"].includes(md)) return [[570, 780]];
  return market.sessions;
}

function getMarketSession(symbol: string): MarketSessionDefinition {
  const clean = symbol.trim().toUpperCase();
  if (isAShareSymbol(clean)) return MARKET_SESSIONS.cn;
  if (/^(?:HK\d{4,5}|\d{4,5}\.HK)$/.test(clean)) return MARKET_SESSIONS.hk;
  if (/^(?:\d{3}[0-9A-Z]\.T|\d{3}[A-Z])$/.test(clean)) return MARKET_SESSIONS.jp;
  return MARKET_SESSIONS.us;
}

export function getMarketDateParts(symbol: string, timestamp: number): MarketDateParts | null {
  if (!Number.isFinite(timestamp)) return null;

  const { timeZone } = getMarketSession(symbol);
  let formatter = marketDateFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    marketDateFormatters.set(timeZone, formatter);
  }

  const parts = Object.fromEntries(
    formatter.formatToParts(new Date(timestamp)).map((part) => [part.type, part.value])
  );
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;

  return {
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday,
    minuteOfDay: hour * 60 + minute,
  };
}

export function getMarketCloseMinute(symbol: string, date?: string): number {
  const market = getMarketSession(symbol);
  const sessions = date ? sessionsOn(market, date) : market.sessions;
  return sessions.reduce((latest, [, endMinute]) => Math.max(latest, endMinute), 0);
}

export function hasLaterSessionThisWeek(symbol: string, date: string): boolean {
  const cursor = new Date(date + "T00:00:00Z");
  while (cursor.getUTCDay() >= 1 && cursor.getUTCDay() < 5) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    if (getMarketCloseMinute(symbol, cursor.toISOString().slice(0, 10)) > 0) return true;
  }
  return false;
}

export function isMarketTrading(symbol: string, timestamp = Date.now()): boolean {
  const market = getMarketSession(symbol);
  const parts = getMarketDateParts(symbol, timestamp);
  if (!parts || parts.weekday === "Sat" || parts.weekday === "Sun") return false;

  return sessionsOn(market, parts.dateKey).some(([startMinute, endMinute]) => (
    parts.minuteOfDay >= startMinute && parts.minuteOfDay < endMinute
  ));
}

export function isSameMarketDate(
  symbol: string,
  leftTimestamp: number,
  rightTimestamp: number
): boolean {
  const left = getMarketDateParts(symbol, leftTimestamp);
  const right = getMarketDateParts(symbol, rightTimestamp);
  return Boolean(left && right && left.dateKey === right.dateKey);
}

export function isAnalysisCacheReusableByTime(
  symbol: string,
  cacheTimestamp: number,
  nowTimestamp = Date.now()
): boolean {
  return isMarketDataCacheReusable(symbol, cacheTimestamp, nowTimestamp);
}

export function isMarketDataCacheReusable(
  symbol: string,
  cacheTimestamp: number,
  nowTimestamp = Date.now()
): boolean {
  if (!Number.isFinite(cacheTimestamp) || !Number.isFinite(nowTimestamp)) return false;
  if (cacheTimestamp > nowTimestamp) return false;

  const age = nowTimestamp - cacheTimestamp;
  if (age > MARKET_DATA_CACHE_MAX_RETENTION_MS) return false;

  const market = getMarketSession(symbol);
  const cached = getMarketDateParts(symbol, cacheTimestamp);
  const now = getMarketDateParts(symbol, nowTimestamp);
  if (!cached || !now) return false;

  const sameDate = cached.dateKey === now.dateKey;
  const sessions = sessionsOn(market, now.dateKey);
  const activeSession = sessions.find(([startMinute, endMinute]) => (
    now.minuteOfDay >= startMinute && now.minuteOfDay < endMinute
  ));
  if (activeSession && now.weekday !== "Sat" && now.weekday !== "Sun") {
    return sameDate
      && cached.minuteOfDay >= activeSession[0]
      && age <= ACTIVE_MARKET_ANALYSIS_MAX_AGE_MS;
  }

  const completedSessionEnds = sessions
    .map(([, endMinute]) => endMinute)
    .filter((endMinute) => endMinute <= now.minuteOfDay);
  if (completedSessionEnds.length > 0) {
    if (!sameDate) return false;
    const latestSessionEnd = Math.max(...completedSessionEnds);
    return cached.minuteOfDay >= latestSessionEnd;
  }

  // Compare exchange-local calendar dates, including weekends across DST changes.
  const previous = new Date(now.dateKey + "T00:00:00Z");
  let previousSessions;
  do {
    previous.setUTCDate(previous.getUTCDate() - 1);
    previousSessions = sessionsOn(market, previous.toISOString().slice(0, 10));
  } while (!previousSessions.length);
  const marketClose = previousSessions[previousSessions.length - 1][1];
  const closeDate = previous.toISOString().slice(0, 10);
  return cached.dateKey > closeDate ||
    (cached.dateKey === closeDate && cached.minuteOfDay >= marketClose);
}

export function isAnalysisCacheLanguageCompatible(
  cachedLanguage: string | undefined,
  requestedLanguage: string
): boolean {
  return typeof cachedLanguage === "string" && cachedLanguage === requestedLanguage;
}

export function isAnalysisCacheCompatible(
  cachedVersion: number | undefined,
  cachedLanguage: string | undefined,
  requestedLanguage: string
): boolean {
  return cachedVersion === ANALYSIS_CACHE_VERSION
    && isAnalysisCacheLanguageCompatible(cachedLanguage, requestedLanguage);
}

export interface AnalysisQuoteSnapshot {
  price: number;
  change: number;
}

export interface AShareAnalysisCacheCandidate {
  symbol: string;
  cacheTimestamp: number;
  nowTimestamp: number;
  cachedQuote: AnalysisQuoteSnapshot;
  latestQuote: AnalysisQuoteSnapshot;
}

interface BeijingDateParts {
  year: number;
  month: number;
  date: number;
  day: number;
  minuteOfDay: number;
}

export function isAShareSymbol(symbol: string): boolean {
  const clean = symbol.trim().toUpperCase();
  return (
    /^(?:SH|SZ|BJ)\d{6}$/.test(clean) ||
    /^\d{6}(?:\.(?:SS|SH|SZ|BJ))?$/.test(clean)
  );
}

export function isAShareAnalysisCacheReusable({
  symbol,
  cacheTimestamp,
  nowTimestamp,
  cachedQuote,
  latestQuote,
}: AShareAnalysisCacheCandidate): boolean {
  if (!isAShareSymbol(symbol)) return false;
  if (!Number.isFinite(cacheTimestamp) || !Number.isFinite(nowTimestamp)) return false;
  if (cacheTimestamp > nowTimestamp) return false;
  if (!quotesMatchAtDisplayPrecision(cachedQuote, latestQuote)) return false;

  const cacheTime = getBeijingDateParts(cacheTimestamp);
  const now = getBeijingDateParts(nowTimestamp);
  if (!isSameBeijingDate(cacheTime, now)) return false;

  if (now.day === 0 || now.day === 6) return true;

  const morningOpen = 9 * 60 + 30;
  const morningClose = 11 * 60 + 30;
  const afternoonOpen = 13 * 60;
  const marketClose = 15 * 60;

  const isTrading = (
    (now.minuteOfDay >= morningOpen && now.minuteOfDay < morningClose) ||
    (now.minuteOfDay >= afternoonOpen && now.minuteOfDay < marketClose)
  );
  if (isTrading) return false;

  if (now.minuteOfDay >= marketClose) {
    return cacheTimestamp >= getBeijingBoundaryTimestamp(now, marketClose);
  }

  if (now.minuteOfDay >= morningClose) {
    return cacheTimestamp >= getBeijingBoundaryTimestamp(now, morningClose);
  }

  return true;
}

function quotesMatchAtDisplayPrecision(
  cachedQuote: AnalysisQuoteSnapshot,
  latestQuote: AnalysisQuoteSnapshot
): boolean {
  const values = [
    cachedQuote.price,
    cachedQuote.change,
    latestQuote.price,
    latestQuote.change,
  ];
  if (!values.every(Number.isFinite)) return false;

  return (
    cachedQuote.price.toFixed(2) === latestQuote.price.toFixed(2) &&
    cachedQuote.change.toFixed(2) === latestQuote.change.toFixed(2)
  );
}

function getBeijingDateParts(timestamp: number): BeijingDateParts {
  const shifted = new Date(timestamp + BEIJING_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    date: shifted.getUTCDate(),
    day: shifted.getUTCDay(),
    minuteOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
  };
}

function isSameBeijingDate(left: BeijingDateParts, right: BeijingDateParts): boolean {
  return left.year === right.year && left.month === right.month && left.date === right.date;
}

function getBeijingBoundaryTimestamp(date: BeijingDateParts, minuteOfDay: number): number {
  const hour = Math.floor(minuteOfDay / 60);
  const minute = minuteOfDay % 60;
  return Date.UTC(date.year, date.month, date.date, hour, minute) - BEIJING_OFFSET_MS;
}
