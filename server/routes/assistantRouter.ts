import express from "express";
import rateLimit from "express-rate-limit";
import * as assistantController from "../controllers/assistantController.js";

const router = express.Router();

// Each chat can call the Claude API several times, so keep a per-visitor limit
const assistantLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 15,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    status: "fail",
    message: "Too many questions at once. Please wait a minute and try again.",
  },
});

router.post("/chat", assistantLimiter, assistantController.chat);

export default router;
