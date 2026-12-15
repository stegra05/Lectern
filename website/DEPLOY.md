# Deploying Lectern website

The `website/` folder is static HTML/CSS/JS with zero build steps.

- **Primary host:** Cloudflare Pages project `lectern`, served at `https://lectern.stegra05.com/`.
- **Cache rules & CSP:** Defined in `website/_headers`. Keep all HTML free of inline `style=` attributes (`style-src 'self'`).
- **GitHub Pages mirror:** `.github/workflows/pages.yml` deploys `website/` on changes to `main` if enabled.
