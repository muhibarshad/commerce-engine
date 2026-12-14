import express from "express";
import morgan from "morgan";
import helmet from "helmet";
import hpp from "hpp";
import cors from "cors";
import compression from "compression";
import { responseCache, invalidateCacheOnWrite } from "./utils/cache.js";
import passport from "./utils/passport.js";

import userRouter from "./routes/userRouter.js";
import productRouter from "./routes/productRouter.js";
import categoryRouter from "./routes/categoryRouter.js";
import cartRouter from "./routes/cartRouter.js";
import orderRouter from "./routes/orderRouter.js";
import reviewRouter from "./routes/reviewRouter.js";
import adminRouter from "./routes/adminRouter.js";
import offerRouter from "./routes/offerRouter.js";
import paymentRouter from "./routes/paymentRouter.js";
import assistantRouter from "./routes/assistantRouter.js";
import globalErrorHandler from "./controllers/errorController.js";
import AppError from "./utils/appError.js";

const app = express();

// Railway (and most hosts) sit behind one proxy; this gives rate limits the
// visitor's real IP instead of the proxy's
app.set("trust proxy", 1);

// 1) GLOBAL MIDDLEWARES
// Implement CORS
app.use(cors());
// Access-Control-Allow-Origin *

// Set security HTTP headers

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  })
);

// Development logging
if (process.env.NODE_ENV === "development") {
  app.use(morgan("dev"));
}

// Gzip responses (product lists are large JSON and shrink a lot)
app.use(compression());

// Any successful write clears the public response cache
app.use(invalidateCacheOnWrite);

// Body parser, reading data from body into req.body
// Increased limit to handle image uploads (base64 encoded images can be large)
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));

// Prevent parameter pollution

app.use(
  hpp({
    whitelist: ["price", "category", "section", "stock", "rating"],
  })
);

// Serving static files (uploaded images rarely change, so let browsers cache them)
app.use(express.static("public", { maxAge: "7d" }));

// Initialize Passport middleware
app.use(passport.initialize());

// Test middleware
app.use((req, res, next) => {
  (req as any).requestTime = new Date().toISOString();
  next();
});

// 3) ROUTES
// Short cache for public, read-only data that every page load asks for.
// Logged-in requests (with an Authorization header) are never cached.
const publicCache = responseCache(60);
[
  "/api/v1/settings/app-name",
  "/api/v1/settings/app-logo",
  "/api/v1/settings/app-icon",
  "/api/v1/settings/allow-guest-checkout",
  "/api/v1/settings/hero-text",
  "/api/v1/settings/hero-description",
  "/api/v1/settings/heading-lines",
  "/api/v1/policies",
  "/api/v1/themes/active",
  "/api/v1/categories",
  "/api/v1/products",
  "/api/v1/reviews/homepage",
  "/api/v1/offers/active",
].forEach((path) => app.use(path, publicCache));
// Public settings route (for app name and logo)
import * as settingsController from "./controllers/settingsController.js";
app.get("/api/v1/settings/app-name", settingsController.getAppName);
app.get("/api/v1/settings/app-logo", settingsController.getAppLogo);
app.get("/api/v1/settings/app-icon", settingsController.getAppIcon);
app.get(
  "/api/v1/settings/allow-guest-checkout",
  settingsController.getAllowGuestCheckout
);
app.get("/api/v1/settings/hero-text", settingsController.getHeroText);
app.get(
  "/api/v1/settings/hero-description",
  settingsController.getHeroDescription
);
app.get("/api/v1/settings/heading-lines", settingsController.getHeadingLines);

// Public newsletter subscription route (no auth required)
app.post(
  "/api/v1/newsletter/subscribe",
  settingsController.addNewsletterSubscriber
);

// Public policy routes
import * as policyController from "./controllers/policyController.js";
app.get("/api/v1/policies", policyController.getAllActivePolicies);
app.get("/api/v1/policies/:type", policyController.getActivePolicy);

// Public theme route
import * as themeController from "./controllers/themeController.js";
app.get("/api/v1/themes/active", themeController.getPublicActiveTheme);

app.use("/api/v1/admin", adminRouter);
app.use("/api/v1/users", userRouter);
app.use("/api/v1/products", productRouter);
app.use("/api/v1/categories", categoryRouter);
app.use("/api/v1/cart", cartRouter);
app.use("/api/v1/orders", orderRouter);
app.use("/api/v1/reviews", reviewRouter);
app.use("/api/v1/offers", offerRouter);
app.use("/api/v1/payments", paymentRouter);
app.use("/api/v1/assistant", assistantRouter);
import messageRouter from "./routes/messageRouter.js";
app.use("/api/v1/messages", messageRouter);

// Health check for Railway
app.get("/api/health", (_req, res) => {
  res.status(200).json({ status: "ok" });
});

// Handle undefined routes
app.all("*path", (req, res, next) => {
  next(new AppError(`Can't find ${req.originalUrl} on this server!`, 404));
});

app.use(globalErrorHandler);

export default app;
