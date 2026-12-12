# Sunday Landing Page

Static marketing site for Sunday — the agent-first coding IDE.

## Preview locally

The committed pages are ready to serve. Any static server works:

```sh
# Python
cd landing && python3 -m http.server 8080

# Node
cd landing && npx serve .

# Or just open index.html directly (file:// works too)
```

Then visit `http://localhost:8080`.

## Deploy to GitHub Pages

### Option A — automatic (recommended)

Add `.github/workflows/landing.yml`:

```yaml
name: Deploy landing page
on:
  push:
    branches: [main]
    paths: ['landing/**', '.github/workflows/landing.yml']
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.d.outputs.page_url }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/upload-pages-artifact@v3
        with:
          path: landing
      - id: d
        uses: actions/deploy-pages@v4
```

Then in repo **Settings → Pages → Source**, choose **GitHub Actions**.

The site will be live at `https://vivek492005.github.io/Sunday/`.

### Option B — manual

```sh
# From repo root, publish landing/ to the gh-pages branch
git subtree push --prefix landing origin gh-pages
```

Then set Pages source to the `gh-pages` branch.

### Custom domain (optional)

1. Add a `CNAME` file in `landing/` containing your domain (e.g. `sunday-ide.dev`).
2. In your DNS, add a `CNAME` record → `vivek492005.github.io`.
3. In repo Settings → Pages, enforce HTTPS.

## Files

| File | Purpose |
|---|---|
| `src/*.html` | Page sources: the content of each page, with a `<!--meta {...} -->` header |
| `src/_privacy.body`, `src/_terms.body` | Legal text, kept verbatim and wrapped in the legal layout |
| `*.html` | **Generated** by `scripts/build.mjs` — edit `src/`, not these |
| `blog.html`, `learn.html`, `events.html`, `resources.html`, `release-notes.html` | Generated redirect stubs so old links keep working |
| `assets/site.css` | Design system v2: tokens, shell, home sections, inner-page components |
| `assets/site.js` | Curtain transitions, cursor, split-text reveal, scroll effects, device demo, scroll-spy, copy buttons, switchers |
| `assets/sun.js` | The hero: one fragment shader (sunset over contour terrain). No libraries |
| `scripts/build.mjs` | Wraps every page source in the shared head, nav and footer |
| `.nojekyll` | Tells GitHub Pages to serve files as-is |

## Editing pages

Edit a file in `src/` (or the nav/footer in `scripts/build.mjs`), then:

```sh
node landing/scripts/build.mjs
```

Commit both the source and the generated page. Asset URLs carry a content hash, so browsers fetch new CSS/JS automatically.

## Notes

- **No framework.** A small Node script assembles static files; the only external request is Google Fonts (Inter Tight, Instrument Serif, JetBrains Mono).
- **Motion:** every effect respects `prefers-reduced-motion` (the sun renders one still frame and scroll effects are off). The custom cursor only appears on mouse/trackpad devices.
- **WebGL fallback:** without WebGL the hero shows a CSS gradient sun.
- **Performance:** the shader renders at a capped resolution (~1.6 MP) and pauses when the hero is off-screen or the tab is hidden.
- Keep this directory **out of the release VSIX** — it's marketing, not product.
