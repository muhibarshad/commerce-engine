/**
 * Server-side review service for SSR
 */

import { serverApiFetch } from "@/lib/utils/api-server";
import { Review } from "@/types/review";

export const reviewServiceServer = {
  /**
   * Get reviews for a specific product (server-side)
   */
  async getProductReviews(productId: number | string): Promise<Review[]> {
    // Always fresh, so a new review shows on the product page straight away.
    // The API keeps its own short cache that is cleared on every write.
    const data = await serverApiFetch(`/products/${productId}/reviews`, {
      cache: 'no-store',
    });
    return data.data.data;
  },

  /**
   * Get homepage reviews (server-side)
   */
  async getHomepageReviews(): Promise<Review[]> {
    const data = await serverApiFetch("/reviews/homepage", {
      cache: 'force-cache',
      next: { revalidate: 300 }, // Revalidate every 5 minutes
    });
    return data.data.data;
  },
};

