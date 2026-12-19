<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/ferret-logo-on-light.svg">
    <img src="assets/brand/ferret-logo.svg" alt="Ferret" width="300">
  </picture>
</p>

<p align="center"><b>Find the stores selling with your photos.</b><br>Ferret searches the web for copycat stores using your product photos, names and words, checks look-alike versions of your domain, and drafts the takedown notices for you to check and send. You host it, with your own search key.</p>

<p align="center">
  <a href="#install-it"><b>Install it</b></a> ·
  <a href="https://amancollective.github.io/ferret/app/">Try the demo</a> ·
  <a href="#how-a-scan-works">How a scan works</a> ·
  <a href="#taking-a-copy-down">Taking a copy down</a>
</p>

![The Ferret dashboard showing a likely copycat store: a product photo matched at 97% even though it's flipped and recoloured, the reasons it was flagged, and a notice ready to check, with the registrar and hosting company's abuse contacts.](docs/example.png)

## What it does

When a product does well, copies follow: a store with your photos, your words and sometimes your name, selling something that isn't yours. Finding them by hand means hours of searching. Ferret does the searching every week and tells you what it found and why.

- **Searches for you.** Using your own Brave Search or SerpApi key, Ferret searches for your product names, distinctive sentences from your descriptions and your brand name, and leaves your own sites out.
- **Matches your photos.** It compares the pictures on each page it finds with your product photos. A copy that's resized, recompressed, recoloured or flipped still matches.
- **Checks look-alike addresses.** Like `yourbrand-outlet.com`, `yourbrand.shop` or `yuorbrand.com`. Those that exist are read like any other page.
- **Says why.** Every finding lists its reasons ("Uses your photo of Vitamin C Serum, 97% match", "Copies your words") and gets a score. Ferret keeps a copy of the page as it read it, with its fingerprint (SHA-256), in case the page changes.
- **Drafts the notice.** A copyright notice (for your photos and words) or a trademark notice (for your name), with your details filled in. Ferret looks up who registered the domain and who hosts it, with their abuse contacts, and says where to report a store built on Shopify, Wix and the like.
- **Never sends anything.** You read the notice, correct it, sign it and send it yourself. Ferret keeps track: new, checking, confirmed copy, notice sent, taken down.
- **Keeps checking.** Scans run weekly or daily by themselves. **Check again** tells you when a page has gone. An optional Slack, Teams or Discord webhook tells you when a new likely copy appears.

[Try the demo](https://amancollective.github.io/ferret/app/) with a made-up skincare brand.

### What it doesn't do

- **It finds leads, not proof.** A photo match or copied sentence is a strong sign, not a verdict. A stockist may be selling your real product with your photos, with your permission. Check every finding before you act.
- **It isn't legal advice.** A takedown notice is a legal statement. If you're not sure the page infringes, ask a lawyer first.
- **It only sees what search engines show.** Ferret doesn't log in to marketplaces, read social media ads or search ad libraries. Copies that only run as ads on Facebook, Instagram or TikTok won't show up.
- **Photo matching is by shape, not meaning.** A copy that's heavily cropped, has a new background, or is a fresh photo of a knock-off product won't match. Copied words and look-alike addresses still catch many of those.

## Install it

You need a search key from [Brave Search API](https://brave.com/search/api/) or [SerpApi](https://serpapi.com). Check their sites for plans and prices. A scan uses up to 12 searches, and you set a monthly limit in Ferret so you're never surprised.

Pick one way to run Ferret:

### On Render

1. Fork this repository on GitHub.
2. In [Render](https://render.com), click **New**, then **Blueprint**, and pick your fork. Render reads `render.yaml` and builds Ferret from its Dockerfile (which includes ffmpeg for photo matching), with a small disk for your findings. The disk needs one of Render's paid plans; on the free plan your findings would be lost each time the app restarts.
3. When Render asks for `FERRET_SEARCH_KEY`, paste your key, or leave it empty and add it later in **Settings**.
4. Open your app's address and sign in. The password is the `FERRET_PASSWORD` value Render made for you, under **Environment**.

### With Docker

```bash
docker build -t ferret .
docker run -d -p 8080:8080 -v ferret-data:/data \
  -e FERRET_PASSWORD='choose-a-long-password' \
  ferret
```

Put it behind HTTPS (for example with Caddy, or your host's own) if it's on a server.

### On your own computer

You need [Node.js](https://nodejs.org) 22 or newer, and [ffmpeg](https://ffmpeg.org/download.html) for photo matching (without it, Ferret searches by words only).

```bash
git clone https://github.com/amancollective/ferret.git
cd ferret
npm start
```

Open [http://localhost:8080](http://localhost:8080). Scheduled scans only run while it's running, so a server is better for keeping watch.

## Set it up

It takes about ten minutes:

1. **Settings:** choose Brave Search or SerpApi, paste your key, and set how many searches Ferret may use each month.
2. **Brand:** your brand name and your own websites (Ferret never reports these). Add a few distinctive sentences from your site, sites to ignore (your real stockists, marketplaces where you sell, press about you), and your details for notices.
3. **Products:** add the products copycats are most likely to take, each with its main photo and, if you like, an unusual sentence from its description.
4. Press **Scan now**. A scan takes a minute or two.

## How a scan works

1. Ferret runs up to 12 searches: each product's name, each product sentence, your brand sentences, and your brand name with words like "outlet" and "sale". Your own sites are left out of every search.
2. It reads each page the searches found (up to 40), and the look-alike domains that exist. It skips social media and the sites you told it to ignore.
3. For each page it compares up to 12 pictures with your product photos, and looks for your brand name, product names and sentences.
4. It scores the page: a matching photo counts most, then copied sentences, a look-alike address, your name in the title, and signs it's a store. Pages scoring 30 or more become findings. 60 or more is a **likely copy**.

Ferret reads pages politely: it says who it is in every request, reads each page once per scan, and never reaches private or internal addresses.

## Taking a copy down

Open a finding and choose **Prepare a notice**:

- **Copyright** is for your photos and your words. Hosts and platforms have set ways to handle these.
- **Trademark** is for your brand name. It's stronger if your trademark is registered; add the number under **Brand**.

Ferret shows where to report the page (a platform's own form, or the hosting company's and registrar's abuse contacts) and drafts the notice. Fill in anything in [brackets], check every word, sign it and send it yourself. Then choose **I've sent it**, and later **Check again** to see if the page is gone.

Contacts come from public registration records (RDAP) and can be out of date. A copyright notice usually includes a statement made under penalty of perjury that you own the work or act for the owner; only send it if that's true.

## Settings

| Setting | What it does |
| --- | --- |
| `FERRET_PASSWORD` | The dashboard password. Needed on any server. Without it, the dashboard only opens on the computer running Ferret. |
| `FERRET_SEARCH_KEY` | Optional. Your search key, instead of entering it in **Settings**. |
| `FERRET_SEARCH_SERVICE` | Optional. `brave` or `serpapi`. |
| `FERRET_SECRET` | Optional. Signs your sign-in cookie. Set a long random value so sign-ins survive restarts. |
| `FERRET_DATA_DIR` | Where everything is kept. Default `./data`. |
| `FERRET_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

Everything stays in the data folder on your server: your products and photos, findings, saved page copies, and your search key (in `config.json`, readable only by the account running Ferret). The search service sees your searches; the sites Ferret reads see a visit from Ferret.

## Making changes

```bash
npm test     # photo matching, safe page reading, scoring, scans (with a pretend search service and pretend stores), notices and the dashboard
```

The scoring is in `src/scan.js`, the searches in `src/search.js` and the notice wording in `src/takedown.js`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Ferret is made by **Aman Dudeja**. If you'd like it set up for your brand, or a fractional CFO for the rest of your finance function, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Ferret is released under the [GNU Affero General Public Licence, version 3](LICENSE). You can use it, change it and run it for your own brand or your clients'. If you offer a changed version to others as a service, you share your changes under the same licence. We chose the AGPL so improvements to how copies are found and reported stay open for every brand.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The brand and stores in the demo are made up. Brave Search, SerpApi, Shopify, Wix, Squarespace, WooCommerce and BigCommerce are trademarks of their owners, and Ferret isn't connected with them. The Ferret name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome, especially from brands using Ferret on real copies. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
