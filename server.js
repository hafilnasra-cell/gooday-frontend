const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT || 3000);
const DATABASE_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(__dirname, "data", "goodday.sqlite");
const MAX_BODY_BYTES = 64 * 1024;
const FREE_SHIPPING_THRESHOLD = 50;
const SHIPPING_FEE = 5;
const INITIAL_PRODUCTS = [
  { id: 1, name: "The Everyday Case", category: "Cases", price: 28, color: "Sage", badge: "BESTSELLER", image: "photo-1511707171634-5f897ff02aa9" },
  { id: 2, name: "Cloud Nine Earbuds", category: "Audio", price: 54, color: "Cloud", badge: "A LITTLE NEW", image:"photo-1698244244114-b0eb90869056" },
  { id: 3, name: "Pocket Power Bank", category: "Charging", price: 36, color: "Butter", badge: "", image: "photo-1698244244114-b0eb90869056photo" },
  { id: 4, name: "Loop & Go Strap", category: "Everyday", price: 18, color: "Terracotta", badge: "", image: "photo-1606041011872-596597976b25" },
  { id: 5, name: "Soft Touch Case", category: "Cases", price: 32, color: "Oat", badge: "", image: "photo-1512499617640-c74ae3a7" },
  { id: 6, name: "The Daily Headphones", category: "Audio", price: 68, color: "Moss", badge: "FEEL-GOOD PICK", image: "photo-1512499617640-c74ae3a79d37" },
  { id: 7, name: "Tangle-Free Cable Set", category: "Charging", price: 16, color: "Lilac", badge: "", image: "photo-1583394838336-acd977736f90" },
  { id: 8, name: "Mini Carry Pouch", category: "Everyday", price: 24, color: "Peach", badge: "", image: "photo-1544816155-12df9643f363" },
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function openDatabase(databasePath) {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      price INTEGER NOT NULL CHECK (price >= 0),
      color TEXT NOT NULL,
      badge TEXT NOT NULL DEFAULT '',
      image TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reference TEXT NOT NULL UNIQUE,
      customer_name TEXT NOT NULL,
      email TEXT NOT NULL,
      address TEXT NOT NULL,
      city TEXT NOT NULL,
      postcode TEXT NOT NULL,
      subtotal INTEGER NOT NULL,
      shipping INTEGER NOT NULL,
      total INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'demo_order_placed',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      product_name TEXT NOT NULL,
      unit_price INTEGER NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0)
    );
    CREATE TABLE IF NOT EXISTS newsletter_subscribers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
  `);

  const insertProduct = db.prepare(`
    INSERT INTO products (id, name, category, price, color, badge, image)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `);
  for (const product of INITIAL_PRODUCTS) {
    insertProduct.run(product.id, product.name, product.category, product.price, product.color, product.badge, product.image);
  }

  return db;
}

function sendJson(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(value));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    request.on("data", chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, "Request body is too large."));
        request.resume();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (size > MAX_BODY_BYTES) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "Request body must be valid JSON."));
      }
    });
    request.on("error", reject);
  });
}

function requiredText(value, label, maxLength) {
  if (typeof value !== "string") throw new HttpError(400, `${label} is required.`);
  const result = value.trim();
  if (!result || result.length > maxLength) throw new HttpError(400, `${label} must be between 1 and ${maxLength} characters.`);
  return result;
}

function createOrder(db, body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Order details are required.");
  const customer = body.customer;
  if (!customer || typeof customer !== "object" || Array.isArray(customer)) throw new HttpError(400, "Delivery details are required.");

  const name = requiredText(customer.name, "Name", 120);
  const email = requiredText(customer.email, "Email", 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Enter a valid email address.");
  const address = requiredText(customer.address, "Address", 240);
  const city = requiredText(customer.city, "City", 120);
  const postcode = requiredText(customer.postcode, "Postal code", 32);

  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 50) {
    throw new HttpError(400, "An order must contain between 1 and 50 product lines.");
  }

  const productQuery = db.prepare("SELECT id, name, price FROM products WHERE id = ? AND active = 1");
  const lines = new Map();
  for (const item of body.items) {
    const productId = Number(item && item.productId);
    const quantity = Number(item && item.quantity);
    if (!Number.isSafeInteger(productId) || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new HttpError(400, "Each order item needs a valid product and a quantity from 1 to 99.");
    }

    const product = productQuery.get(productId);
    if (!product) throw new HttpError(400, "One of the selected products is unavailable.");
    const existing = lines.get(productId);
    if (existing) existing.quantity += quantity;
    else lines.set(productId, { ...product, quantity });
    if (lines.get(productId).quantity > 99) throw new HttpError(400, "A product quantity cannot exceed 99.");
  }

  const orderLines = [...lines.values()];
  const subtotal = orderLines.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const shipping = subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : SHIPPING_FEE;
  const total = subtotal + shipping;
  const reference = `GD-${randomBytes(4).toString("hex").toUpperCase()}`;
  const createdAt = new Date().toISOString();
  let orderId;

  db.exec("BEGIN IMMEDIATE");
  try {
    const orderResult = db.prepare(`
      INSERT INTO orders (reference, customer_name, email, address, city, postcode, subtotal, shipping, total, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(reference, name, email, address, city, postcode, subtotal, shipping, total, createdAt);
    orderId = Number(orderResult.lastInsertRowid);

    const insertLine = db.prepare(`
      INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const item of orderLines) insertLine.run(orderId, item.id, item.name, item.price, item.quantity);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return {
    id: orderId,
    reference,
    status: "demo_order_placed",
    paymentStatus: "not_processed",
    currency: "USD",
    subtotal,
    shipping,
    total,
    createdAt,
    items: orderLines.map(item => ({
      productId: item.id,
      name: item.name,
      unitPrice: item.price,
      quantity: item.quantity
    }))
  };
}

async function handleRequest(request, response, db) {
  const url = new URL(request.url, "http://localhost");
  const { pathname } = url;

  if (request.method === "GET" && pathname === "/api/health") {
    return sendJson(response, 200, { status: "ok" });
  }

  if (request.method === "GET" && pathname === "/api/products") {
    const strapiUrl = (process.env.STRAPI_URL || "https://strapi-backend-production-392f73da.up.railway.app").replace(/\/$/, "");

    try {
      const strapiResponse = await fetch(`${strapiUrl}/api/products?pagination[pageSize]=100&sort=id:asc`);
      if (!strapiResponse.ok) throw new Error(`Strapi responded ${strapiResponse.status}`);
      const json = await strapiResponse.json();

      const products = json.data.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        price: p.price,
        color: p.color,
        badge: p.badge || "",
        image: p.image,
      }));

      return sendJson(response, 200, products);
    } catch (error) {
      console.error("Strapi fetch failed, using local database:", error.message);
      const products = db.prepare(`
        SELECT id, name, category, price, color, badge, image
        FROM products
        WHERE active = 1
        ORDER BY id
      `).all();
      return sendJson(response, 200, products);
    }
  }

  if (request.method === "POST" && pathname === "/api/orders") {
    const order = createOrder(db, await readJson(request));
    return sendJson(response, 201, order);
  }

  if (request.method === "POST" && pathname === "/api/newsletter") {
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Email address is required.");
    const email = requiredText(body.email, "Email", 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Enter a valid email address.");
    const result = db.prepare(`
      INSERT INTO newsletter_subscribers (email, created_at)
      VALUES (?, ?)
      ON CONFLICT(email) DO NOTHING
    `).run(email, new Date().toISOString());
    return sendJson(response, result.changes === 1 ? 201 : 200, {
      subscribed: true,
      alreadySubscribed: result.changes === 0
    });
  }

  if (request.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
    const html = fs.readFileSync(path.join(__dirname, "index.html"));
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin"
    });
    return response.end(html);
  }

  if (request.method === "GET" && pathname === "/favicon.ico") {
    response.writeHead(204);
    return response.end();
  }

  return sendJson(response, 404, { error: "Not found." });
}

function createStoreServer(options = {}) {
  const db = openDatabase(options.databasePath || DATABASE_PATH);
  const server = http.createServer((request, response) => {
    handleRequest(request, response, db).catch(error => {
      if (error instanceof HttpError) return sendJson(response, error.status, { error: error.message });
      console.error("Request failed.", error);
      if (!response.headersSent) sendJson(response, 500, { error: "The server could not complete this request." });
      else response.destroy();
    });
  });
  server.on("close", () => db.close());
  return server;
}

if (require.main === module) {
  const server = createStoreServer();
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Goodday store running at http://127.0.0.1:${PORT}`);
    console.log(`SQLite database: ${DATABASE_PATH}`);
  });
}

module.exports = { createStoreServer };
