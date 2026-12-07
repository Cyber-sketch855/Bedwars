# Bed Wars

A Minecraft-style Bed Wars and Skyblock game that runs in the browser.

## Run it on Render
1. Put these files in a GitHub repo: `server.js`, `package.json`, `package-lock.json`, `README.md` and the `public` folder with `index.html` inside.
2. On Render: **New + → Web Service**, pick the repo.
3. Settings: Runtime **Node**, Build Command `npm install`, Start Command `npm start`, Root Directory empty.
4. Open the `.onrender.com` link. Friends open the same link, press **Play with friends**, one creates a party and the others join.

## Run it on your computer
`npm install` then `npm start`, and open http://localhost:3000

## Updating the game
Replace `public/index.html` with the new version and commit. Render redeploys by itself.
