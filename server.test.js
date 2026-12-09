const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const { createStoreServer } = require("./server");

test("store API serves products and persists validated orders and newsletter signups", async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "goodday-store-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  const server = createStoreServer({ databasePath });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const health = await fetch(`${baseUrl}/api/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });

  const productsResponse = await fetch(`${baseUrl}/api/products`);
  const products = await productsResponse.json();
  assert.equal(productsResponse.status, 200);
  assert.equal(products.length, 8);

  const invalidOrder = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ customer: { name: "Test", email: "not-an-email" }, items: [{ productId: 1, quantity: 1 }] })
  });
  assert.equal(invalidOrder.status, 400);

  const orderResponse = await fetch(`${baseUrl}/api/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      customer: {
        name: "Test Shopper",
        email: "shopper@example.com",
        address: "12 Demo Street",
        city: "Chennai",
        postcode: "600001"
      },
      items: [{ productId: 1, quantity: 2, price: 0 }]
    })
  });
  const order = await orderResponse.json();
  assert.equal(orderResponse.status, 201);
  assert.equal(order.subtotal, 56);
  assert.equal(order.shipping, 0);
  assert.equal(order.total, 56);
  assert.equal(order.paymentStatus, "not_processed");
  assert.match(order.reference, /^GD-[0-9A-F]{8}$/);

  const signup = email => fetch(`${baseUrl}/api/newsletter`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email })
  });
  assert.equal((await signup("hello@example.com")).status, 201);
  const duplicateResponse = await signup("HELLO@example.com");
  assert.equal(duplicateResponse.status, 200);
  assert.equal((await duplicateResponse.json()).alreadySubscribed, true);

  const db = new DatabaseSync(databasePath);
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM orders").get().count, 1);
    assert.equal(db.prepare("SELECT total FROM orders WHERE reference = ?").get(order.reference).total, 56);
    assert.equal(db.prepare("SELECT quantity FROM order_items WHERE order_id = ?").get(order.id).quantity, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM newsletter_subscribers").get().count, 1);
  } finally {
    db.close();
  }
});
