import { Request, Response, NextFunction } from "express";
import Anthropic from "@anthropic-ai/sdk";
import { Prisma } from "@prisma/client";
import prisma from "../db.js";
import AppError from "../utils/appError.js";
import {
  calculateDiscountedPrice,
  getCategoryDiscountMap,
  getRatingMap,
  getRatingStats,
} from "../utils/productStats.js";

/**
 * AI shopping assistant.
 *
 * Shoppers chat with Claude, which searches the live catalogue through the
 * tools below and picks products to show as cards. Without an
 * ANTHROPIC_API_KEY (or if the API call fails) the endpoint falls back to a
 * plain keyword search, so the chat window still returns products.
 */

// Set ASSISTANT_MODEL to use another Claude model.
const MODEL = process.env.ASSISTANT_MODEL || "claude-sonnet-5-5";
const MAX_TOOL_ROUNDS = 5;
const MAX_HISTORY = 20;
const MAX_MESSAGE_CHARS = 1000;
const MAX_CARDS = 6;

let client: Anthropic | null = null;
const getClient = (): Anthropic | null => {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  // One retry and a 30 second cap keep a slow API from leaving shoppers waiting
  if (!client) client = new Anthropic({ maxRetries: 1, timeout: 30_000 });
  return client;
};

// Only products a shopper can buy
const publicVisibility = { isArchived: false, stock: { gt: 0 } };

type ChatTurn = { role: "user" | "assistant"; content: string };

export interface AssistantProduct {
  id: number;
  name: string;
  image: string;
  category: string;
  price: number;
  discountedPrice: number;
  discountPercent: number;
  averageRating: number;
  reviewCount: number;
}

// ---------- catalogue helpers ----------

const toCards = async (
  products: {
    id: number;
    name: string;
    image: string;
    category: string;
    price: number;
    discountPercent: number | null;
  }[]
): Promise<AssistantProduct[]> => {
  const ids = products.map((p) => p.id);
  const [discounts, ratings] = await Promise.all([
    getCategoryDiscountMap(),
    getRatingMap(ids),
  ]);
  return products.map((p) => {
    const price = calculateDiscountedPrice(p, discounts);
    const rating = getRatingStats(ratings, p.id);
    return {
      id: p.id,
      name: p.name,
      image: p.image,
      category: p.category,
      price: price.originalPrice,
      discountedPrice: price.discountedPrice,
      discountPercent: price.discountPercent,
      averageRating: rating.averageRating,
      reviewCount: rating.reviewCount,
    };
  });
};

const cardSelect = {
  id: true,
  name: true,
  image: true,
  category: true,
  price: true,
  discountPercent: true,
} as const;

const keywordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter((w) => w.length > 2)
    .slice(0, 6);

interface SearchInput {
  query?: string;
  category?: string;
  min_price?: number;
  max_price?: number;
  on_sale?: boolean;
  sort?: "relevance" | "price_asc" | "price_desc" | "rating" | "newest";
  limit?: number;
}

const searchProducts = async (input: SearchInput) => {
  const words = keywordsOf(input.query || "");
  const limit = Math.min(Math.max(Math.floor(Number(input.limit)) || 8, 1), 12);
  const minPrice = Number(input.min_price);
  const maxPrice = Number(input.max_price);

  // Final price after the product's own discount, or its category's.
  // Same rule as calculateDiscountedPrice, done in SQL so price filters and
  // sorting cover the whole catalogue.
  const effDiscount = Prisma.sql`(CASE WHEN COALESCE(p."discountPercent", 0) > 0
    THEN p."discountPercent" ELSE COALESCE(c."discountPercent", 0) END)`;
  const effPrice = Prisma.sql`ROUND((p.price * (1 - ${effDiscount} / 100))::numeric, 2)`;

  const conditions: Prisma.Sql[] = [Prisma.sql`p."isArchived" = false`, Prisma.sql`p.stock > 0`];
  if (words.length) {
    const like = words.map((w) => {
      const pattern = `%${w}%`;
      return Prisma.sql`(p.name ILIKE ${pattern} OR p.description ILIKE ${pattern} OR p.category ILIKE ${pattern})`;
    });
    conditions.push(Prisma.sql`(${Prisma.join(like, " OR ")})`);
  }
  if (input.category) {
    conditions.push(Prisma.sql`LOWER(p.category) = LOWER(${String(input.category)})`);
  }
  if (Number.isFinite(minPrice)) conditions.push(Prisma.sql`${effPrice} >= ${minPrice}`);
  if (Number.isFinite(maxPrice)) conditions.push(Prisma.sql`${effPrice} <= ${maxPrice}`);
  if (input.on_sale) conditions.push(Prisma.sql`${effDiscount} > 0`);

  const relevance = words.length
    ? Prisma.join(
        words.map((w) => {
          const pattern = `%${w}%`;
          return Prisma.sql`(CASE WHEN p.name ILIKE ${pattern} THEN 2 ELSE 0 END)
            + (CASE WHEN p.category ILIKE ${pattern} THEN 1 ELSE 0 END)`;
        }),
        " + "
      )
    : null;

  const byRating = input.sort === "rating";
  const ratingJoin = byRating
    ? Prisma.sql`LEFT JOIN (
        SELECT "productId", AVG(rating) AS avg_rating, COUNT(*) AS n
        FROM "Review" WHERE "isApproved" = true GROUP BY "productId"
      ) r ON r."productId" = p.id`
    : Prisma.empty;

  let orderBy: Prisma.Sql;
  switch (input.sort) {
    case "price_asc":
      orderBy = Prisma.sql`${effPrice} ASC, p.id DESC`;
      break;
    case "price_desc":
      orderBy = Prisma.sql`${effPrice} DESC, p.id DESC`;
      break;
    case "rating":
      orderBy = Prisma.sql`COALESCE(r.avg_rating, 0) DESC, COALESCE(r.n, 0) DESC, p.id DESC`;
      break;
    case "newest":
      orderBy = Prisma.sql`p."createdAt" DESC, p.id DESC`;
      break;
    default:
      orderBy = relevance
        ? Prisma.sql`(${relevance}) DESC, p.id DESC`
        : Prisma.sql`p.id DESC`;
  }

  const where = Prisma.join(conditions, " AND ");
  const [rows, countRows] = await Promise.all([
    prisma.$queryRaw<{ id: number }[]>`
      SELECT p.id FROM "Product" p
      LEFT JOIN "Category" c ON c.name = p.category
      ${ratingJoin}
      WHERE ${where}
      ORDER BY ${orderBy}
      LIMIT ${limit}`,
    prisma.$queryRaw<{ total: bigint }[]>`
      SELECT COUNT(*) AS total FROM "Product" p
      LEFT JOIN "Category" c ON c.name = p.category
      WHERE ${where}`,
  ]);

  const products = await getProductsByIds(rows.map((r) => r.id), limit);
  return { total: Number(countRows[0]?.total ?? 0), products };
};

const getProductDetails = async (productId: number) => {
  const product = await prisma.product.findFirst({
    where: { id: productId, ...publicVisibility },
    select: {
      ...cardSelect,
      description: true,
      stock: true,
      sizeEnabled: true,
      sizes: { select: { size: true, stock: true } },
    },
  });
  if (!product) return null;
  const [card] = await toCards([product]);
  const reviews = await prisma.review.findMany({
    where: { productId, isApproved: true, NOT: { text: "" } },
    select: { rating: true, text: true },
    orderBy: { createdAt: "desc" },
    take: 3,
  });
  return {
    ...card,
    description: product.description,
    inStock: product.stock,
    sizes: product.sizeEnabled ? product.sizes : undefined,
    recentReviews: reviews,
  };
};

const listCategories = async () => {
  const categories = await prisma.category.findMany({
    select: { name: true, discountPercent: true },
    orderBy: { name: "asc" },
  });
  return categories.map((c) => ({
    name: c.name,
    discountPercent: c.discountPercent || 0,
  }));
};

const getProductsByIds = async (ids: number[], max = MAX_CARDS) => {
  const unique = [...new Set(ids)].slice(0, max);
  if (unique.length === 0) return [];
  const rows = await prisma.product.findMany({
    where: { id: { in: unique }, ...publicVisibility },
    select: cardSelect,
  });
  const cards = await toCards(rows);
  // Keep the order the assistant chose
  return unique
    .map((id) => cards.find((c) => c.id === id))
    .filter((c): c is AssistantProduct => Boolean(c));
};

// ---------- Claude tools ----------

const tools: Anthropic.Tool[] = [
  {
    name: "search_products",
    description:
      "Search the store's in-stock products. Use it before recommending anything. Prices are final prices after discounts, in US dollars.",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Keywords, e.g. 'black hoodie' or 'running shoes'. Leave out to browse.",
        },
        category: { type: "string", description: "Exact category name from list_categories." },
        min_price: { type: "number" },
        max_price: { type: "number" },
        on_sale: { type: "boolean", description: "Only discounted products." },
        sort: {
          type: "string",
          enum: ["relevance", "price_asc", "price_desc", "rating", "newest"],
        },
        limit: { type: "integer", description: "1 to 12, default 8." },
      },
    },
  },
  {
    name: "get_product_details",
    description:
      "Full details of one product: description, stock, sizes and a few recent reviews.",
    input_schema: {
      type: "object",
      properties: { product_id: { type: "integer" } },
      required: ["product_id"],
    },
  },
  {
    name: "list_categories",
    description: "All product categories, with any category-wide discount.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "show_products",
    description:
      "Show product cards to the shopper under your reply. Call it once with the products you recommend, best first. Only use ids returned by the other tools.",
    input_schema: {
      type: "object",
      properties: {
        product_ids: {
          type: "array",
          items: { type: "integer" },
          description: `Up to ${MAX_CARDS} product ids.`,
        },
      },
      required: ["product_ids"],
    },
  },
];

const buildSystemPrompt = (storeName: string) => `You are the shopping assistant for ${storeName}, an online store.

Help shoppers find products, compare them and choose. Always look products up with the tools before you mention them; never invent products, prices, stock or discounts. When you recommend products, call show_products with their ids so the shopper sees cards they can click.

Keep replies short and friendly: two to four sentences, plain text, no markdown tables or headings. Prices are in US dollars.

You cannot place orders, change carts, see accounts or order history, or issue refunds. For order problems, point the shopper to the support chat or their Orders page. Stay on shopping topics for this store and politely decline anything else.`;

const runTool = async (
  name: string,
  input: any,
  shown: number[]
): Promise<{ content: string; isError?: boolean }> => {
  try {
    switch (name) {
      case "search_products":
        return { content: JSON.stringify(await searchProducts(input || {})) };
      case "get_product_details": {
        const id = Number(input?.product_id);
        if (!Number.isInteger(id)) return { content: "product_id must be an integer", isError: true };
        const details = await getProductDetails(id);
        return details
          ? { content: JSON.stringify(details) }
          : { content: "Product not found or out of stock", isError: true };
      }
      case "list_categories":
        return { content: JSON.stringify(await listCategories()) };
      case "show_products": {
        const ids = Array.isArray(input?.product_ids)
          ? input.product_ids.map(Number).filter(Number.isInteger)
          : [];
        shown.splice(0, shown.length, ...ids.slice(0, MAX_CARDS));
        return { content: `Showing ${shown.length} product cards.` };
      }
      default:
        return { content: `Unknown tool ${name}`, isError: true };
    }
  } catch (err) {
    console.error("Assistant tool error:", name, err);
    return { content: "The tool failed. Try a different search.", isError: true };
  }
};

const getStoreName = async (): Promise<string> => {
  try {
    const setting = await prisma.settings.findUnique({ where: { key: "appName" } });
    return setting?.value || "our store";
  } catch {
    return "our store";
  }
};

// ---------- request handling ----------

const parseHistory = (body: any): ChatTurn[] | null => {
  if (!body || !Array.isArray(body.messages)) return null;
  const turns: ChatTurn[] = body.messages
    .filter(
      (m: any) =>
        m &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.trim()
    )
    .map((m: any) => ({
      role: m.role,
      content: m.content.trim().slice(0, MAX_MESSAGE_CHARS),
    }))
    .slice(-MAX_HISTORY);

  // The API needs the conversation to start with the shopper and end with them
  while (turns.length && turns[0].role !== "user") turns.shift();
  if (!turns.length || turns[turns.length - 1].role !== "user") return null;

  // Merge back-to-back turns from the same side
  const merged: ChatTurn[] = [];
  for (const t of turns) {
    const last = merged[merged.length - 1];
    if (last && last.role === t.role) last.content += `\n${t.content}`;
    else merged.push({ ...t });
  }
  return merged;
};

const fallbackReply = async (lastMessage: string) => {
  const { products } = await searchProducts({ query: lastMessage, limit: MAX_CARDS });
  if (products.length) {
    return {
      reply: "Here are some products that match what you asked for.",
      products,
      mode: "search" as const,
    };
  }
  const newest = await searchProducts({ sort: "newest", limit: MAX_CARDS });
  return {
    reply:
      "I couldn't find an exact match, so here are some of our newest products.",
    products: newest.products,
    mode: "search" as const,
  };
};

export const chat = async (req: Request, res: Response, next: NextFunction) => {
  const history = parseHistory(req.body);
  if (!history) {
    return next(new AppError("Send a messages array that ends with a user message", 400));
  }
  const lastMessage = history[history.length - 1].content;

  try {
    const anthropic = getClient();
    if (!anthropic) {
      return res.status(200).json({ status: "success", data: await fallbackReply(lastMessage) });
    }

    const system = buildSystemPrompt(await getStoreName());
    const messages: Anthropic.MessageParam[] = history.map((t) => ({
      role: t.role,
      content: t.content,
    }));
    const shown: number[] = [];
    let reply = "";

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const response = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 4096,
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        tools,
        output_config: { effort: "low" },
        messages,
      });

      if (response.stop_reason === "refusal") {
        reply = "Sorry, I can't help with that. I can help you find products in our store.";
        break;
      }

      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("")
        .trim();
      if (text) reply = text;

      if (response.stop_reason !== "tool_use") break;

      const toolUses = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === "tool_use"
      );
      messages.push({ role: "assistant", content: response.content });

      const results: Anthropic.ToolResultBlockParam[] = await Promise.all(
        toolUses.map(async (t) => {
          const r = await runTool(t.name, t.input, shown);
          return {
            type: "tool_result" as const,
            tool_use_id: t.id,
            content: r.content,
            ...(r.isError ? { is_error: true } : {}),
          };
        })
      );
      messages.push({ role: "user", content: results });
    }

    const products = await getProductsByIds(shown);
    if (!reply) {
      reply = products.length
        ? "Here are a few products you might like."
        : "Sorry, I couldn't work that out. Could you say it another way?";
    }

    return res.status(200).json({
      status: "success",
      data: { reply, products, mode: "ai" as const },
    });
  } catch (err) {
    // Never leave the shopper with an empty chat: fall back to keyword search
    if (err instanceof Anthropic.APIError) {
      console.error(`Assistant API error ${err.status}:`, err.message);
    } else {
      console.error("Assistant error:", err);
    }
    try {
      return res.status(200).json({ status: "success", data: await fallbackReply(lastMessage) });
    } catch (fallbackErr) {
      return next(fallbackErr);
    }
  }
};
