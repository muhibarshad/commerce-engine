import prisma from "../db.js";

export interface RatingStats {
  reviewCount: number;
  averageRating: number;
}

/**
 * Rating stats for many products in one grouped query.
 * Replaces loading every review row just to average the ratings.
 * Only approved reviews count, matching what shoppers can see.
 */
export const getRatingMap = async (
  productIds: number[],
  options: { withTextOnly?: boolean } = {}
): Promise<Map<number, RatingStats>> => {
  const map = new Map<number, RatingStats>();
  if (productIds.length === 0) return map;

  const groups = await prisma.review.groupBy({
    by: ["productId"],
    where: {
      productId: { in: productIds },
      isApproved: true,
      ...(options.withTextOnly ? { NOT: { text: "" } } : {}),
    },
    _count: { _all: true },
    _avg: { rating: true },
  });

  for (const g of groups) {
    map.set(g.productId, {
      reviewCount: g._count._all,
      averageRating: Number((g._avg.rating ?? 0).toFixed(1)),
    });
  }
  return map;
};

export const getRatingStats = (
  map: Map<number, RatingStats>,
  productId: number
): RatingStats => map.get(productId) ?? { reviewCount: 0, averageRating: 0 };

/** Category name -> discount percent, for categories that have a discount. */
export const getCategoryDiscountMap = async (): Promise<Map<string, number>> => {
  const categories = await prisma.category.findMany({
    where: { discountPercent: { gt: 0 } },
    select: { name: true, discountPercent: true },
  });
  return new Map(categories.map((c) => [c.name, c.discountPercent || 0]));
};
