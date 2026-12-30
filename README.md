# Custom Search adapter

Google's Custom Search JSON API, `googleapis.com/customsearch/v1`, [ends on January 1, 2027](https://developers.google.com/custom-search/v1/overview). This takes the same request and returns the same JSON, with [Serper](https://serper.dev/) or [Firecrawl](https://firecrawl.link/zach-beville-flintglade) (affiliate link) doing the search on your own key. Firecrawl pays us a share if you buy a plan after using that link, and takes 10% off your first payment. Serper pays us nothing.

```python
from googleapiclient.discovery import build

service = build("customsearch", "v1", developerKey="your Serper or Firecrawl key", static_discovery=True,
                client_options={"api_endpoint": "http://localhost:8789"})
result = service.cse().list(q="lectures", cx="anything").execute()
print(result["items"][0]["title"])
```

## Run it

You need Node 22 or later.

```
git clone https://github.com/flintglade-tools/custom-search-adapter
cd custom-search-adapter
npm start
```

Then replace `https://www.googleapis.com` with `http://localhost:8789` and your Google key with a key from Serper or Firecrawl. The adapter tells the two apart by how the key looks, and a key that is neither goes nowhere.

Set `PORT` and `HOST` to listen elsewhere. The server has no password of its own, and callers without a valid key get the search company's own refusal. To put it on Cloudflare, run `npx wrangler deploy`. We also run it, free, at `https://custom-search.flintglade-tools.workers.dev`, where your key is passed on and not stored or logged.

[Changes for Node.js, LangChain and plain requests](https://flintglade.com/google-custom-search-api/), with other ways to replace the API.

## Parameters

| Parameter | Serper | Firecrawl |
|---|---|---|
| `q`, `num`, `start` | yes | yes. It has no page numbers, so page 2 costs as much as two searches |
| `exactTerms`, `excludeTerms`, `orTerms`, `hq`, `fileType`, `lowRange`, `highRange`, `siteSearch`, `siteSearchFilter` | written into the query | written into the query |
| `cx` | sites if you put them there: `cx=example.com,docs.example.org` | the same |
| `searchType=image`, `imgSize`, `imgType`, `imgColorType`, `imgDominantColor`, `rights` | yes | yes |
| `dateRestrict`, `sort=date:r:20260101:20260301` | yes | yes |
| `sort=date` | no | yes |
| `gl`, `safe` | yes | yes |
| `hl`, `lr`, `cr`, `filter` | yes | no |
| `linkSite`, `c2coff`, `googlehost`, `relatedSite` | no | no |
| `fields`, `callback`, `prettyPrint` | yes | yes |

The `x-search-ignored` header of a reply lists the parameters that had no effect.

`sort=date` is left out for Serper because the results then carry `google.com/goto` links in place of the pages' addresses. If such a link turns up anyway, the adapter asks Serper for the real one, which can take 20 seconds.

## What differs from Google's reply

- The order is the search company's, and `promotions` never appears.
- `totalResults` says how far you can page from here. Follow `queries.nextPage`. With Serper a page often has 7 to 9 results.
- `pagemap` has `metatags`, `cse_image` and `cse_thumbnail`, read from each result page during the search. A page that refuses or takes longer than 2.5 seconds has none. The thumbnail is the page's own `og:image`. To skip this, ask for `fields` without `pagemap`, such as `fields=items(title,link,snippet)`.
- There is no `cacheId`, and pictures have no `byteSize`. Firecrawl gives no separate thumbnail, so `thumbnailLink` is the picture itself.

If you have a key from Brave, SerpApi, HasData or Tavily, or run SearXNG, use [cse-compat](https://github.com/lewisdonovan/cse-compat).

## Tests

`npm test` checks what each company is sent and what comes back. MIT license.
