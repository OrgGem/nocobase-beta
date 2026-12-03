// Runs inside an opaque-origin <iframe sandbox="allow-scripts">.
// No NocoBase cookies, tokens, storage or parent DOM are accessible here.
// All search and page requests execute directly from this browser sandbox over HTTPS CORS.

const endpoint = new URL(import.meta.url);
const assetUrl = (name) => {
  const url = new URL(endpoint);
  url.searchParams.set('name', name);
  return url.href;
};

const SAFE_TAGS = new Set([
  'article',
  'section',
  'div',
  'p',
  'span',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'pre',
  'code',
  'blockquote',
  'strong',
  'b',
  'em',
  'i',
  'u',
  'small',
  'sub',
  'sup',
  'br',
  'hr',
  'a',
  'button',
  'details',
  'summary',
  'img',
]);

const DROP_SUBTREE_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'canvas',
  'audio',
  'video',
  'head',
  'meta',
  'link',
  'base',
]);

const VIETNAMESE_CHAR_RE = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

function parseUntrustedHtml(rawHtml) {
  // Use inert DOMParser so inline style/aria-hidden attributes remain visible to sanitizeDomTree's
  // hidden-prompt-injection filter before clean allowlisted DOM nodes are constructed.
  return new DOMParser().parseFromString(String(rawHtml || ''), 'text/html');
}

function stripTagsToText(rawHtml) {
  if (!rawHtml) return '';
  const doc = parseUntrustedHtml(String(rawHtml));
  return (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
}

function isHiddenStyleAttr(styleText) {
  if (!styleText) return false;
  const normalized = styleText.toLowerCase().replace(/\s+/g, '');
  return (
    normalized.includes('display:none') ||
    normalized.includes('visibility:hidden') ||
    normalized.includes('opacity:0;') ||
    normalized.endsWith('opacity:0') ||
    normalized.includes('font-size:0')
  );
}

function resolveHttpsHref(raw, baseUrl) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const resolved = new URL(raw.trim(), baseUrl);
    if (resolved.protocol === 'https:' && !resolved.username && !resolved.password) {
      return resolved.href;
    }
  } catch {
    return null;
  }
  return null;
}

function sanitizeDomTree(sourceRoot, baseUrl, onLinkNavigate) {
  const fragment = document.createDocumentFragment();
  let nodeBudget = 3500;

  const visit = (node, targetParent) => {
    if (nodeBudget <= 0) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || '';
      if (text) {
        nodeBudget--;
        targetParent.appendChild(document.createTextNode(text));
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = /** @type {Element} */ (node);
    const tag = el.tagName.toLowerCase();
    if (DROP_SUBTREE_TAGS.has(tag)) return;
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return;
    if (isHiddenStyleAttr(el.getAttribute('style') || '')) return;

    nodeBudget--;
    if (!SAFE_TAGS.has(tag)) {
      for (const child of el.childNodes) visit(child, targetParent);
      return;
    }

    const clean = document.createElement(tag);
    const title = el.getAttribute('title');
    if (title) clean.setAttribute('title', title.slice(0, 200));

    if (tag === 'a') {
      const href = resolveHttpsHref(el.getAttribute('href'), baseUrl);
      if (href) {
        clean.setAttribute('href', href);
        clean.setAttribute('rel', 'noopener noreferrer');
        clean.addEventListener('click', (ev) => {
          ev.preventDefault();
          onLinkNavigate(href);
        });
      }
    } else if (tag === 'img') {
      const src = resolveHttpsHref(el.getAttribute('src'), baseUrl);
      if (!src) return;
      clean.setAttribute('src', src);
      clean.setAttribute('loading', 'lazy');
      clean.setAttribute('referrerpolicy', 'no-referrer');
      const alt = el.getAttribute('alt');
      if (alt) clean.setAttribute('alt', alt.slice(0, 200));
    } else if (tag === 'td' || tag === 'th') {
      const colspan = el.getAttribute('colspan');
      const rowspan = el.getAttribute('rowspan');
      if (colspan && /^\d{1,2}$/.test(colspan)) clean.setAttribute('colspan', colspan);
      if (rowspan && /^\d{1,2}$/.test(rowspan)) clean.setAttribute('rowspan', rowspan);
    }

    for (const child of el.childNodes) visit(child, clean);
    targetParent.appendChild(clean);
  };

  for (const child of sourceRoot.childNodes) visit(child, fragment);
  return fragment;
}

function reconstructOpenAlexAbstract(inverted) {
  if (!inverted || typeof inverted !== 'object') return '';
  const words = [];
  for (const [word, positions] of Object.entries(inverted)) {
    if (Array.isArray(positions)) {
      for (const pos of positions) {
        if (typeof pos === 'number' && pos >= 0 && pos < 500) words[pos] = word;
      }
    }
  }
  return words.filter(Boolean).join(' ').slice(0, 450);
}

async function fetchJsonSafe(url, timeoutMs, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json', ...headers },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function searchWikipedia(query, limit, timeoutMs) {
  const langs = VIETNAMESE_CHAR_RE.test(query) ? ['vi', 'en'] : ['en', 'vi'];
  const perLang = Math.max(3, Math.ceil(limit / 2));
  const settled = await Promise.allSettled(
    langs.map(async (lang) => {
      const api = new URL(`https://${lang}.wikipedia.org/w/api.php`);
      api.searchParams.set('action', 'query');
      api.searchParams.set('list', 'search');
      api.searchParams.set('srsearch', query);
      api.searchParams.set('srlimit', String(perLang));
      api.searchParams.set('format', 'json');
      api.searchParams.set('origin', '*');
      const data = await fetchJsonSafe(api.href, timeoutMs);
      const items = Array.isArray(data?.query?.search) ? data.query.search : [];
      return items.map((item) => ({
        title: String(item.title || ''),
        url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(String(item.title || '').replace(/ /g, '_'))}`,
        snippet: stripTagsToText(item.snippet || ''),
        source: `Wikipedia (${lang.toUpperCase()})`,
      }));
    }),
  );
  return settled.flatMap((entry) => (entry.status === 'fulfilled' ? entry.value : []));
}

async function searchDuckDuckGoInstant(query, limit, timeoutMs) {
  const api = new URL('https://api.duckduckgo.com/');
  api.searchParams.set('q', query);
  api.searchParams.set('format', 'json');
  api.searchParams.set('no_html', '1');
  api.searchParams.set('skip_disambig', '1');
  const data = await fetchJsonSafe(api.href, timeoutMs);
  const out = [];
  const directResults = Array.isArray(data?.Results) ? data.Results : [];
  for (const res of directResults) {
    const valid = resolveHttpsHref(res?.FirstURL, 'https://duckduckgo.com');
    if (valid) {
      out.push({
        title: `${String(data?.Heading || res?.Text || query)} — Official Site`,
        url: valid,
        snippet: String(data?.AbstractText || res?.Text || 'Official website').slice(0, 500),
        source: 'Official Site (DDG)',
        boost: 18,
      });
    }
  }
  if (data?.AbstractURL && data?.AbstractText) {
    const valid = resolveHttpsHref(data.AbstractURL, 'https://duckduckgo.com');
    if (valid) {
      out.push({
        title: String(data.Heading || query),
        url: valid,
        snippet: String(data.AbstractText).slice(0, 500),
        source: String(data.AbstractSource || 'DuckDuckGo Instant'),
        boost: 12,
      });
    }
  }
  const topics = Array.isArray(data?.RelatedTopics) ? data.RelatedTopics : [];
  for (const topic of topics) {
    if (out.length >= limit) break;
    const candidates = Array.isArray(topic?.Topics) ? topic.Topics : [topic];
    for (const entry of candidates) {
      if (out.length >= limit) break;
      const valid = resolveHttpsHref(entry?.FirstURL, 'https://duckduckgo.com');
      if (valid && entry?.Text) {
        const text = String(entry.Text);
        out.push({
          title: text.split(' - ')[0].slice(0, 140),
          url: valid,
          snippet: text.slice(0, 500),
          source: 'DuckDuckGo Instant',
        });
      }
    }
  }
  return out;
}

async function searchWikidata(query, limit, timeoutMs) {
  const lang = VIETNAMESE_CHAR_RE.test(query) ? 'vi' : 'en';
  const searchApi = new URL('https://www.wikidata.org/w/api.php');
  searchApi.searchParams.set('action', 'wbsearchentities');
  searchApi.searchParams.set('search', query);
  searchApi.searchParams.set('language', lang);
  searchApi.searchParams.set('limit', String(Math.min(limit, 5)));
  searchApi.searchParams.set('format', 'json');
  searchApi.searchParams.set('origin', '*');
  const searchData = await fetchJsonSafe(searchApi.href, timeoutMs);
  const hits = Array.isArray(searchData?.search) ? searchData.search : [];
  if (!hits.length) return [];

  const ids = hits
    .map((h) => String(h?.id || ''))
    .filter((id) => /^Q\d+$/.test(id))
    .join('|');
  let entities = {};
  if (ids) {
    const entApi = new URL('https://www.wikidata.org/w/api.php');
    entApi.searchParams.set('action', 'wbgetentities');
    entApi.searchParams.set('ids', ids);
    entApi.searchParams.set('props', 'claims');
    entApi.searchParams.set('format', 'json');
    entApi.searchParams.set('origin', '*');
    const entData = await fetchJsonSafe(entApi.href, timeoutMs).catch(() => null);
    entities = entData?.entities || {};
  }

  const out = [];
  for (const hit of hits) {
    const entity = entities[hit.id];
    const p856 = entity?.claims?.P856?.[0]?.mainsnak?.datavalue?.value;
    const officialUrl = resolveHttpsHref(p856, 'https://www.wikidata.org');
    const wikiUrl = `https://www.wikidata.org/wiki/${encodeURIComponent(String(hit.id))}`;
    const label = String(hit.label || hit.id);
    const desc = String(hit.description || 'Structured knowledge entity');
    if (officialUrl) {
      out.push({
        title: `${label} — Official Website`,
        url: officialUrl,
        snippet: `${desc} (Official URL via Wikidata ${hit.id})`.slice(0, 500),
        source: 'Wikidata Official',
        boost: 16,
      });
    } else {
      out.push({
        title: label,
        url: wikiUrl,
        snippet: desc.slice(0, 500),
        source: 'Wikidata',
      });
    }
  }
  return out;
}

async function searchGithub(query, limit, timeoutMs) {
  const api = new URL('https://api.github.com/search/repositories');
  api.searchParams.set('q', query);
  api.searchParams.set('per_page', String(Math.min(limit, 5)));
  const data = await fetchJsonSafe(api.href, timeoutMs);
  const items = Array.isArray(data?.items) ? data.items : [];
  const out = [];
  for (const repo of items) {
    const url = resolveHttpsHref(repo?.html_url, 'https://github.com');
    if (!url) continue;
    const stars = typeof repo.stargazers_count === 'number' ? ` ★${repo.stargazers_count}` : '';
    const desc = String(repo.description || 'GitHub repository').slice(0, 460);
    out.push({
      title: `${String(repo.full_name || repo.name || 'Repository')}${stars}`,
      url,
      snippet: desc,
      source: 'GitHub',
      boost: 6,
    });
    const homepage = resolveHttpsHref(repo?.homepage, 'https://github.com');
    if (homepage && !homepage.includes('github.com')) {
      out.push({
        title: `${String(repo.name || repo.full_name)} — Project Docs / Homepage`,
        url: homepage,
        snippet: desc,
        source: 'Project Site',
        boost: 10,
      });
    }
  }
  return out;
}

async function searchNpm(query, limit, timeoutMs) {
  const api = new URL('https://registry.npmjs.org/-/v1/search');
  api.searchParams.set('text', query);
  api.searchParams.set('size', String(Math.min(limit, 4)));
  const data = await fetchJsonSafe(api.href, timeoutMs);
  const objects = Array.isArray(data?.objects) ? data.objects : [];
  return objects
    .map((entry) => {
      const pkg = entry?.package;
      if (!pkg?.name) return null;
      const npmUrl =
        resolveHttpsHref(pkg?.links?.npm, 'https://www.npmjs.com') ||
        `https://www.npmjs.com/package/${encodeURIComponent(String(pkg.name))}`;
      return {
        title: `${String(pkg.name)}@${String(pkg.version || 'latest')} (npm)`,
        url: npmUrl,
        snippet: String(pkg.description || 'npm package').slice(0, 500),
        source: 'npm',
      };
    })
    .filter(Boolean);
}

async function searchStackOverflow(query, limit, timeoutMs) {
  const api = new URL('https://api.stackexchange.com/2.3/search/excerpts');
  api.searchParams.set('order', 'desc');
  api.searchParams.set('sort', 'relevance');
  api.searchParams.set('q', query);
  api.searchParams.set('site', 'stackoverflow');
  api.searchParams.set('pagesize', String(Math.min(limit, 5)));
  const data = await fetchJsonSafe(api.href, timeoutMs);
  const items = Array.isArray(data?.items) ? data.items : [];
  return items
    .filter((item) => item?.question_id)
    .map((item) => ({
      title: stripTagsToText(item.title || 'StackOverflow Question'),
      url: `https://stackoverflow.com/questions/${encodeURIComponent(String(item.question_id))}`,
      snippet: stripTagsToText(item.excerpt || item.body || '').slice(0, 500),
      source: 'StackOverflow',
    }));
}

async function searchHackerNews(query, limit, timeoutMs) {
  const api = new URL('https://hn.algolia.com/api/v1/search');
  api.searchParams.set('query', query);
  api.searchParams.set('hitsPerPage', String(Math.min(limit, 5)));
  const data = await fetchJsonSafe(api.href, timeoutMs);
  const hits = Array.isArray(data?.hits) ? data.hits : [];
  return hits
    .map((hit) => {
      const fallbackUrl = hit?.objectID
        ? `https://news.ycombinator.com/item?id=${encodeURIComponent(String(hit.objectID))}`
        : '';
      const url = resolveHttpsHref(hit?.url, 'https://news.ycombinator.com') || fallbackUrl;
      if (!url || !hit?.title) return null;
      return {
        title: String(hit.title),
        url,
        snippet: stripTagsToText(
          hit.story_text || hit.comment_text || `Points: ${hit.points ?? 0} · Comments: ${hit.num_comments ?? 0}`,
        ).slice(0, 500),
        source: 'HackerNews',
      };
    })
    .filter(Boolean);
}

async function searchOpenAlex(query, limit, timeoutMs) {
  const api = new URL('https://api.openalex.org/works');
  api.searchParams.set('search', query);
  api.searchParams.set('per-page', String(Math.min(limit, 4)));
  const data = await fetchJsonSafe(api.href, timeoutMs);
  const items = Array.isArray(data?.results) ? data.results : [];
  return items
    .map((work) => {
      const rawUrl = work?.primary_location?.landing_page_url || work?.doi || work?.id;
      const url = resolveHttpsHref(rawUrl, 'https://openalex.org');
      if (!url || !work?.display_name) return null;
      const abstract = reconstructOpenAlexAbstract(work.abstract_inverted_index);
      const year = work.publication_year ? ` (${work.publication_year})` : '';
      return {
        title: `${String(work.display_name)}${year}`,
        url,
        snippet: abstract || `Cited by ${work.cited_by_count ?? 0} works`,
        source: 'OpenAlex',
      };
    })
    .filter(Boolean);
}

async function searchGoogleCse(query, limit, timeoutMs, config) {
  const api = new URL('https://customsearch.googleapis.com/customsearch/v1');
  api.searchParams.set('key', config.googleApiKey);
  api.searchParams.set('cx', config.googleCx);
  api.searchParams.set('q', query);
  api.searchParams.set('num', String(Math.min(limit, 10)));
  const data = await fetchJsonSafe(api.href, timeoutMs);
  const items = Array.isArray(data?.items) ? data.items : [];
  return items
    .map((item) => {
      const url = resolveHttpsHref(item?.link, 'https://www.google.com');
      if (!url) return null;
      return {
        title: String(item.title || url),
        url,
        snippet: String(item.snippet || '').slice(0, 500),
        source: 'Google',
      };
    })
    .filter(Boolean);
}

async function searchCustomEndpoint(query, limit, timeoutMs, customSearchUrl) {
  const target = customSearchUrl.includes('{query}')
    ? customSearchUrl.replaceAll('{query}', encodeURIComponent(query))
    : (() => {
        const u = new URL(customSearchUrl);
        u.searchParams.set('q', query);
        if (!u.searchParams.has('format')) u.searchParams.set('format', 'json');
        return u.href;
      })();
  const validTarget = resolveHttpsHref(target, 'https://example.com');
  if (!validTarget) throw new Error('Invalid custom search HTTPS URL');
  const data = await fetchJsonSafe(validTarget, timeoutMs);
  const rawList = Array.isArray(data?.results) ? data.results : Array.isArray(data?.items) ? data.items : [];
  return rawList
    .slice(0, limit)
    .map((item) => {
      const url = resolveHttpsHref(item?.url || item?.link, validTarget);
      if (!url) return null;
      return {
        title: stripTagsToText(item.title || url),
        url,
        snippet: stripTagsToText(item.content || item.snippet || '').slice(0, 500),
        source: String(item.engine || 'Custom Search'),
      };
    })
    .filter(Boolean);
}

function scoreAndRankResults(groups, query, limit) {
  const qLower = query.toLowerCase();
  const tokens = qLower.split(/[\s,.;:/\\?!'"()[\]{}+-]+/).filter((t) => t.length >= 2);
  const seen = new Set();
  const scored = [];

  for (const group of groups) {
    group.forEach((candidate, rankInGroup) => {
      if (!candidate || !candidate.url) return;
      const key = candidate.url.replace(/\/$/, '').toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);

      const titleLower = String(candidate.title || '').toLowerCase();
      const snippetLower = String(candidate.snippet || '').toLowerCase();
      let score = Math.max(0, 14 - rankInGroup * 3) + (typeof candidate.boost === 'number' ? candidate.boost : 0);
      if (titleLower.includes(qLower)) score += 20;
      if (snippetLower.includes(qLower)) score += 8;
      for (const token of tokens) {
        if (titleLower.includes(token)) score += 7;
        if (snippetLower.includes(token)) score += 3;
      }
      scored.push({ candidate, score });
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ candidate }, index) => ({
    ref: `e${index + 1}`,
    title: candidate.title,
    url: candidate.url,
    snippet: candidate.snippet,
    source: candidate.source,
  }));
}

function buildShellUi() {
  document.body.style.margin = '0';
  document.body.style.fontFamily = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  document.body.style.background = '#f8fafc';
  document.body.style.color = '#0f172a';
  document.body.style.display = 'flex';
  document.body.style.flexDirection = 'column';
  document.body.style.height = '100vh';
  document.body.style.overflow = 'hidden';

  const hud = document.createElement('header');
  hud.style.cssText =
    'display:flex;align-items:center;gap:8px;padding:8px 12px;background:#ffffff;border-bottom:1px solid #e2e8f0;font-size:13px;flex-shrink:0;z-index:20;';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.textContent = '← Back';
  backBtn.disabled = true;
  backBtn.style.cssText =
    'padding:4px 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;cursor:pointer;font-size:12px;';

  const addressBar = document.createElement('div');
  addressBar.style.cssText =
    'flex:1;padding:5px 10px;background:#f1f5f9;border:1px solid #e2e8f0;border-radius:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#334155;font-family:ui-monospace,monospace;font-size:12px;';
  addressBar.textContent = 'sandbox://ready';

  const stepBadge = document.createElement('span');
  stepBadge.style.cssText =
    'padding:3px 8px;border-radius:999px;background:#eff6ff;color:#1d4ed8;font-size:12px;font-weight:500;white-space:nowrap;';
  stepBadge.textContent = 'Idle';

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.textContent = 'Pin selection';
  pinBtn.title = 'Select text in the page and click to pin it for AI Employee';
  pinBtn.style.cssText =
    'padding:4px 10px;border:1px solid #93c5fd;border-radius:6px;background:#eff6ff;color:#1e40af;cursor:pointer;font-size:12px;font-weight:500;';

  hud.append(backBtn, addressBar, stepBadge, pinBtn);

  const stage = document.createElement('main');
  stage.style.cssText = 'position:relative;flex:1;overflow:auto;padding:16px;box-sizing:border-box;';

  const viewportHost = document.createElement('div');
  const shadow = viewportHost.attachShadow({ mode: 'open' });

  const highlight = document.createElement('div');
  highlight.style.cssText =
    'position:fixed;pointer-events:none;border:2px solid #2563eb;background:rgba(37,99,235,0.08);border-radius:6px;box-shadow:0 0 0 3px rgba(37,99,235,0.18);transition:all 180ms ease;opacity:0;z-index:30;';
  const highlightLabel = document.createElement('span');
  highlightLabel.style.cssText =
    'position:absolute;top:-22px;left:0;background:#2563eb;color:#fff;font-size:11px;padding:2px 6px;border-radius:4px;white-space:nowrap;';
  highlight.appendChild(highlightLabel);

  stage.append(viewportHost);
  document.body.replaceChildren(hud, stage, highlight);

  return { backBtn, addressBar, stepBadge, pinBtn, stage, shadow, highlight, highlightLabel };
}

function createShadowStylesheet() {
  const style = document.createElement('style');
  style.textContent = `
    :host { display: block; color: #0f172a; line-height: 1.6; font-size: 14px; }
    .serp-header { margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px solid #e2e8f0; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .serp-filter { padding: 6px 10px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 13px; min-width: 220px; }
    .serp-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 14px; margin-bottom: 10px; transition: border-color 150ms ease; }
    .serp-card:hover { border-color: #93c5fd; }
    .serp-title-row { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-bottom: 4px; }
    .ref-pill { display: inline-block; font-family: ui-monospace, monospace; font-size: 11px; font-weight: 600; padding: 1px 6px; border-radius: 4px; background: #dbeafe; color: #1e40af; }
    .source-pill { font-size: 11px; padding: 1px 6px; border-radius: 4px; background: #f1f5f9; color: #475569; }
    .serp-link { color: #1d4ed8; font-weight: 600; text-decoration: none; font-size: 15px; cursor: pointer; }
    .serp-link:hover { text-decoration: underline; }
    .serp-url { font-size: 12px; color: #059669; word-break: break-all; margin-bottom: 4px; }
    .serp-snippet { color: #334155; font-size: 13px; margin: 0; }
    .notice-box { background: #fffbeb; border: 1px solid #fde68a; color: #92400e; padding: 10px 12px; border-radius: 8px; margin-bottom: 12px; font-size: 13px; }
    .page-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 18px 20px; }
    .page-title { margin-top: 0; margin-bottom: 8px; font-size: 20px; color: #0f172a; }
    .page-meta { font-size: 12px; color: #64748b; margin-bottom: 16px; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    .ext-link { color: #2563eb; text-decoration: underline; font-weight: 500; }
    table { border-collapse: collapse; width: 100%; margin: 12px 0; font-size: 13px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 10px; text-align: left; vertical-align: top; }
    th { background: #f8fafc; font-weight: 600; }
    pre { background: #0f172a; color: #f8fafc; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 12px; }
    code { font-family: ui-monospace, monospace; background: #f1f5f9; padding: 1px 4px; border-radius: 4px; }
    pre code { background: transparent; padding: 0; }
    img { max-width: 100%; height: auto; border-radius: 6px; }
    blockquote { border-left: 3px solid #94a3b8; margin: 10px 0; padding-left: 12px; color: #475569; }
  `;
  return style;
}

async function resolvePageContent(targetUrl, fallbackItem, timeoutMs) {
  const parsed = new URL(targetUrl);

  // 1. Wikipedia rich CORS article resolver
  if (/^[a-z]{2,3}\.wikipedia\.org$/i.test(parsed.hostname) && parsed.pathname.startsWith('/wiki/')) {
    const title = decodeURIComponent(parsed.pathname.slice('/wiki/'.length));
    const api = new URL(`https://${parsed.hostname}/w/api.php`);
    api.searchParams.set('action', 'parse');
    api.searchParams.set('page', title);
    api.searchParams.set('prop', 'text|displaytitle');
    api.searchParams.set('format', 'json');
    api.searchParams.set('redirects', '1');
    api.searchParams.set('origin', '*');
    const data = await fetchJsonSafe(api.href, timeoutMs);
    const html = data?.parse?.text?.['*'];
    if (typeof html === 'string' && html) {
      return {
        mode: 'html',
        title: stripTagsToText(data?.parse?.displaytitle || title),
        source: 'Wikipedia API',
        html,
      };
    }
  }

  // 2. GitHub repository README CORS resolver
  const ghMatch = parsed.hostname === 'github.com' ? parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/?$/) : null;
  if (ghMatch) {
    const [, owner, repo] = ghMatch;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`,
        {
          mode: 'cors',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          headers: { Accept: 'application/vnd.github.html+json' },
          signal: controller.signal,
        },
      );
      if (response.ok) {
        return {
          mode: 'html',
          title: `${owner}/${repo} — README`,
          source: 'GitHub API',
          html: await response.text(),
        };
      }
    } finally {
      clearTimeout(timer);
    }
  }

  // 3. StackOverflow question + top answers CORS resolver
  const soMatch = parsed.hostname.endsWith('stackoverflow.com') ? parsed.pathname.match(/^\/questions\/(\d+)/) : null;
  if (soMatch) {
    const qid = soMatch[1];
    const [qData, aData] = await Promise.all([
      fetchJsonSafe(`https://api.stackexchange.com/2.3/questions/${qid}?site=stackoverflow&filter=withbody`, timeoutMs),
      fetchJsonSafe(
        `https://api.stackexchange.com/2.3/questions/${qid}/answers?order=desc&sort=votes&site=stackoverflow&filter=withbody&pagesize=3`,
        timeoutMs,
      ),
    ]);
    const question = qData?.items?.[0];
    if (question) {
      const answers = Array.isArray(aData?.items) ? aData.items : [];
      const parts = [
        `<article><h2>Question (Score: ${Number(question.score || 0)})</h2>${String(question.body || '')}</article>`,
        ...answers.map(
          (ans, idx) =>
            `<section><h3>Answer #${idx + 1}${ans.is_accepted ? ' (Accepted)' : ''} · Votes: ${Number(
              ans.score || 0,
            )}</h3>${String(ans.body || '')}</section>`,
        ),
      ];
      return {
        mode: 'html',
        title: stripTagsToText(question.title || 'StackOverflow Question'),
        source: 'StackExchange API',
        html: parts.join('<hr/>'),
      };
    }
  }

  // 4. HackerNews item CORS resolver
  if (parsed.hostname === 'news.ycombinator.com' && parsed.searchParams.get('id')) {
    const itemId = parsed.searchParams.get('id');
    const item = await fetchJsonSafe(`https://hn.algolia.com/api/v1/items/${encodeURIComponent(itemId)}`, timeoutMs);
    if (item) {
      const comments = Array.isArray(item.children) ? item.children.slice(0, 8) : [];
      const html = [
        item.url ? `<p><a href="${String(item.url)}">${String(item.url)}</a></p>` : '',
        item.text ? `<div>${String(item.text)}</div>` : '',
        '<h3>Top Discussion Comments</h3>',
        ...comments
          .filter((c) => c?.text)
          .map((c) => `<blockquote><strong>${String(c.author || 'user')}:</strong> ${String(c.text)}</blockquote>`),
      ].join('');
      return {
        mode: 'html',
        title: String(item.title || `HackerNews #${itemId}`),
        source: 'HackerNews API',
        html,
      };
    }
  }

  // 4b. npm package README CORS resolver (zero-key)
  const npmMatch = parsed.hostname.endsWith('npmjs.com') ? parsed.pathname.match(/^\/package\/(.+?)\/?$/) : null;
  if (npmMatch) {
    const pkgName = decodeURIComponent(npmMatch[1]);
    const pkgData = await fetchJsonSafe(`https://registry.npmjs.org/${encodeURIComponent(pkgName)}`, timeoutMs).catch(
      () => null,
    );
    if (pkgData?.name) {
      const readmeText = String(pkgData.readme || pkgData.description || '').slice(0, 120_000);
      return {
        mode: 'text',
        title: `${String(pkgData.name)} — npm package`,
        source: 'npm Registry API',
        text: readmeText,
      };
    }
  }

  // 5. Direct client CORS fetch for public HTTPS documents/JSON/Markdown
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(targetUrl, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'text/html, text/markdown, text/plain, application/json;q=0.9, */*;q=0.5' },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const rawText = (await response.text()).slice(0, 600_000);
    if (contentType.includes('application/json')) {
      let pretty = rawText;
      try {
        pretty = JSON.stringify(JSON.parse(rawText), null, 2);
      } catch {
        // Keep raw text when malformed JSON.
      }
      return { mode: 'text', title: parsed.hostname + parsed.pathname, source: 'CORS JSON', text: pretty };
    }
    if (contentType.includes('text/html') || rawText.trimStart().startsWith('<')) {
      const doc = parseUntrustedHtml(rawText);
      return {
        mode: 'html',
        title: (doc.title || fallbackItem?.title || parsed.hostname).trim(),
        source: 'Direct CORS HTML',
        html: rawText,
      };
    }
    return {
      mode: 'text',
      title: fallbackItem?.title || parsed.hostname + parsed.pathname,
      source: 'Direct CORS Text',
      text: rawText,
    };
  } catch {
    // 6. Zero-API-key public CORS Markdown reader fallback when direct website omits Access-Control-Allow-Origin
    try {
      const readerData = await fetchJsonSafe(`https://r.jina.ai/${targetUrl}`, timeoutMs);
      const content = readerData?.data?.content;
      if (typeof content === 'string' && content.trim()) {
        return {
          mode: 'text',
          title: String(readerData?.data?.title || fallbackItem?.title || parsed.hostname),
          source: 'Public Reader (Zero-Key)',
          text: content.slice(0, 120_000),
        };
      }
    } catch {
      // Fall through to snippet metadata when offline or reader unavailable.
    }
    return {
      mode: 'cors-fallback',
      title: fallbackItem?.title || targetUrl,
      source: fallbackItem?.source || parsed.hostname,
      snippet:
        fallbackItem?.snippet ||
        'Direct cross-origin reading was blocked by this website’s CORS policy when requested directly from the browser.',
      corsNotice:
        'This external website does not send Access-Control-Allow-Origin headers for direct browser reading. Showing available summary metadata; user can open the page in a new tab.',
    };
  } finally {
    clearTimeout(timer);
  }
}

let initialized = false;
addEventListener('message', async (event) => {
  if (initialized || event.source !== parent || event.data?.type !== 'browser-sandbox:init' || !event.ports[0]) {
    return;
  }
  initialized = true;
  const port = event.ports[0];

  try {
    const { RpcTarget, newMessagePortRpcSession } = await import(assetUrl('capnweb.mjs'));
    const ui = buildShellUi();
    let hostStub = null;

    /** @type {Array<{ render: () => void }>} */
    const historyStack = [];
    /** @type {Map<string, { el: HTMLElement; tag: string; label: string; href?: string; resultItem?: any }>} */
    const refMap = new Map();
    /** @type {Array<string>} */
    const pinnedSnippets = [];
    let currentSnapshot = {
      ok: true,
      view: 'serp',
      url: 'sandbox://ready',
      title: 'Browser Sandbox',
      source: 'browser',
      summary: '',
      results: [],
      elements: [],
      pinnedSnippets: [],
    };
    let highlightTimer = null;

    const reportState = (busy, step) => {
      ui.addressBar.textContent = currentSnapshot.url || 'sandbox://ready';
      ui.stepBadge.textContent = step;
      ui.backBtn.disabled = historyStack.length === 0;
      if (hostStub) {
        hostStub
          .onStateChange({
            url: currentSnapshot.url,
            title: currentSnapshot.title,
            view: currentSnapshot.url === 'sandbox://ready' ? 'idle' : currentSnapshot.view,
            busy,
            step,
            canGoBack: historyStack.length > 0,
            pinnedCount: pinnedSnippets.length,
          })
          .catch(() => {});
      }
    };

    const flashHighlight = (targetEl, labelText) => {
      if (!targetEl) return;
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const rect = targetEl.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) return;
      ui.highlight.style.left = `${Math.max(4, rect.left - 4)}px`;
      ui.highlight.style.top = `${Math.max(4, rect.top - 4)}px`;
      ui.highlight.style.width = `${Math.min(window.innerWidth - 12, rect.width + 8)}px`;
      ui.highlight.style.height = `${Math.min(window.innerHeight - 12, rect.height + 8)}px`;
      ui.highlightLabel.textContent = labelText;
      ui.highlight.style.opacity = '1';
      if (highlightTimer) clearTimeout(highlightTimer);
      highlightTimer = setTimeout(() => {
        ui.highlight.style.opacity = '0';
      }, 2200);
    };

    ui.pinBtn.addEventListener('click', () => {
      const sel =
        (typeof ui.shadow.getSelection === 'function' ? ui.shadow.getSelection() : window.getSelection()) ||
        window.getSelection();
      const selected = String(sel?.toString() || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!selected) {
        reportState(false, 'Select text first to pin');
        return;
      }
      const clipped = selected.slice(0, 1000);
      if (!pinnedSnippets.includes(clipped) && pinnedSnippets.length < 10) {
        pinnedSnippets.push(clipped);
      }
      currentSnapshot = { ...currentSnapshot, pinnedSnippets: [...pinnedSnippets] };
      reportState(false, `Pinned snippet (${pinnedSnippets.length})`);
      if (hostStub) {
        hostStub.onPinSnippet({ url: currentSnapshot.url, text: clipped }).catch(() => {});
      }
    });

    const indexShadowElements = (rootContainer, presetResults = []) => {
      refMap.clear();
      const elements = [];

      if (presetResults.length > 0) {
        for (const item of presetResults) {
          const cardLink = rootContainer.querySelector(`[data-result-ref="${item.ref}"]`);
          if (cardLink instanceof HTMLElement) {
            refMap.set(item.ref, {
              el: cardLink,
              tag: 'a',
              label: item.title,
              href: item.url,
              resultItem: item,
            });
            elements.push({ ref: item.ref, tag: 'a', label: item.title.slice(0, 200), href: item.url });
          }
        }
        const filterInput = rootContainer.querySelector('input[data-role="serp-filter"]');
        if (filterInput instanceof HTMLElement) {
          const ref = `e${elements.length + 1}`;
          refMap.set(ref, { el: filterInput, tag: 'input', label: 'Filter search results' });
          elements.push({ ref, tag: 'input', label: 'Filter search results' });
        }
        return elements;
      }

      const candidates = rootContainer.querySelectorAll('a[href], button, input, table, section, h2, h3');
      let counter = 1;
      for (const node of candidates) {
        if (elements.length >= 60) break;
        if (!(node instanceof HTMLElement)) continue;
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
        const tagRaw = node.tagName.toLowerCase();
        const mappedTag =
          tagRaw === 'a'
            ? 'a'
            : tagRaw === 'button'
            ? 'button'
            : tagRaw === 'input'
            ? 'input'
            : tagRaw === 'table'
            ? 'table'
            : 'section';
        const label = (
          node.getAttribute('aria-label') ||
          node.getAttribute('placeholder') ||
          (mappedTag === 'table' ? node.querySelector('caption, th')?.textContent : node.textContent) ||
          mappedTag
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 180);
        if (!label) continue;
        const ref = `e${counter++}`;
        const href = mappedTag === 'a' ? node.getAttribute('href') || undefined : undefined;
        node.setAttribute('data-ai-ref', ref);

        if (mappedTag === 'a' || mappedTag === 'button') {
          const badge = document.createElement('span');
          badge.className = 'ref-pill';
          badge.style.marginRight = '4px';
          badge.textContent = ref;
          node.prepend(badge);
        }

        refMap.set(ref, { el: node, tag: mappedTag, label, href });
        elements.push({ ref, tag: mappedTag, label, ...(href ? { href } : {}) });
      }
      return elements;
    };

    const renderSerpView = (query, engine, results, corsNotice, pushHistory = true) => {
      if (pushHistory && currentSnapshot.url !== 'sandbox://ready') {
        const prev = currentSnapshot;
        historyStack.push({
          render: () => {
            if (prev.view === 'serp') renderSerpView(query, engine, prev.results, prev.corsNotice, false);
          },
        });
      }

      const wrapper = document.createElement('div');
      const header = document.createElement('div');
      header.className = 'serp-header';
      const heading = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = `Search: "${query}"`;
      const countSpan = document.createElement('span');
      countSpan.style.cssText = 'margin-left:8px;color:#64748b;font-size:12px;';
      countSpan.textContent = `(${results.length} results · client-direct)`;
      heading.append(strong, countSpan);

      const rightControls = document.createElement('div');
      rightControls.style.cssText = 'display:flex;gap:8px;align-items:center;';
      const filterInput = document.createElement('input');
      filterInput.type = 'search';
      filterInput.className = 'serp-filter';
      filterInput.placeholder = 'Filter visible results...';
      filterInput.setAttribute('aria-label', 'Filter visible results');
      filterInput.setAttribute('data-role', 'serp-filter');

      const googleWebLink = document.createElement('a');
      googleWebLink.className = 'ext-link';
      googleWebLink.style.fontSize = '12px';
      googleWebLink.href = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
      googleWebLink.target = '_blank';
      googleWebLink.rel = 'noopener noreferrer';
      googleWebLink.textContent = 'Google ↗';

      rightControls.append(filterInput, googleWebLink);
      header.append(heading, rightControls);
      wrapper.appendChild(header);

      if (corsNotice) {
        const notice = document.createElement('div');
        notice.className = 'notice-box';
        notice.textContent = corsNotice;
        wrapper.appendChild(notice);
      }

      const listContainer = document.createElement('div');
      for (const item of results) {
        const card = document.createElement('article');
        card.className = 'serp-card';
        card.setAttribute('data-search-text', `${item.title} ${item.snippet} ${item.source}`.toLowerCase());

        const titleRow = document.createElement('div');
        titleRow.className = 'serp-title-row';
        const pill = document.createElement('span');
        pill.className = 'ref-pill';
        pill.textContent = item.ref;

        const link = document.createElement('a');
        link.className = 'serp-link';
        link.href = item.url;
        link.setAttribute('data-result-ref', item.ref);
        link.textContent = item.title;
        link.addEventListener('click', (ev) => {
          ev.preventDefault();
          openInternal({ url: item.url, fallbackItem: item, timeoutMs: 15_000 }).catch(() => {});
        });

        const sourceBadge = document.createElement('span');
        sourceBadge.className = 'source-pill';
        sourceBadge.textContent = item.source;

        titleRow.append(pill, link, sourceBadge);

        const urlLine = document.createElement('div');
        urlLine.className = 'serp-url';
        urlLine.textContent = item.url;

        const snippetP = document.createElement('p');
        snippetP.className = 'serp-snippet';
        snippetP.textContent = item.snippet;

        card.append(titleRow, urlLine, snippetP);
        listContainer.appendChild(card);
      }
      wrapper.appendChild(listContainer);

      filterInput.addEventListener('input', () => {
        const keyword = filterInput.value.trim().toLowerCase();
        for (const card of listContainer.querySelectorAll('.serp-card')) {
          if (!(card instanceof HTMLElement)) continue;
          const hay = card.getAttribute('data-search-text') || '';
          card.style.display = !keyword || hay.includes(keyword) ? '' : 'none';
        }
      });

      ui.shadow.replaceChildren(createShadowStylesheet(), wrapper);
      ui.stage.scrollTop = 0;
      const elements = indexShadowElements(wrapper, results);
      const summaryLines = results.map((r) => `[${r.ref}] ${r.title} (${r.source})\nURL: ${r.url}\n${r.snippet}`);
      currentSnapshot = {
        ok: true,
        view: 'serp',
        url: `sandbox://search?engine=${encodeURIComponent(engine)}&q=${encodeURIComponent(query)}`,
        title: `Search: ${query}`,
        source: engine,
        summary: summaryLines.join('\n\n').slice(0, 16_000),
        results,
        elements,
        pinnedSnippets: [...pinnedSnippets],
        ...(corsNotice ? { corsNotice } : {}),
      };
      reportState(false, `Found ${results.length} results`);
      return currentSnapshot;
    };

    const openInternal = async ({ url, fallbackItem, timeoutMs = 15_000, pushHistory = true }) => {
      const cleanUrl = resolveHttpsHref(url, 'https://example.com');
      if (!cleanUrl) throw new Error('Only public HTTPS URLs are allowed');

      if (pushHistory && currentSnapshot.url !== 'sandbox://ready') {
        const saved = { ...currentSnapshot };
        const savedNodes = Array.from(ui.shadow.childNodes).map((n) => n.cloneNode(true));
        historyStack.push({
          render: () => {
            ui.shadow.replaceChildren(...savedNodes);
            indexShadowElements(ui.shadow, saved.view === 'serp' ? saved.results : []);
            currentSnapshot = { ...saved, pinnedSnippets: [...pinnedSnippets] };
            reportState(false, 'Navigated back');
          },
        });
      }

      reportState(true, `Opening ${new URL(cleanUrl).hostname}...`);
      const resolved = await resolvePageContent(cleanUrl, fallbackItem, timeoutMs);

      const pageCard = document.createElement('article');
      pageCard.className = 'page-card';

      const heading = document.createElement('h1');
      heading.className = 'page-title';
      heading.textContent = resolved.title || cleanUrl;

      const meta = document.createElement('div');
      meta.className = 'page-meta';
      const sourceSpan = document.createElement('span');
      sourceSpan.textContent = `Source: ${resolved.source}`;
      const extLink = document.createElement('a');
      extLink.className = 'ext-link';
      extLink.href = cleanUrl;
      extLink.target = '_blank';
      extLink.rel = 'noopener noreferrer';
      extLink.textContent = 'Open original page in new tab ↗';
      meta.append(sourceSpan, extLink);

      pageCard.append(heading, meta);

      if (resolved.corsNotice) {
        const notice = document.createElement('div');
        notice.className = 'notice-box';
        notice.textContent = resolved.corsNotice;
        pageCard.appendChild(notice);
      }

      const bodyContainer = document.createElement('div');
      if (resolved.mode === 'html') {
        const doc = parseUntrustedHtml(resolved.html);
        const safeFragment = sanitizeDomTree(doc.body || doc.documentElement, cleanUrl, (nextHref) => {
          openInternal({ url: nextHref, timeoutMs: 15_000 }).catch(() => {});
        });
        bodyContainer.appendChild(safeFragment);
      } else if (resolved.mode === 'text') {
        const pre = document.createElement('pre');
        pre.textContent = resolved.text;
        bodyContainer.appendChild(pre);
      } else {
        const p = document.createElement('p');
        p.textContent = resolved.snippet;
        bodyContainer.appendChild(p);
      }

      pageCard.appendChild(bodyContainer);
      ui.shadow.replaceChildren(createShadowStylesheet(), pageCard);
      ui.stage.scrollTop = 0;

      const elements = indexShadowElements(pageCard);
      const plainSummary = (bodyContainer.innerText || bodyContainer.textContent || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 16_000);
      currentSnapshot = {
        ok: true,
        view: 'page',
        url: cleanUrl,
        title: resolved.title || cleanUrl,
        source: resolved.source,
        summary: plainSummary,
        results: [],
        elements,
        pinnedSnippets: [...pinnedSnippets],
        ...(resolved.corsNotice ? { corsNotice: resolved.corsNotice } : {}),
      };
      reportState(false, `Loaded ${new URL(cleanUrl).hostname}`);
      return currentSnapshot;
    };

    ui.backBtn.addEventListener('click', () => {
      const prev = historyStack.pop();
      if (prev) prev.render();
    });

    class BrowserSandboxTarget extends RpcTarget {
      async search(req, config = {}) {
        const query = String(req?.query || '').trim();
        const engine = String(req?.engine || 'auto');
        const limit = Math.min(Math.max(Number(req?.limit) || 8, 1), 15);
        const timeoutMs = Math.min(Math.max(Number(req?.timeoutMs) || 15_000, 200), 30_000);

        reportState(true, `Searching "${query}"...`);
        const tasks = [];
        const hasGoogle = Boolean(config?.googleApiKey && config?.googleCx);
        const hasCustom = Boolean(config?.customSearchUrl);

        const pushZeroKeyDefaults = () => {
          tasks.push(
            searchDuckDuckGoInstant(query, limit, timeoutMs),
            searchWikipedia(query, limit, timeoutMs),
            searchWikidata(query, limit, timeoutMs),
            searchGithub(query, limit, timeoutMs),
            searchNpm(query, limit, timeoutMs),
            searchStackOverflow(query, limit, timeoutMs),
            searchHackerNews(query, limit, timeoutMs),
            searchOpenAlex(query, limit, timeoutMs),
          );
        };

        if (engine === 'google') {
          if (hasGoogle) tasks.push(searchGoogleCse(query, limit, timeoutMs, config));
          else pushZeroKeyDefaults();
        } else if (engine === 'custom') {
          if (hasCustom) tasks.push(searchCustomEndpoint(query, limit, timeoutMs, config.customSearchUrl));
          else pushZeroKeyDefaults();
        } else if (engine === 'wikipedia') {
          tasks.push(searchWikipedia(query, limit, timeoutMs));
        } else if (engine === 'wikidata') {
          tasks.push(searchWikidata(query, limit, timeoutMs));
        } else if (engine === 'duckduckgo') {
          tasks.push(searchDuckDuckGoInstant(query, limit, timeoutMs));
        } else if (engine === 'github') {
          tasks.push(searchGithub(query, limit, timeoutMs));
        } else if (engine === 'npm') {
          tasks.push(searchNpm(query, limit, timeoutMs));
        } else if (engine === 'stackoverflow') {
          tasks.push(searchStackOverflow(query, limit, timeoutMs));
        } else if (engine === 'hackernews') {
          tasks.push(searchHackerNews(query, limit, timeoutMs));
        } else if (engine === 'openalex') {
          tasks.push(searchOpenAlex(query, limit, timeoutMs));
        } else {
          pushZeroKeyDefaults();
          if (hasCustom) tasks.push(searchCustomEndpoint(query, limit, timeoutMs, config.customSearchUrl));
          if (hasGoogle) tasks.push(searchGoogleCse(query, limit, timeoutMs, config));
        }

        const settled = await Promise.allSettled(tasks);
        const groups = settled
          .filter((entry) => entry.status === 'fulfilled' && Array.isArray(entry.value))
          .map((entry) => entry.value);
        const results = scoreAndRankResults(groups, query, limit);
        return renderSerpView(query, engine, results, '');
      }

      async open(req) {
        const timeoutMs = Math.min(Math.max(Number(req?.timeoutMs) || 15_000, 200), 30_000);
        if (req?.ref) {
          const entry = refMap.get(String(req.ref));
          if (!entry || !entry.href) {
            return {
              ...currentSnapshot,
              ok: false,
              error: `Element ref "${req.ref}" does not point to an openable link.`,
            };
          }
          flashHighlight(entry.el, `Opening [${req.ref}]`);
          return await openInternal({ url: entry.href, fallbackItem: entry.resultItem, timeoutMs });
        }
        return await openInternal({ url: String(req?.url || ''), timeoutMs });
      }

      async act(req) {
        const action = String(req?.action || '');
        const timeoutMs = Math.min(Math.max(Number(req?.timeoutMs) || 15_000, 200), 30_000);

        if (action === 'back') {
          const prev = historyStack.pop();
          if (!prev) return { ...currentSnapshot, ok: false, error: 'No previous page in browser sandbox history.' };
          prev.render();
          return currentSnapshot;
        }

        if (action === 'scroll') {
          const dir = String(req?.direction || 'down');
          const stepPx = Math.max(240, Math.round(ui.stage.clientHeight * 0.75));
          if (dir === 'top') ui.stage.scrollTo({ top: 0, behavior: 'smooth' });
          else if (dir === 'bottom') ui.stage.scrollTo({ top: ui.stage.scrollHeight, behavior: 'smooth' });
          else if (dir === 'up') ui.stage.scrollBy({ top: -stepPx, behavior: 'smooth' });
          else ui.stage.scrollBy({ top: stepPx, behavior: 'smooth' });
          reportState(false, `Scrolled ${dir}`);
          return currentSnapshot;
        }

        if (action === 'click') {
          const entry = req?.ref ? refMap.get(String(req.ref)) : undefined;
          if (!entry) return { ...currentSnapshot, ok: false, error: `Unknown element ref "${req?.ref ?? ''}".` };
          flashHighlight(entry.el, `Clicking [${req.ref}]`);
          if (entry.href) {
            return await openInternal({ url: entry.href, fallbackItem: entry.resultItem, timeoutMs });
          }
          entry.el.click();
          reportState(false, `Clicked [${req.ref}]`);
          return currentSnapshot;
        }

        if (action === 'fill' || action === 'filter') {
          const val = String(req?.value ?? '');
          const entry = req?.ref ? refMap.get(String(req.ref)) : undefined;
          const targetInput =
            entry?.el instanceof HTMLInputElement
              ? entry.el
              : ui.shadow.querySelector('input[data-role="serp-filter"], input');
          if (targetInput instanceof HTMLInputElement) {
            targetInput.value = val;
            targetInput.dispatchEvent(new Event('input', { bubbles: true }));
            flashHighlight(targetInput, `Input "${val.slice(0, 24)}"`);
          }
          // Also filter visible table rows or list items when on a page view.
          const kw = val.trim().toLowerCase();
          const matched = [];
          for (const row of ui.shadow.querySelectorAll('.serp-card, tbody tr, li, section, p')) {
            if (!(row instanceof HTMLElement)) continue;
            const text = (row.textContent || '').replace(/\s+/g, ' ').trim();
            if (kw && text.toLowerCase().includes(kw) && matched.length < 20) {
              matched.push(text.slice(0, 300));
            }
          }
          reportState(false, `Filtered by "${val.slice(0, 24)}"`);
          return { ...currentSnapshot, extracted: { filter: val, matchCount: matched.length, matches: matched } };
        }

        if (action === 'extract') {
          let targetNode = null;
          if (req?.ref) {
            targetNode = refMap.get(String(req.ref))?.el || null;
          } else if (req?.selector) {
            try {
              targetNode = ui.shadow.querySelector(String(req.selector));
            } catch {
              return { ...currentSnapshot, ok: false, error: `Invalid CSS selector: ${req.selector}` };
            }
          } else {
            targetNode = ui.shadow.querySelector('table, article, .page-card, div');
          }
          if (!(targetNode instanceof HTMLElement)) {
            return { ...currentSnapshot, ok: false, error: 'Target element for extraction was not found.' };
          }
          flashHighlight(targetNode, `Extracting ${req?.ref || req?.selector || 'content'}`);
          let extracted;
          if (targetNode.tagName.toLowerCase() === 'table') {
            const rows = Array.from(targetNode.querySelectorAll('tr'))
              .slice(0, 100)
              .map((tr) =>
                Array.from(tr.querySelectorAll('th, td')).map((cell) =>
                  (cell.textContent || '').replace(/\s+/g, ' ').trim(),
                ),
              );
            extracted = { type: 'table', rows };
          } else if (req?.selector) {
            const all = Array.from(ui.shadow.querySelectorAll(String(req.selector)))
              .slice(0, 50)
              .map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
              .filter(Boolean);
            extracted = { type: 'selector', selector: req.selector, items: all };
          } else {
            extracted = {
              type: 'element',
              text: (targetNode.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 16_000),
            };
          }
          reportState(false, 'Extracted structured data');
          return { ...currentSnapshot, extracted };
        }

        return { ...currentSnapshot, ok: false, error: `Unsupported action: ${action}` };
      }

      async getSnapshot() {
        return currentSnapshot;
      }
    }

    hostStub = newMessagePortRpcSession(port, new BrowserSandboxTarget());
    await hostStub.onReady();
  } catch (error) {
    console.error('Browser sandbox initialization failed', error);
  }
});
