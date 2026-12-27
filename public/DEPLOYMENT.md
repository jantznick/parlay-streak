# Deploying the Marketing Site to Render

This directory contains the static marketing site for Parlay Streak.

## Render Deployment Steps

1. **Go to Render Dashboard**: https://dashboard.render.com

2. **Create New Static Site**:
   - Click "New +" → "Static Site"
   - Connect your Git repository (GitHub/GitLab/Bitbucket)

3. **Configure the Static Site**:
   - **Name**: `parlay-streak-marketing` (or your preferred name)
   - **Branch**: `main` (or your default branch)
   - **Root Directory**: empty (the repo)
   - **Build Command**: `node scripts/build-site.mjs dist-site`
   - **Publish Directory**: `dist-site`

4. **Environment Variables** (read when the site is built; a missing one stops the build):
   - `VITE_API_URL`: the API, `VITE_APP_URL`: the app
   - `VITE_CONTACT_DOMAIN`: the domain of the contact addresses (support@...)

5. **Click "Create Static Site"**

## Alternative: Using render.yaml

If you're using the `render.yaml` file in the root directory, the marketing site service is already configured:

```yaml
# Marketing Site
- type: web
  name: parlay-streak-marketing
  env: static
  buildCommand: node scripts/build-site.mjs dist-site
  staticPublishPath: dist-site
  # envVars: VITE_API_URL, VITE_APP_URL, VITE_CONTACT_DOMAIN
```

When you push to your repository, Render will automatically detect and deploy the static site.

## Custom Domain

After deployment, you can add a custom domain:
1. Go to your static site settings in Render
2. Click "Custom Domains"
3. Add `parlaystreak.com` (or your domain)
4. Follow DNS configuration instructions

## Notes

- The `_redirects` file ensures proper routing for all pages
- All HTML files are in the `public/` directory
- The site uses Tailwind CSS via CDN; the build step only copies the pages and fills in the addresses

