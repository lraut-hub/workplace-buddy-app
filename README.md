# WorkSpace (Bucket 1)

Offline-first Node app for pre-offer site clarity, buddy pairing, and first-month pulse check-ins.

## Run locally

Needs Node 22+ (`node:sqlite`).

```
npm start
```

Open http://localhost:4173. On a phone on the same Wi-Fi, use the `Phone:` URL printed in the terminal.

## Hosting

This is a single Node HTTP process with SQLite on disk. **Render** (web service) fits that. Vercel is a poor fit because serverless functions do not keep a writable SQLite file.
