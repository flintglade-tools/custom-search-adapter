// Google's Custom Search JSON API request, answered by Serper or Firecrawl with the caller's own key.
// The key goes to the company it belongs to and nowhere else. It is never written down.
// MIT licence, Flintglade. https://github.com/flintglade-tools/custom-search-adapter

const HOME = 'https://flintglade.com/google-custom-search-api/';
const IMAGE_SIZE = { icon: 'i', medium: 'm', large: 'l', xlarge: 'l', xxlarge: 'l', huge: 'l' };
const IMAGE_TYPE = { clipart: 'clipart', face: 'face', lineart: 'lineart', stock: 'stock', photo: 'photo', animated: 'animated' };
const IMAGE_COLOR = { gray: 'gray', mono: 'gray', trans: 'trans' };
const PARAMS = ['c2coff', 'cr', 'cx', 'dateRestrict', 'exactTerms', 'excludeTerms', 'fileType', 'filter', 'gl', 'googlehost', 'highRange', 'hl', 'hq', 'imgColorType', 'imgDominantColor', 'imgSize', 'imgType', 'linkSite', 'lowRange', 'lr', 'num', 'orTerms', 'q', 'relatedSite', 'rights', 'safe', 'searchType', 'siteSearch', 'siteSearchFilter', 'sort', 'start'];

class Failure extends Error { constructor(code, message) { super(message); this.code = code; } }
const REASONS = { 400: ['badRequest', 'INVALID_ARGUMENT'], 401: ['badRequest', 'INVALID_ARGUMENT', 'API_KEY_INVALID'], 404: ['notFound', 'NOT_FOUND'], 429: ['rateLimitExceeded', 'RESOURCE_EXHAUSTED', 'RATE_LIMIT_EXCEEDED'], 503: ['backendError', 'UNAVAILABLE'] };

/** Google's own error shape. Google answers a bad key with 400, not 401. */
function failure(code, message) {
  const [reason, status, detail] = REASONS[code], http = code === 401 ? 400 : code;
  return { http, body: { error: { code: http, message, errors: [{ message, domain: 'global', reason }], status, ...(detail ? { details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: detail, domain: 'googleapis.com', metadata: { service: 'customsearch.googleapis.com' } }] } : {}) } } };
}

const us = (d) => `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`;
const ymd = (s) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));

/** dateRestrict, sort and the picture filters all become one `tbs` value, which both companies pass on to their index. */
function filters(p, used, now = new Date()) {
  const out = [], [, unit, n] = (p.get('dateRestrict') ?? '').match(/^([dwmy])\[?(\d+)\]?$/) ?? [];
  let from, to;
  if (unit) {
    from = new Date(now); to = now; used.add('dateRestrict');
    if (unit === 'd' || unit === 'w') from.setUTCDate(from.getUTCDate() - n * (unit === 'w' ? 7 : 1));
    if (unit === 'm') from.setUTCMonth(from.getUTCMonth() - n);
    if (unit === 'y') from.setUTCFullYear(from.getUTCFullYear() - n);
  }
  const range = (p.get('sort') ?? '').match(/^date:r:(\d{8})?:(\d{8})?$/);
  if (range) { used.add('sort'); from = range[1] ? ymd(range[1]) : from; to = range[2] ? ymd(range[2]) : to ?? now; }
  if (from || to) out.push('cdr:1', ...(from ? [`cd_min:${us(from)}`] : []), `cd_max:${us(to)}`);
  if (/^date(:d)?(:s)?$/.test(p.get('sort') ?? '')) { out.push('sbd:1'); used.add('sort'); }
  if (p.get('searchType') === 'image') {
    const low = (k) => (p.get(k) ?? '').toLowerCase(), add = (k, v) => { if (v) { out.push(v); used.add(k); } };
    add('imgSize', IMAGE_SIZE[low('imgSize')] && `isz:${IMAGE_SIZE[low('imgSize')]}`);
    add('imgType', IMAGE_TYPE[low('imgType')] && `itp:${IMAGE_TYPE[low('imgType')]}`);
    if (p.get('imgDominantColor')) add('imgDominantColor', `ic:specific,isc:${low('imgDominantColor').replace(/[^a-z]/g, '')}`);
    else add('imgColorType', IMAGE_COLOR[low('imgColorType')] && `ic:${IMAGE_COLOR[low('imgColorType')]}`);
    if (/^\(?cc_/.test(p.get('rights') ?? '')) add('rights', 'sur:cl');
  }
  return out.join(',');
}

/** The separate parameters Google had for words and sites, written into the query with the operators both companies take. */
function words(p, used) {
  const take = (k) => { const v = p.get(k)?.trim(); if (v) used.add(k); return v; };
  const q = [take('q')], quote = (s) => `"${s.replaceAll('"', '')}"`;
  const and = take('hq'), exact = take('exactTerms'), not = take('excludeTerms'), or = take('orTerms'), type = take('fileType'), low = take('lowRange'), high = take('highRange'), site = take('siteSearch');
  if (and) q.push(and);
  if (exact) q.push(quote(exact));
  if (not) q.push(...not.split(/\s+/).map((w) => `-${w}`));
  if (or) q.push(`(${or.split(/\s+/).join(' OR ')})`);
  if (type) q.push(`filetype:${type.replace(/^\./, '')}`);
  if (low || high) q.push(`${low ?? ''}..${high ?? ''}`);
  if (site) q.push(`${take('siteSearchFilter')?.toLowerCase() === 'e' ? '-' : ''}site:${site}`);
  // An engine ID can't be looked up any more. Site names in its place keep a search inside those sites.
  const sites = (p.get('cx') ?? '').split(/[\s,;|]+/).filter((s) => /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s)).map((s) => `site:${s}`);
  if (sites.length) { used.add('cx'); q.push(sites.length > 1 ? `(${sites.join(' OR ')})` : sites[0]); }
  return q.filter(Boolean).join(' ');
}

async function ask(send, name, address, headers, body, wait = 30_000) {
  const got = await send(address, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(wait) }).catch(() => null);
  if (!got) throw new Failure(503, `${name} did not answer.`);
  const text = await got.text(); let data; try { data = JSON.parse(text); } catch { data = null; }
  if (got.ok && data) return data;
  const said = `${name}: ${String(data?.message ?? data?.error ?? text).slice(0, 300) || got.status}`;
  throw new Failure(got.status === 402 || got.status === 429 || /not enough credits/i.test(said) ? 429 : got.status === 401 || got.status === 403 ? 401 : got.status < 500 ? 400 : 503, said);
}

const COMPANIES = {
  serper: { name: 'Serper', keys: /^[0-9a-f]{40}$/,
    async find({ q, p, tbs, image, start, num, used, send, key }) {
      const headers = { 'X-API-KEY': key }, more = {};
      for (const k of ['gl', 'hl', 'lr', 'cr', 'filter']) if (p.get(k)) { more[k] = p.get(k); used.add(k); }
      if (/^(active|medium|high)$/i.test(p.get('safe') ?? '')) more.safe = 'active';
      used.add('safe');
      // Google hides the pages' addresses behind google.com/goto?url=... in two cases. Sorting by date is one, so it is left out here.
      // A country together with a language or country filter is the other, and any date range, however wide, prevents that.
      if (/sbd:1$/.test(tbs)) { tbs = tbs.replace(/,?sbd:1$/, ''); used.delete('sort'); }
      if (!tbs && !image && more.gl && (more.lr || more.cr)) tbs = `cdr:1,cd_min:1/1/1990,cd_max:${us(new Date())}`;
      const page = (n) => ask(send, 'Serper', `https://google.serper.dev/${image ? 'images' : 'search'}`, headers, { q, num: 10, page: n, ...(tbs ? { tbs } : {}), ...more });
      const first = Math.ceil(start / 10), last = Math.ceil((start + num - 1) / 10);
      const pages = await Promise.all(first === last ? [page(first)] : [page(first), page(last)]);
      const rows = pages.flatMap((d, i) => (d.images ?? d.organic ?? []).slice(0, 10).map((r, at) => ({ ...r, at: (first + i - 1) * 10 + at + 1 }))).filter((r) => r.at >= start && r.at < start + num);
      // Serper finds the page behind any that are left. It can take 20 seconds.
      const hidden = rows.filter((r) => /^https?:\/\/www\.google\.[a-z.]+\/goto\?/.test(r.link ?? ''));
      if (hidden.length) {
        const real = await ask(send, 'Serper', 'https://google.serper.dev/resolve', headers, { organic: hidden.map((r) => ({ link: r.link })) }, 25_000).catch(() => null);
        real?.organic?.forEach((r, i) => { if (hidden[i] && r.link) hidden[i].link = r.link; });
      }
      return { full: rows.length > 0, rows: rows.map((r) => image ? { title: r.title, link: r.imageUrl, page: r.link, width: r.imageWidth, height: r.imageHeight, thumb: r.thumbnailUrl, thumbWidth: r.thumbnailWidth, thumbHeight: r.thumbnailHeight } : { title: r.title, link: r.link, snippet: r.snippet }) };
    } },
  firecrawl: { name: 'Firecrawl', keys: /^fc-\S+$/,
    async find({ q, p, tbs, image, start, num, used, send, key }) {
      const safe = /^(active|medium|high)$/i.test(p.get('safe') ?? ''); used.add('safe');
      if (p.get('gl')) used.add('gl');
      // It has no page number, so a later page asks for everything up to it and keeps the end.
      const d = await ask(send, 'Firecrawl', 'https://api.firecrawl.dev/v2/search', { authorization: `Bearer ${key}` }, { query: q, limit: start + num - 1, lane: 'instant', highlights: false, sources: [image ? 'images' : 'web'], ...(p.get('gl') ? { country: p.get('gl').toUpperCase() } : {}), ...(safe ? { safe } : {}), ...(tbs ? { tbs } : {}) }, 60_000);
      const rows = (image ? d.data?.images : d.data?.web) ?? [];
      return { full: rows.length >= start + num - 1, rows: rows.slice(start - 1, start - 1 + num).map((r) => image ? { title: r.title, link: r.imageUrl, page: r.url, width: r.imageWidth, height: r.imageHeight, thumb: r.imageUrl } : { title: r.title, link: r.url, snippet: r.description }) };
    } },
};

const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** Google sent each text twice, once with the searched words in bold. */
function bold(text, q) {
  const found = [...new Set(q.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [])].filter((w) => !['or', 'and', 'site', 'filetype'].includes(w)).sort((a, b) => b.length - a.length);
  return found.length ? text.split(new RegExp(`(?<![\\p{L}\\p{N}])(${found.join('|')})(?![\\p{L}\\p{N}])`, 'giu')).map((s, i) => i % 2 ? `<b>${escape(s)}</b>` : escape(s)).join('') : escape(text);
}
const host = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon' };
const DOCUMENT = { pdf: ['application/pdf', 'PDF/Adobe Acrobat'], doc: ['application/msword', 'Microsoft Word'], docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Microsoft Word'], xls: ['application/vnd.ms-excel', 'Microsoft Excel'], xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Microsoft Excel'], ppt: ['application/vnd.ms-powerpoint', 'Microsoft Powerpoint'], pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'Microsoft Powerpoint'] };

const entity = (s) => s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi, (all, d, x, n) => { const c = d ? +d : x ? parseInt(x, 16) : 0; return n ? { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[n.toLowerCase()] : c > 0 && c < 0x110000 ? String.fromCodePoint(c) : all; });

/** The page's own <meta> tags, in the shape Google gave them: one object, lower-case names. */
export function pagemap(html, address) {
  const tags = {}, head = html.slice(0, 200_000).split(/<\/head/i)[0];
  for (const [, inside] of head.matchAll(/<meta\s((?:[^>"']|"[^"]*"|'[^']*'){1,4000})>/gi)) {
    const a = {};
    for (const [, k, x, y, z] of inside.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) a[k.toLowerCase()] ??= x ?? y ?? z;
    const name = (a.property ?? a.name)?.toLowerCase().trim();
    if (name && a.content !== undefined && !(name in tags)) tags[name] = entity(a.content).trim();
  }
  if (!Object.keys(tags).length) return undefined;
  let src; try { src = new URL(tags['og:image'] || tags['og:image:url'] || tags['twitter:image'] || '-', address).href; if (src.endsWith('/-')) src = undefined; } catch { src = undefined; }
  const width = tags['og:image:width'], height = tags['og:image:height'];
  return { ...(src ? { cse_thumbnail: [{ src, ...(width && height ? { width, height } : {}) }] } : {}), metatags: [tags], ...(src ? { cse_image: [{ src }] } : {}) };
}

async function read(address, send, signal) {
  const got = await send(address, { headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': `Mozilla/5.0 (compatible; custom-search-adapter; +${HOME})` }, signal }).catch(() => null);
  if (!got?.ok || !/html/i.test(got.headers.get('content-type') ?? '') || !got.body) { await got?.body?.cancel().catch(() => {}); return undefined; }
  const reader = got.body.getReader(), parts = []; let size = 0, tail = '';
  try {
    while (size < 200_000) {
      const { done, value } = await reader.read(); if (done) break;
      parts.push(value); size += value.length;
      const seen = tail + new TextDecoder('latin1').decode(value); if (/<\/head/i.test(seen)) break; tail = seen.slice(-8);
    }
  } catch { /* a page that stops half way still gives the tags it sent */ }
  reader.cancel().catch(() => {});
  const bytes = new Uint8Array(size); let at = 0; for (const x of parts) { bytes.set(x, at); at += x.length; }
  const charset = (got.headers.get('content-type').match(/charset=["']?([\w-]+)/i) ?? new TextDecoder('latin1').decode(bytes.subarray(0, 4096)).match(/<meta[^>]+charset=["']?([\w-]+)/i))?.[1] ?? 'utf-8';
  let html; try { html = new TextDecoder(charset).decode(bytes); } catch { html = new TextDecoder().decode(bytes); }
  return pagemap(html, got.url || address);
}

/** Google's `fields`: items(title,link),queries/nextPage */
export function pick(value, fields) {
  const parts = []; let depth = 0, from = 0;
  [...fields, ','].forEach((c, i) => { if (c === '(') depth++; else if (c === ')') depth--; else if (c === ',' && !depth) { parts.push(fields.slice(from, i).trim()); from = i + 1; } });
  const keep = (v, spec) => {
    if (Array.isArray(v)) return v.map((x) => keep(x, spec));
    if (v === null || typeof v !== 'object') return v;
    const [, name, path, inside] = spec.match(/^([^/()]+)(?:\/(.+)|\((.*)\))?$/s) ?? [], rest = path ?? inside;
    return Object.fromEntries(Object.entries(v).filter(([k]) => name === '*' || k === name).map(([k, x]) => [k, rest ? pick(x, rest) : x]));
  };
  const merge = (a, b) => Array.isArray(a) && Array.isArray(b) ? a.map((x, i) => merge(x, b[i])) : a && b && typeof a === 'object' && typeof b === 'object' ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, k in a && k in b ? merge(a[k], b[k]) : k in a ? a[k] : b[k]])) : b;
  return parts.filter(Boolean).map((s) => keep(value, s)).reduce(merge, Array.isArray(value) ? value.map(() => ({})) : {});
}

const TEMPLATE = 'https://www.googleapis.com/customsearch/v1?q={searchTerms}&num={count?}&start={startIndex?}&lr={language?}&safe={safe?}&cx={cx?}&sort={sort?}&filter={filter?}&gl={gl?}&cr={cr?}&googlehost={googleHost?}&c2coff={disableCnTwTranslation?}&hq={hq?}&hl={hl?}&siteSearch={siteSearch?}&siteSearchFilter={siteSearchFilter?}&exactTerms={exactTerms?}&excludeTerms={excludeTerms?}&linkSite={linkSite?}&orTerms={orTerms?}&relatedSite={relatedSite?}&dateRestrict={dateRestrict?}&lowRange={lowRange?}&highRange={highRange?}&searchType={searchType}&fileType={fileType?}&rights={rights?}&imgSize={imgSize?}&imgType={imgType?}&imgColorType={imgColorType?}&imgDominantColor={imgDominantColor?}&alt=json';
const ECHO = { c2coff: 'disableCnTwTranslation', googlehost: 'googleHost' };

export async function search({ p, key, send = fetch }) {
  const [company, c] = Object.entries(COMPANIES).find(([, x]) => x.keys.test(key)) ?? [], began = Date.now(), used = new Set(['num', 'start', 'searchType', 'siteSearchFilter']);
  if (!c) throw new Failure(401, 'API key not valid. Put your Serper or Firecrawl API key where the Google key was.');
  const num = Number(p.get('num') || 10), start = p.get('start') === '0' ? 1 : Number(p.get('start') || 1), image = p.get('searchType')?.toLowerCase() === 'image';
  if (!Number.isInteger(num) || num < 1 || num > 10 || !Number.isInteger(start) || start < 1 || start + num > 101) throw new Failure(400, 'Request contains an invalid argument.');
  const q = words(p, used); if (!p.get('q')?.trim() && !q) throw new Failure(400, 'Request contains an invalid argument.');
  if (image) p.set('searchType', 'image');
  const { rows, full } = await c.find({ q, p, tbs: filters(p, used), image, start, num, used, send, key });
  const enough = AbortSignal.timeout(2500);
  const maps = !image && (!p.get('fields') || pick({ items: [{ pagemap: true }] }, p.get('fields')).items?.[0]?.pagemap) ? await Promise.all(rows.map((r) => read(r.link, send, enough))) : [];
  const total = String(rows.length ? start - 1 + rows.length + (full && start + 2 * num <= 101 ? num : 0) : 0), seconds = (Date.now() - began) / 1000, terms = p.get('q') ?? '';
  const query = (startIndex, count) => ({ title: `Google Custom Search - ${terms}`, totalResults: total, searchTerms: terms, count, startIndex, inputEncoding: 'utf8', outputEncoding: 'utf8', safe: p.get('safe') || 'off', cx: p.get('cx') ?? '', ...Object.fromEntries(PARAMS.filter((k) => p.get(k) && !['q', 'num', 'start', 'safe', 'cx'].includes(k)).map((k) => [ECHO[k] ?? k, p.get(k)])) });
  const reply = {
    kind: 'customsearch#search', url: { type: 'application/json', template: TEMPLATE },
    queries: { ...(start > 1 ? { previousPage: [query(Math.max(1, start - num), num)] } : {}), request: [query(start, rows.length)], ...(full && start + 2 * num <= 101 ? { nextPage: [query(start + num, num)] } : {}) },
    context: { title: 'Search' },
    searchInformation: { searchTime: seconds, formattedSearchTime: seconds.toFixed(2), totalResults: total, formattedTotalResults: Number(total).toLocaleString('en-US') },
    ...(rows.length ? { items: rows.map((r, i) => {
      const title = r.title ?? '', link = r.link ?? '', snippet = (image ? r.title : r.snippet) ?? '', ending = link.split(/[?#]/)[0].match(/\.(\w{2,5})$/)?.[1].toLowerCase(), kind = image ? [MIME[ending] ?? 'image/', MIME[ending] ?? 'image/'] : DOCUMENT[ending];
      return { kind: 'customsearch#result', title, htmlTitle: bold(title, terms), link, displayLink: host(image ? r.page : link), snippet, htmlSnippet: bold(snippet, terms), ...(image ? {} : { formattedUrl: link, htmlFormattedUrl: escape(link), ...(maps[i] ? { pagemap: maps[i] } : {}) }), ...(kind ? { mime: kind[0], fileFormat: kind[1] } : {}),
        ...(image ? { image: { contextLink: r.page, height: r.height, width: r.width, thumbnailLink: r.thumb, thumbnailHeight: r.thumbHeight ?? r.height, thumbnailWidth: r.thumbWidth ?? r.width } } : {}) };
    }) } : {}),
  };
  return { company, reply, ignored: PARAMS.filter((k) => p.get(k) && !used.has(k)) };
}

/** Google's path. Some apps add it to an address that already has it. */
const ADDRESS = /^(?:\/customsearch\/v1)+(?:\/siterestrict)?\/?$/;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization', 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-expose-headers': 'x-search-company, x-search-ignored' };

export default {
  async fetch(request, env, ctx, send = fetch) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url), p = url.searchParams;
    if (url.pathname === '/') return Response.redirect(HOME, 302);
    let http = 200, body, extra = {};
    try {
      if (!ADDRESS.test(url.pathname)) throw new Failure(404, 'The address is /customsearch/v1.');
      const key = (p.get('key') ?? request.headers.get('x-goog-api-key') ?? request.headers.get('authorization')?.replace(/^bearer\s+/i, '') ?? '').trim();
      const { company, reply, ignored } = await search({ p, key, send });
      body = p.get('fields') ? pick(reply, p.get('fields')) : reply;
      extra = { 'x-search-company': company, ...(ignored.length ? { 'x-search-ignored': ignored.join(', ') } : {}) };
    } catch (x) { ({ http, body } = x instanceof Failure ? failure(x.code, x.message) : failure(503, 'The search could not be finished.')); }
    const text = JSON.stringify(body, null, p.get('prettyPrint') === 'false' ? 0 : 2), callback = p.get('callback')?.match(/^[\w$.]{1,80}$/)?.[0];
    return new Response(callback ? `// API callback\n${callback}(${text});` : text, { status: callback ? 200 : http, headers: { 'content-type': callback ? 'text/javascript; charset=UTF-8' : 'application/json; charset=UTF-8', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', ...CORS, ...extra } });
  },
};
