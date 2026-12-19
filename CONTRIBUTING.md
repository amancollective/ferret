# Contributing to Ferret

Thanks for helping. Ferret helps brands find copies of their work and ask for them to come down. Changes that keep its findings accurate, its notices fair and the decision to send with the brand are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Ferret uses only what comes with Node. To compare photos it needs ffmpeg on the same computer.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # run the tests (they use a pretend search service and pretend stores)
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the dashboard and its API, and the scan schedule. |
| `src/scan.js` | A scan: searches, reads each page it finds, scores it and records findings. |
| `src/search.js` | Talks to Brave Search or SerpApi with your key. |
| `src/page.js` | Reads a page safely: public addresses only, size and time limits. |
| `src/photos.js` | Compares photos by their shape, so a resized, recoloured or mirrored copy still matches. |
| `src/lookalikes.js` | Makes look-alike versions of your domain names and checks which exist. |
| `src/takedown.js` | Finds who hosts a copy and drafts the notice. |
| `src/store.js` | Your brand, products, findings and settings, kept as JSON files. |
| `site/app/` | The dashboard, and the demo. |
| `test/` | Tests using Node's built-in test runner, a pretend search service and pretend stores. |

## Guidelines

- **The brand decides.** Ferret finds and drafts; it never sends a notice or contacts anyone by itself.
- **Evidence, not guesses.** Every finding says why it was flagged, and keeps what the page showed when Ferret read it.
- **Polite to other sites.** Ferret reads a page only when a search found it or it's a look-alike of your own domain, says who it is, and never reaches private addresses.
- **No dependencies.** The server uses only Node, plus ffmpeg for photos; the pages use only the browser.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
