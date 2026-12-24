# ร้านทดลอง (trial shop)

The real admin page and the real `swift-handler` code on made-up staff. Data is in memory only and nothing connects to production.

1. Once: `npm install` in this folder.
2. `node tools/trial_shop/server.mjs`, then open http://localhost:18803 (signed in automatically).

The bar at the bottom moves the shop's date forward (clock-ins are added for every active person) or starts again.
Sample people, advances and OT: `seed.mjs`. With the shop running, `node tools/trial_shop/check.mjs monthly,2026-12-01,2026-12-31` prints pay per person.

`node tools/trial_shop/recount.mjs` recounts every slip with separate arithmetic, checks that undecided items stop a close, then resets the shop.
