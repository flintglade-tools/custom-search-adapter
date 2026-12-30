import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { pagemap, pick } from './worker.js';

const organic = (n, from = 1) => Array.from({ length: n }, (_, i) => ({ title: `Result ${from + i}`, link: `https://example.com/${from + i}`, snippet: 'All about lectures & more', position: i + 1 }));
/** Answers in place of the companies and remembers what each was sent. */
function stand(replies) {
  const seen = [];
  const send = async (address, init = {}) => {
    seen.push({ address, headers: init.headers, body: init.body && JSON.parse(init.body) });
    const r = Object.entries(replies).find(([k]) => address.startsWith(k))?.[1]; const v = typeof r === 'function' ? r(seen.at(-1)) : r;
    return v instanceof Response ? v : Response.json(v ?? {}, { status: v ? 200 : 404 });
  };
  return { seen, get: async (path, headers = {}) => { const r = await worker.fetch(new Request('https://s.test' + path, { headers }), {}, {}, send); return { status: r.status, headers: r.headers, text: await r.clone().text(), json: await r.json().catch(() => null) }; } };
}
const K = 'a'.repeat(40);
const SERPER = 'https://google.serper.dev/search', IMAGES = 'https://google.serper.dev/images', RESOLVE = 'https://google.serper.dev/resolve', FIRE = 'https://api.firecrawl.dev/v2/search';

test('a web search has the fields Google sent', async () => {
  const s = stand({ [SERPER]: { organic: organic(10) } }), r = await s.get(`/customsearch/v1?key=${K}&cx=0123:abc&q=lectures`);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json), ['kind', 'url', 'queries', 'context', 'searchInformation', 'items']);
  assert.equal(r.json.items.length, 10);
  assert.deepEqual(Object.keys(r.json.items[0]), ['kind', 'title', 'htmlTitle', 'link', 'displayLink', 'snippet', 'htmlSnippet', 'formattedUrl', 'htmlFormattedUrl']);
  assert.equal(r.json.items[0].htmlSnippet, 'All about <b>lectures</b> &amp; more');
  assert.equal(typeof r.json.searchInformation.totalResults, 'string');
  assert.equal(r.json.queries.nextPage[0].startIndex, 11);
  assert.equal(r.headers.get('x-search-ignored'), 'cx');
  assert.equal(s.seen[0].headers['X-API-KEY'], K);
  assert.ok(!r.text.includes(K));
});
test('start=0, which Semantic Kernel sends for the first page, is the first page', async () => {
  const s = stand({ [SERPER]: { organic: organic(10) } });
  assert.equal((await s.get(`/customsearch/v1?key=${K}&q=a&num=4&start=0`)).json.queries.request[0].startIndex, 1);
});
test('a start between pages takes the end of one and the beginning of the next', async () => {
  const s = stand({ [SERPER]: ({ body }) => ({ organic: organic(body.page === 1 ? 7 : 10, body.page * 100) }) });
  const r = await s.get(`/customsearch/v1?key=${K}&q=a&start=6&num=10`);
  assert.deepEqual(r.json.items.map((i) => i.title), ['Result 105', 'Result 106', 'Result 200', 'Result 201', 'Result 202', 'Result 203', 'Result 204']);
  assert.equal(r.json.queries.previousPage[0].startIndex, 1);
});
test('Google redirect links become the page address', async () => {
  const rows = organic(3); rows[1].link = 'https://www.google.com/goto?url=CAES';
  const s = stand({ [SERPER]: { organic: rows }, [RESOLVE]: { organic: [{ link: 'https://real.example/page' }] } });
  assert.deepEqual((await s.get(`/customsearch/v1?key=${K}&q=a`)).json.items.map((i) => i.link), ['https://example.com/1', 'https://real.example/page', 'https://example.com/3']);
  assert.deepEqual(s.seen[1].body, { organic: [{ link: 'https://www.google.com/goto?url=CAES' }] });
});
test('separate word and site parameters go into the query', async () => {
  const s = stand({ [SERPER]: { organic: organic(1) } });
  await s.get(`/customsearch/v1?key=${K}&q=a&exactTerms=b+c&excludeTerms=d+e&orTerms=f+g&fileType=pdf&lowRange=1&highRange=5&siteSearch=x.org&siteSearchFilter=e&cx=one.com,two.org/docs`);
  assert.equal(s.seen[0].body.q, 'a "b c" -d -e (f OR g) filetype:pdf 1..5 -site:x.org (site:one.com OR site:two.org/docs)');
});
test('dates and sorting', async () => {
  const s = stand({ [SERPER]: { organic: organic(1) } });
  await s.get(`/customsearch/v1?key=${K}&q=a&sort=date:r:20260105:20260210`); assert.equal(s.seen[0].body.tbs, 'cdr:1,cd_min:1/5/2026,cd_max:2/10/2026');
  await s.get(`/customsearch/v1?key=${K}&q=a&dateRestrict=w2&sort=date`); assert.match(s.seen.findLast((x) => x.body).body.tbs, /^cdr:1,cd_min:\d+\/\d+\/\d{4},cd_max:\d+\/\d+\/\d{4}$/);
  const r = await s.get(`/customsearch/v1?key=${K}&q=a&sort=date&gl=fr&lr=lang_fr`), sent = s.seen.findLast((x) => x.body).body;
  assert.equal(r.headers.get('x-search-ignored'), 'sort'); assert.match(sent.tbs, /^cdr:1,cd_min:1\/1\/1990/); assert.equal(sent.lr, 'lang_fr');
  const f = stand({ [FIRE]: { data: { web: [] } } }); await f.get('/customsearch/v1?key=fc-1&q=a&sort=date'); assert.equal(f.seen[0].body.tbs, 'sbd:1');
});
test('a picture search has the picture block', async () => {
  const s = stand({ [IMAGES]: { images: [{ title: 'Fox', imageUrl: 'https://i.example/fox.png?x=1', imageWidth: 800, imageHeight: 600, thumbnailUrl: 'https://t.example/1', thumbnailWidth: 80, thumbnailHeight: 60, link: 'https://www.example.org/fox' }] } });
  const item = (await s.get(`/customsearch/v1?key=${K}&q=fox&searchType=image&imgSize=HUGE&imgType=photo&imgDominantColor=red`)).json.items[0];
  assert.equal(s.seen[0].body.tbs, 'isz:l,itp:photo,ic:specific,isc:red');
  assert.deepEqual([item.link, item.displayLink, item.mime], ['https://i.example/fox.png?x=1', 'www.example.org', 'image/png']);
  assert.deepEqual(item.image, { contextLink: 'https://www.example.org/fox', height: 600, width: 800, thumbnailLink: 'https://t.example/1', thumbnailHeight: 60, thumbnailWidth: 80 });
});
test('Firecrawl: a later page is the end of a longer list', async () => {
  const s = stand({ [FIRE]: ({ body }) => ({ success: true, data: { web: Array.from({ length: body.limit }, (_, i) => ({ title: `T${i + 1}`, url: `https://e.com/${i + 1}`, description: 'd' })) } }) });
  const r = await s.get('/customsearch/v1?q=a&start=11&num=5&gl=de&hl=de&safe=active', { 'x-goog-api-key': 'fc-1' });
  assert.deepEqual(r.json.items.map((i) => i.title), ['T11', 'T12', 'T13', 'T14', 'T15']);
  assert.deepEqual(s.seen[0].body, { query: 'a', limit: 15, lane: 'instant', highlights: false, sources: ['web'], country: 'DE', safe: true });
  assert.equal(s.seen[0].headers.authorization, 'Bearer fc-1'); assert.equal(r.headers.get('x-search-ignored'), 'hl');
});
test('pagemap comes from the result pages, and a page that fails is left out', async () => {
  const page = '<html><head><meta property="og:title" content="A &amp; B"><meta name=\'Viewport\' content=\'w\'><meta content="/p.jpg" property="og:image"></head><body><meta name="late" content="no">';
  const s = stand({ [SERPER]: { organic: organic(2) }, 'https://example.com/1': () => new Response(page, { headers: { 'content-type': 'text/html' } }), 'https://example.com/2': () => new Response('', { status: 500 }) });
  const { items } = (await s.get(`/customsearch/v1?key=${K}&q=a`)).json;
  assert.deepEqual(items[0].pagemap.metatags, [{ 'og:title': 'A & B', viewport: 'w', 'og:image': '/p.jpg' }]);
  assert.equal(items[1].pagemap, undefined);
  assert.equal(pagemap(page, 'https://example.com/a/b').cse_image[0].src, 'https://example.com/p.jpg');
  assert.equal(pagemap('<p>no tags</p>', 'https://example.com/'), undefined);
  assert.deepEqual(s.seen.filter((x) => x.address.startsWith('https://example.com')).flatMap((x) => Object.keys(x.headers)).filter((h) => /key|auth/i.test(h)), []);
});
test('errors have Google\'s shape', async () => {
  const s = stand({ [SERPER]: () => Response.json({ message: 'Unauthorized.' }, { status: 403 }) });
  const bad = await s.get(`/customsearch/v1?key=${K}&q=a`); assert.equal(bad.status, 400); assert.equal(bad.json.error.details[0].reason, 'API_KEY_INVALID');
  for (const other of ['AIzaSyA', 'tvly-1', 'B'.repeat(24)]) assert.equal((await s.get(`/customsearch/v1?key=${other}&q=a`)).status, 400);
  assert.equal(s.seen.length, 1, 'a key that is neither company\'s is sent nowhere');
  assert.equal((await s.get('/customsearch/v1?q=a')).json.error.code, 400);
  for (const x of ['num=11', 'start=-1', 'start=95', 'num=x']) assert.equal((await s.get(`/customsearch/v1?key=${K}&q=a&${x}`)).json.error.status, 'INVALID_ARGUMENT');
  assert.equal((await stand({ [SERPER]: () => Response.json({ message: 'Not enough credits' }, { status: 400 }) }).get(`/customsearch/v1?key=${K}&q=a`)).status, 429);
  assert.equal((await s.get('/other')).status, 404);
});
test('no results, no items', async () => {
  const r = await stand({ [SERPER]: { organic: [] } }).get(`/customsearch/v1?key=${K}&q=a`); assert.equal('items' in r.json, false); assert.equal(r.json.searchInformation.totalResults, '0');
});
test('fields and callback', async () => {
  const v = { kind: 'k', items: [{ title: 't', link: 'l', pagemap: { metatags: [{ a: 1 }], cse_image: [] } }], queries: { request: [{ count: 1 }], nextPage: [{ startIndex: 11, count: 10 }] } };
  assert.deepEqual(pick(v, 'items(title,pagemap/metatags),queries/nextPage/startIndex'), { items: [{ title: 't', pagemap: { metatags: [{ a: 1 }] } }], queries: { nextPage: [{ startIndex: 11 }] } });
  const s = stand({ [SERPER]: { organic: organic(1) } }), r = await s.get(`/customsearch/v1?key=${K}&q=a&callback=hndlr&fields=items(link)`);
  assert.equal(s.seen.length, 1, 'the result pages are read only when pagemap is wanted');
  assert.match(r.text, /^\/\/ API callback\nhndlr\(\{/); assert.equal(eval(r.text.replace(/^.*\nhndlr/, '')).items[0].link, 'https://example.com/1');
});
