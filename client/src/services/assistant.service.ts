import { apiFetch } from "@/lib/utils/api";

export type AssistantRole = "user" | "assistant";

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

export interface AssistantTurn {
  role: AssistantRole;
  content: string;
  products?: AssistantProduct[];
}

export interface AssistantReply {
  reply: string;
  products: AssistantProduct[];
  mode: "ai" | "search";
}

/** Ask the shopping assistant. Sends only the text of the conversation. */
export const askAssistant = async (
  turns: AssistantTurn[]
): Promise<AssistantReply> => {
  const res = await apiFetch("/assistant/chat", {
    method: "POST",
    body: {
      messages: turns.map(({ role, content }) => ({ role, content })),
    },
    showError: false,
  });
  return res.data as AssistantReply;
};
