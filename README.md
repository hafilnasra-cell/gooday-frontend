# goodday store

A small full-stack mobile accessories storefront. The frontend is served by a Node.js HTTP server; products, orders, and newsletter subscriptions are stored in SQLite.

## Run locally

1. Install Node.js 22.5 or later.
2. From this folder, run `npm start`.
3. Open <http://127.0.0.1:3000>.

No npm packages need to be installed. The SQLite database is created automatically at `data/goodday.sqlite`. Set `PORT` or `DB_PATH` to use a different port or database file.

Run the backend tests with `npm test`.

## API

- `GET /api/health` — server status
- `GET /api/products` — available products
- `POST /api/orders` — validate and save a demo order
- `POST /api/newsletter` — save a newsletter subscription

The backend calculates prices and shipping from its product database; it does not trust prices sent by the browser. The cart is kept in the browser, while completed orders and newsletter signups are saved in SQLite.

## Payments

Checkout currently creates a **demo order only**. It does not charge a card, send email, or arrange shipping. To accept real payments, connect a payment provider (for example Razorpay or Stripe) using merchant credentials stored in environment variables; never place secret keys in frontend code.
