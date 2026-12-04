# Crime-free News

RNZ and NZ Herald headlines with crime stories filtered out, laid out for phones. Paywalled (Herald Premium) stories are left out.

## Run

```
node server.js
```

Open http://localhost:3000 on this computer. To use it on your phone, connect the phone to the same Wi-Fi and open the "On your phone" address the server prints (for example `http://192.168.1.20:3000`). If it won't load, allow Node through Windows Firewall for private networks. In the phone browser, use "Add to Home Screen" to get an app icon.

## Hosting (GitHub Pages)

`.github/workflows/publish.yml` runs `node build.js` every 15 minutes. That fetches and filters the headlines, writes `public/stories.json`, and publishes the `public/` folder to GitHub Pages. To refresh it immediately, open the repository's **Actions** tab, pick **Publish** and click **Run workflow**.

GitHub turns off scheduled workflows in a repository that's had no commits for 60 days. If the site stops updating, re-enable the workflow from the Actions tab.

## How the filter works

`server.js` pulls 11 RNZ and 12 NZ Herald feeds, removes duplicates, drops anything older than 30 days, and hides a story if:
- it's in RNZ's `crime-and-justice` section, or
- its headline or summary contains a word from `CRIME_WORDS` (police, court, murder, assault, and so on).

The Herald's feeds don't say which stories are paywalled, so the server opens each Herald article once, checks whether the page marks it as not free, and remembers the answer.

To hide more or fewer stories, edit `CRIME_WORDS`. A trailing `*` matches any ending (`stab*` matches stabbed and stabbing). Feeds are cached for 10 minutes.
