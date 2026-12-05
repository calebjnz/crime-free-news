// Crime-free News: RNZ and free NZ Herald headlines with crime stories filtered out.
// Zero dependencies. Run with:  node server.js   then open http://localhost:3000
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = process.env.PORT || 3000;
const CACHE_MS = 10 * 60 * 1000; // refetch RNZ at most every 10 minutes

const FEEDS = [
  ...[
    'national', 'world', 'political', 'business', 'country', 'sport',
    'te-manu-korihi', 'health', 'environment', 'media-technology', 'in-depth',
  ].map((f) => `https://www.rnz.co.nz/rss/${f}.xml`),
  ...[
    'curated/78', 'section/nz', 'section/world', 'section/business', 'section/sport',
    'section/entertainment', 'section/lifestyle', 'section/travel', 'section/technology',
    'section/kahu', 'section/the-country', 'section/politics',
  ].map((f) => `https://www.nzherald.co.nz/arc/outboundfeeds/rss/${f}/?outputType=xml`),
];

// Herald regional papers live under their own path; show them as "regional".
const HERALD_REGIONAL = /^(northern-advocate|bay-of-plenty-times|rotorua-daily-post|hawkes-bay-today|whanganui-chronicle|the-northland-age|waikato-news|hauraki-coromandel-post|wairarapa-times-age|manawatu-guardian|kapiti-news|stratford-press)$/;

const SOURCES = {
  'www.rnz.co.nz': { name: 'RNZ', section: /^\/news\/([^/]+)\// },
  'www.nzherald.co.nz': {
    name: 'Herald', section: /^\/([^/]+)\//,
    map: (s) => (HERALD_REGIONAL.test(s) ? 'regional' : s),
    checkPaywall: true,
  },
};

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';

// Herald marks premium (paywalled) articles in the page's structured data with
// "isAccessibleForFree":"False". The RSS feed doesn't say, so we check each article
// page once and remember the answer.
const paywallCache = new Map();
async function isPaywalled(link) {
  if (paywallCache.has(link)) return paywallCache.get(link);
  try {
    const r = await fetch(link, { headers: { 'User-Agent': BROWSER_UA } });
    if (!r.ok) return true; // can't confirm it's free, so leave it out (not cached; retry later)
    const paid = /"isAccessibleForFree"\s*:\s*"?false/i.test(await r.text());
    paywallCache.set(link, paid);
    return paid;
  } catch {
    return true;
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (i < items.length) { const n = i++; out[n] = await fn(items[n]); }
  }));
  return out;
}

// Any story in these RNZ sections is hidden outright.
const BLOCKED_SECTIONS = ['crime-and-justice', 'crime', 'justice'];

// Headlines/summaries mentioning any of these are hidden. Matched as whole words
// (case-insensitive); a trailing * means "any ending" (e.g. stab* = stab, stabbed, stabbing).
const CRIME_WORDS = [
  'murder*', 'homicide*', 'manslaughter', 'kill*', 'slay*', 'stab*', 'shooting*', 'shot dead',
  'gunman', 'gunmen', 'gunfire', 'firearm*', 'assault*', 'rape*', 'raping', 'rapist*',
  'sexual offending', 'sex offender*', 'indecent*', 'abuse*', 'abusing', 'robbery', 'robberies', 'robbed',
  'burglar*', 'ram raid*', 'ram-raid*', 'theft*', 'stolen', 'steal*', 'thief', 'thieves',
  'arrest*', 'charged', 'charges', 'court*', 'sentenc*', 'jail*', 'prison*', 'inmate*',
  'convict*', 'guilty', 'trial', 'jury', 'juror*', 'accused', 'alleged*', 'offender*',
  'offending', 'police', 'cop', 'cops', 'detective*', 'crime*', 'criminal*', 'gang', 'gangs',
  'mongrel mob', 'head hunters', 'drug dealer*', 'meth', 'methamphetamine', 'cocaine',
  'smuggl*', 'fraud*', 'scam*', 'launder*', 'kidnap*', 'abduct*', 'hostage*', 'terror*',
  'violence', 'violent', 'attack*', 'victim*', 'bail', 'parole', 'prosecut*', 'judge',
  'corrections', 'armed', 'weapon*', 'extort*', 'brawl*', 'riot*', 'tamper*', 'detain*',
  'illicit', 'incidents involving drugs', 'reoffend*',
];
const CRIME_RE = new RegExp(
  '\\b(?:' +
    CRIME_WORDS.map((w) =>
      w.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*$/, '\\w*').replace(/ /g, '[\\s-]+')
    ).join('|') +
    ')\\b',
  'i'
);

let cache = { time: 0, data: null };

function decode(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .trim();
}

function tag(item, name) {
  const m = item.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1]) : '';
}

// Handles both RSS (<item>, used by RNZ) and Atom (<entry>, used by Stuff).
function parseFeed(xml) {
  return [...xml.matchAll(/<(item|entry)>([\s\S]*?)<\/\1>/g)].map(([, kind, item]) => {
    const link = kind === 'entry'
      ? ((item.match(/<link[^>]*href="([^"]+)"/) || [])[1] || '').replace(/&amp;/g, '&')
      : tag(item, 'link');
    let url;
    try { url = new URL(link); } catch { return null; }
    const src = SOURCES[url.hostname];
    if (!src) return null;
    const when = new Date(tag(item, 'pubDate') || tag(item, 'published') || tag(item, 'updated'));
    return {
      title: tag(item, 'title'),
      description: tag(item, 'description') || tag(item, 'summary'),
      link,
      source: src.name,
      section: (src.map || ((s) => s))((url.pathname.match(src.section) || [])[1] || 'news'),
      date: isNaN(when) ? new Date(0).toISOString() : when.toISOString(),
    };
  }).filter((s) => s && s.title);
}

function isCrime(story) {
  if (BLOCKED_SECTIONS.some((b) => story.section.startsWith(b))) return true;
  return CRIME_RE.test(story.title) || CRIME_RE.test(story.description);
}

async function getStories() {
  if (cache.data && Date.now() - cache.time < CACHE_MS) return cache.data;
  const results = await Promise.allSettled(
    FEEDS.map((url) =>
      fetch(url, { headers: { 'User-Agent': 'CrimeFreeNews/1.0' } }).then((r) => {
        if (!r.ok) throw new Error(`${url}: ${r.status}`);
        return r.text();
      })
    )
  );
  const seen = new Map();
  for (const r of results) {
    if (r.status !== 'fulfilled') { console.warn(r.reason.message); continue; }
    for (const s of parseFeed(r.value)) if (!seen.has(s.link)) seen.set(s.link, s);
  }
  if (!seen.size && cache.data) return cache.data; // RNZ unreachable: keep old copy
  // Some feeds include years-old evergreen pieces; keep the last 30 days only.
  const cutoff = new Date(Date.now() - 30 * 864e5).toISOString();
  const all = [...seen.values()].filter((s) => s.date >= cutoff).sort((a, b) => b.date.localeCompare(a.date));
  const notCrime = all.filter((s) => !isCrime(s));
  // Only check paywalls on stories that survived the crime filter (fewer page fetches).
  const paid = await mapLimit(notCrime, 6, (s) =>
    SOURCES[new URL(s.link).hostname].checkPaywall ? isPaywalled(s.link) : false);
  const stories = notCrime.filter((_, i) => !paid[i]);
  cache = {
    time: Date.now(),
    data: {
      updated: new Date().toISOString(),
      hidden: all.length - notCrime.length,
      paywalled: notCrime.length - stories.length,
      stories,
    },
  };
  return cache.data;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  // Locally the data is built live; on GitHub Pages the same path is a file made by build.js.
  if (url.pathname === '/stories.json') {
    try {
      const data = await getStories();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    } catch (e) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }
  const files = { '/': 'index.html', '/manifest.json': 'manifest.json', '/icon.svg': 'icon.svg', '/apple-touch-icon.png': 'apple-touch-icon.png' };
  const types = { html: 'text/html; charset=utf-8', json: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png' };
  const file = files[url.pathname];
  if (!file) { res.writeHead(404); res.end('Not found'); return; }
  res.writeHead(200, { 'Content-Type': types[file.split('.').pop()] });
  fs.createReadStream(path.join(__dirname, 'public', file)).pipe(res);
});

module.exports = { FEEDS, parseFeed, isCrime, isPaywalled, getStories };
if (require.main === module) server.listen(PORT, '0.0.0.0', () => {
  console.log(`Crime-free News running:`);
  console.log(`  On this computer:  http://localhost:${PORT}`);
  for (const nets of Object.values(os.networkInterfaces()))
    for (const n of nets || [])
      if (n.family === 'IPv4' && !n.internal) console.log(`  On your phone (same Wi-Fi):  http://${n.address}:${PORT}`);
});
