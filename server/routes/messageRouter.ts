import express from "express";
import * as messageController from "../controllers/messageController.js";
import * as authController from "../controllers/authController.js";

const router = express.Router();

// Customer routes - require authentication
router.use(authController.protect);

// Customer conversation routes
router.get("/conversations", messageController.getCustomerConversations);
router.post("/conversations", messageController.createSupportConversation);
router.get(
  "/conversations/:id",
  messageController.requireConversationAccess,
  messageController.getConversation
);
router.get(
  "/conversations/:id/messages",
  messageController.requireConversationAccess,
  messageController.getConversationMessages
);
router.post(
  "/conversations/:id/messages",
  messageController.uploadMessageAttachments,
  messageController.processMessageAttachments,
  messageController.sendCustomerMessage
);
router.post(
  "/conversations/:id/messages/read",
  messageController.requireConversationAccess,
  messageController.markMessagesAsRead
);

export default router;

