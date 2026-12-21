# TEA Online — Free GitHub Pages + Cloud Multiplayer Setup

Everything in this folder (`gh-pages/`) is ready to upload straight to a GitHub repository.
Every file is under 48 MB, so GitHub accepts it directly with no Git LFS needed.

## Step 1 — Host the Website on GitHub Pages (100% Free)
1. Create a new public GitHub repository (e.g. `tea-online`).
2. Upload/push all files from this `gh-pages/` folder to the `main` branch.
3. On GitHub, go to **Settings → Pages → Build and deployment**:
   - Source: **Deploy from a branch**
   - Branch: **main** / **/(root)** → click **Save**.
4. Wait ~1 minute. Your simulator is now live at:
   `https://<your-username>.github.io/tea-online/`
   - **Play Solo (Bots)** works immediately!

## Step 2 — Host the Free 24/7 Cloud Multiplayer Server on Render.com (No PC Hosting!)
1. Go to https://render.com and sign in with GitHub (Free tier, no credit card needed).
2. Click **New + → Web Service** → connect your `tea-online` GitHub repo.
3. Settings:
   - **Runtime:** Docker
   - **Dockerfile Path:** `server/Dockerfile`
   - **Instance Type:** Free
4. Click **Create Web Service**. Render builds and starts your server automatically and gives you a permanent URL like:
   `https://tea-online-server.onrender.com`

## Step 3 — Link Your Website to Your Cloud Server (One-Time)
1. In your GitHub repo, edit `config.json` and paste your Render URL:
   ```json
   {
     "serverUrl": "wss://tea-online-server.onrender.com"
   }
   ```
2. Commit the change.

## Done! How You & Your Friends Play
- Send your friends `https://<your-username>.github.io/tea-online/` (or click **Copy Invite Link** at the top right).
- **Solo:** Click **Play Solo (Bots)** — instant, 100% in browser.
- **Multiplayer:** Everyone clicks **Play Online** — first person in becomes **Leader** (picks Phase/Drill/Mode/Speed and hits Start Pull); everyone else picks their role/job and joins!
  *(Note: Render's free server sleeps after 15 min of nobody playing, so the very first click of the night takes ~25s to wake it up, then it stays instant all night.)*
