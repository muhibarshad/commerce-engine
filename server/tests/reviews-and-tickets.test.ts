/**
 * Integration tests for reviews and support tickets.
 *
 * They need a throwaway database (never production), for example:
 *   TEST_DATABASE_URL=postgresql://user@localhost:5432/shop_test npm test
 * Without TEST_DATABASE_URL every test is skipped.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import jwt from "jsonwebtoken";

const DB = process.env.TEST_DATABASE_URL;
if (DB) {
  process.env.DATABASE_URL = DB;
  process.env.DIRECT_URL = DB;
}
process.env.JWT_SECRET ||= "test-secret";
process.env.JWT_EXPIRES ||= "1h";

const skip = !DB && "set TEST_DATABASE_URL to run";

let server: Server;
let base = "";
let prisma: any;
const ids = { users: [] as number[], product: 0, conversation: 0 };
const tokens: Record<string, string> = {};

const call = (path: string, init: RequestInit & { as?: string } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.as) headers.authorization = `Bearer ${tokens[init.as]}`;
  return fetch(base + path, { ...init, headers }).then(async (r) => ({
    status: r.status,
    body: await r.json().catch(() => null),
  }));
};

describe("reviews and support tickets", { skip }, () => {
  before(async () => {
    const { default: app } = await import("../app.js");
    ({ default: prisma } = await import("../db.js"));
    const stamp = Date.now();
    const mk = (name: string, role: string) =>
      prisma.user.create({
        data: { name, email: `${name}-${stamp}@test.local`, password: "x", role },
      });
    const [alice, bob, admin] = await Promise.all([
      mk("alice", "user"),
      mk("bob", "user"),
      mk("admin", "admin"),
    ]);
    ids.users = [alice.id, bob.id, admin.id];
    for (const [k, u] of Object.entries({ alice, bob, admin })) {
      tokens[k] = jwt.sign({ id: (u as any).id }, process.env.JWT_SECRET!);
    }
    const product = await prisma.product.create({
      data: { name: `Test shirt ${stamp}`, price: 10, stock: 5, category: "Test", image: "/img/test.png" },
    });
    ids.product = product.id;
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  });

  after(async () => {
    server?.close();
    if (!prisma) return;
    await prisma.review.deleteMany({ where: { productId: ids.product } });
    await prisma.conversation.deleteMany({
      where: { participants: { some: { userId: { in: ids.users } } } },
    });
    await prisma.product.deleteMany({ where: { id: ids.product } });
    await prisma.user.deleteMany({ where: { id: { in: ids.users } } });
    await prisma.$disconnect();
  });

  test("a review is always posted as the logged-in user", async () => {
    const r = await call("/reviews", {
      method: "POST",
      as: "alice",
      body: JSON.stringify({ productId: ids.product, rating: 4, text: " Good ", userId: ids.users[1], isApproved: false }),
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.data.data.userId, ids.users[0]);
    assert.equal(r.body.data.data.isApproved, true);
    assert.equal(r.body.data.data.text, "Good");
  });

  test("other shoppers see the new review, without the reviewer's email", async () => {
    const r = await call(`/products/${ids.product}/reviews`);
    assert.equal(r.status, 200);
    assert.equal(r.body.results, 1);
    assert.equal(r.body.data.data[0].user.email, undefined);
  });

  test("bad ratings and empty text are refused", async () => {
    for (const body of [
      { productId: ids.product, rating: 9, text: "x" },
      { productId: ids.product, rating: 0, text: "x" },
      { productId: ids.product, rating: 5, text: "   " },
    ]) {
      const r = await call("/reviews", { method: "POST", as: "bob", body: JSON.stringify(body) });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  });

  test("a user can't approve or move their own review", async () => {
    const mine = await prisma.review.findFirst({ where: { productId: ids.product, userId: ids.users[0] } });
    const r = await call(`/reviews/${mine.id}`, {
      method: "PATCH",
      as: "alice",
      body: JSON.stringify({ isApproved: false, userId: ids.users[1], rating: 5 }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.data.isApproved, true);
    assert.equal(r.body.data.data.userId, ids.users[0]);
    assert.equal(r.body.data.data.rating, 5);
  });

  test("a hidden review disappears for shoppers but admins still see it", async () => {
    const mine = await prisma.review.findFirst({ where: { productId: ids.product } });
    await call(`/reviews/${mine.id}/status`, { method: "PATCH", as: "admin", body: JSON.stringify({ isApproved: false }) });
    const pub = await call(`/products/${ids.product}/reviews`);
    assert.equal(pub.body.results, 0);
    const sneaky = await call(`/reviews?includePending=true`, { as: "bob" });
    assert.ok(sneaky.body.data.data.every((x: any) => x.isApproved));
    const adm = await call(`/reviews?includePending=true`, { as: "admin" });
    assert.ok(adm.body.data.data.some((x: any) => x.id === mine.id));
  });

  test("a single review never exposes the user's account data", async () => {
    const mine = await prisma.review.findFirst({ where: { productId: ids.product } });
    const r = await call(`/reviews/${mine.id}`);
    assert.equal(r.body.data.data.user.password, undefined);
    assert.equal(r.body.data.data.user.email, undefined);
  });

  test("only the ticket's own customer (or an admin) can read it", async () => {
    const created = await call("/messages/conversations", { method: "POST", as: "alice", body: JSON.stringify({ title: "Help" }) });
    assert.equal(created.status, 201);
    ids.conversation = created.body.data.conversation.id;
    const c = ids.conversation;
    assert.equal((await call(`/messages/conversations/${c}`, { as: "alice" })).status, 200);
    assert.equal((await call(`/messages/conversations/${c}`, { as: "bob" })).status, 404);
    assert.equal((await call(`/messages/conversations/${c}/messages`, { as: "bob" })).status, 404);
    assert.equal((await call(`/messages/conversations/${c}/messages/read`, { method: "POST", as: "bob" })).status, 404);
  });

  test("a customer message shows as unread for support and reopens a closed ticket", async () => {
    const c = ids.conversation;
    await prisma.conversation.update({ where: { id: c }, data: { status: "closed" } });
    const sent = await call(`/messages/conversations/${c}/messages`, {
      method: "POST",
      as: "alice",
      body: JSON.stringify({ content: "Still broken" }),
    });
    assert.equal(sent.status, 201);
    const convo = await prisma.conversation.findUnique({ where: { id: c }, include: { participants: true } });
    assert.equal(convo.status, "open");
    const support = convo.participants.find((p: any) => p.userId !== ids.users[0]);
    const customer = convo.participants.find((p: any) => p.userId === ids.users[0]);
    assert.equal(support.isRead, false);
    assert.equal(customer.isRead, true);
  });
});
