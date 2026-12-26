# application/client

The web client: React 19, Vite, TypeScript, TanStack Query and React Router. It talks to `application` under `/api`
on the same origin (the Vite dev server proxies it), keeps the access token in memory only, and renews it from the
HttpOnly refresh cookie. Visual direction: soft tactile, with warm tokens for a light and a dark look. The toggle
in the sidebar and on the sign-in page switches them; `public/theme.js` applies the saved choice before first paint.

```bash
npm run dev -w application/client    # http://localhost:5173, needs application on :8080
npm run build -w application/client  # dist/, which the API image serves
```
