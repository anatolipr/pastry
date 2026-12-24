# Pastry Bridge

A web page that shares clipboard text between two devices, live at
<https://pastry.scaffoldify.com>. It is independent of
the Pastry desktop app and has its own dependencies and deploy.

1. Open the page on one device.
2. Scan its QR code, or open the same link, on the other device.
3. Press **Paste & send**, or press Cmd/Ctrl+V outside the text box.
4. Press **Copy** on the other device if its browser did not copy automatically.

## How it works

One Cloudflare Worker serves the page and relays messages. Each link maps to a
Durable Object that connects at most two devices over WebSockets.

- The link's `#fragment` holds a random secret, which browsers do not send to
  the server. The page derives the room id and an AES-256-GCM key from it.
- The relay sees the room id and ciphertext only, and stores no messages.
- Anyone with the link can join if a slot is free, so treat it as a password.
  Press **New link** to stop using an old one.
- The relay disconnects both devices after an hour without use. The link itself
  does not expire.
- Text only, up to 1 MB per message.

## Develop

```bash
npm install
npm run dev        # http://localhost:8787
npm test           # needs `npm run dev` running, or set BRIDGE_URL
npm run typecheck
npm run deploy     # needs `npx wrangler login`
```
