# Sunday Landing Page

Static marketing site for Sunday — the agent-first coding IDE.

## Preview locally

No build step needed. Any static server works:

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
| `index.html` | Home: WebGL sun hero, 3D editor, pinned horizontal journey, bento features, Sunday Auto models, download, changelog, contact |
| `features.html`, `docs.html`, `learn.html`, `blog.html`, `release-notes.html`, `events.html`, `resources.html`, `privacy.html`, `terms.html` | Inner pages; content only, shell is shared |
| `assets/site.css` | Design system: tokens, nav, footer, motion, home sections, inner-page prose |
| `assets/site.js` | Cursor, page transitions, split-text reveal, magnetic buttons, 3D tilt, scroll-linked editor and journey, terminal typing, TOC scroll-spy |
| `assets/sun.js` | The hero: one fragment shader (ray-traced sun, corona, orbiting agents, perspective grid). No libraries |
| `scripts/shell.mjs` | Stamps the shared head, nav and footer into every page |
| `.nojekyll` | Tells GitHub Pages to serve files as-is |

## Changing the nav or footer

Edit `NAV` / `footer()` in `scripts/shell.mjs`, then:

```sh
node landing/scripts/shell.mjs
```

Bump `VERSION` there when you change `assets/*` so browsers fetch the new files.

## Notes

- **No build, no framework.** Static files; the only external request is Google Fonts (Inter Tight, Instrument Serif, JetBrains Mono).
- **Motion:** every effect respects `prefers-reduced-motion` (the sun renders one still frame, the journey becomes a vertical list). The custom cursor only appears on mouse/trackpad devices.
- **WebGL fallback:** without WebGL the hero shows a CSS gradient sun.
- **Performance:** the shader renders at a capped resolution (~1.6 MP) and pauses when the hero is off-screen or the tab is hidden.
- Keep this directory **out of the release VSIX** — it's marketing, not product.
