import { Response, NextFunction } from "express";
import prisma from "../db.js";
import * as factory from "./handlerFactory.js";
import catchAsync from "../utils/catchAsync.js";
import { UserRequest } from "../types.js";
import AppError from "../utils/appError.js";

// Reviewer details that are safe to show to everyone (no email).
const publicUserSelect = { id: true, name: true, role: true } as const;
const adminUserSelect = { id: true, name: true, role: true, email: true } as const;

export const MAX_REVIEW_TEXT = 2000;
export const MAX_REVIEW_IMAGES = 3;
export const MAX_REVIEW_VIDEOS = 1;

/**
 * Checks and cleans the fields a shopper may set on a review.
 * Returns either the clean data or an error message.
 * `partial` is for updates, where every field is optional.
 */
export const validateReviewInput = (
  body: any,
  { partial = false }: { partial?: boolean } = {}
):
  | { ok: true; data: { rating?: number; text?: string; images?: string[]; videos?: string[] } }
  | { ok: false; error: string } => {
  const data: { rating?: number; text?: string; images?: string[]; videos?: string[] } = {};
  const b = body || {};

  if (b.rating !== undefined || !partial) {
    const rating = Number(b.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      return { ok: false, error: "Rating must be a whole number from 1 to 5" };
    }
    data.rating = rating;
  }

  if (b.text !== undefined || !partial) {
    if (typeof b.text !== "string" || b.text.trim().length === 0) {
      return { ok: false, error: "Please write a few words for your review" };
    }
    const text = b.text.trim();
    if (text.length > MAX_REVIEW_TEXT) {
      return { ok: false, error: `Reviews can be at most ${MAX_REVIEW_TEXT} characters` };
    }
    data.text = text;
  }

  for (const [field, max] of [
    ["images", MAX_REVIEW_IMAGES],
    ["videos", MAX_REVIEW_VIDEOS],
  ] as const) {
    if (b[field] === undefined) continue;
    if (!Array.isArray(b[field]) || b[field].some((x: unknown) => typeof x !== "string")) {
      return { ok: false, error: `${field} must be a list` };
    }
    if (b[field].length > max) {
      return { ok: false, error: `At most ${max} ${field} per review` };
    }
    data[field] = b[field] as string[];
  }

  return { ok: true, data };
};

// 1. Create Review
// Builds the review only from fields a shopper may set. The author is always
// the logged-in user, so nobody can post a review in someone else's name, and
// approval is decided by the server, not the request.
export const setProductUserIds = (
  req: UserRequest,
  res: Response,
  next: NextFunction
) => {
  const productId = parseInt(req.params.productId ?? req.body?.productId);
  if (!Number.isInteger(productId) || productId <= 0) {
    return next(new AppError("Product ID is required", 400));
  }

  const result = validateReviewInput(req.body);
  if (!result.ok) return next(new AppError(result.error, 400));

  req.body = {
    ...result.data,
    productId,
    userId: req.user!.id,
    // Reviews go live straight away; admins can hide one from the dashboard.
    isApproved: true,
  };
  next();
};

// Check the product exists and that this user hasn't reviewed it already
export const checkDuplicateReview = catchAsync(
  async (req: UserRequest, res: Response, next: NextFunction) => {
    const { productId } = req.body;
    const userId = req.user!.id;

    const product = await prisma.product.findUnique({
      where: { id: productId },
      select: { id: true },
    });
    if (!product) {
      return next(new AppError("Product not found", 404));
    }

    const existingReview = await prisma.review.findFirst({
      where: { productId, userId },
      select: { id: true },
    });

    if (existingReview) {
      return next(
        new AppError(
          "You have already reviewed this product. You can edit or delete your existing review instead.",
          400
        )
      );
    }

    next();
  }
);

export const createReview = catchAsync(
  async (req: UserRequest, res: Response, next: NextFunction) => {
    const doc = await prisma.review.create({
      data: req.body,
      include: {
        user: { select: publicUserSelect },
        product: { select: { id: true, name: true } },
      },
    });

    res.status(201).json({
      status: "success",
      requestedAt: (req as any).requestTime,
      data: { data: doc },
    });
  }
);

// 2. Get All Reviews
export const getAllReviews = catchAsync(
  async (req: UserRequest, res: Response, next: NextFunction) => {
    const filter: any = {};
    const isAdmin = req.user?.role === "admin";
    const productId = req.params.productId
      ? parseInt(req.params.productId)
      : undefined;
    if (productId !== undefined) {
      if (!Number.isInteger(productId)) {
        return next(new AppError("Invalid product ID", 400));
      }
      filter.productId = productId;
    }

    // Only admins may filter by another user
    if (req.query.userId && req.user) {
      const requestedUserId = parseInt(req.query.userId as string);
      if (requestedUserId === req.user.id || isAdmin) {
        filter.userId = requestedUserId;
      }
    }

    // Hidden (unapproved) reviews are only listed for admins who ask for them.
    // Everyone else sees approved reviews, which is also what the star
    // average and review count are built from.
    const includeUnapproved =
      isAdmin &&
      (req.query.includeUnapproved === "true" ||
        req.query.includePending === "true");

    if (!includeUnapproved) {
      filter.isApproved = true;
      // The site-wide list (no product) is the 5-star carousel
      if (productId === undefined) filter.rating = { gt: 4 };
    }

    const reviews = await prisma.review.findMany({
      where: filter,
      include: {
        user: { select: isAdmin ? adminUserSelect : publicUserSelect },
        product: {
          select: {
            id: true,
            name: true,
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    res.status(200).json({
      status: "success",
      results: reviews.length,
      data: {
        data: reviews,
      },
    });
  }
);

// 2.5. Get My Reviews (current user's reviews)
export const getMyReviews = catchAsync(
  async (req: UserRequest, res: Response, next: NextFunction) => {
    const reviews = await prisma.review.findMany({
      where: { userId: req.user!.id },
      include: {
        user: { select: publicUserSelect },
        product: {
          select: {
            id: true,
            name: true,
            image: true,
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    res.status(200).json({
      status: "success",
      results: reviews.length,
      data: {
        data: reviews,
      },
    });
  }
);

// 2.6. Get Homepage Reviews (approved reviews with rating > 4, limited to 5)
// Real-world approach: Dedicated endpoint for homepage that filters and limits on the backend
export const getHomepageReviews = catchAsync(
  async (req: UserRequest, res: Response, next: NextFunction) => {
    const reviews = await prisma.review.findMany({
      where: {
        isApproved: true,
        rating: {
          gt: 4, // Rating greater than 4 (so only 5-star reviews)
        },
        // Ensure text is not empty (has meaningful content)
        text: {
          not: "",
        },
      },
      include: {
        user: { select: publicUserSelect },
        product: {
          select: {
            id: true,
            name: true,
          },
        },
      },
      orderBy: [
        { rating: "desc" }, // Highest ratings first (all should be 5, but for consistency)
        { createdAt: "desc" }, // Then most recent reviews
      ],
      take: 5, // Limit to maximum 5 reviews for homepage
    });

    res.status(200).json({
      status: "success",
      results: reviews.length,
      data: {
        data: reviews,
      },
    });
  }
);

// 3. Get Single Review
export const getReview = factory.getOne(prisma.review, {
  user: { select: publicUserSelect },
  product: { select: { id: true, name: true } },
});

// 4. Check Review Ownership (users can only edit/delete their own reviews, admins can edit/delete any)
export const checkReviewOwnership = catchAsync(
  async (req: UserRequest, res: Response, next: NextFunction) => {
    const reviewId = parseInt(req.params.id);
    const userId = req.user!.id;
    const userRole = req.user!.role;

    const review = await prisma.review.findUnique({
      where: { id: reviewId },
    });

    if (!review) {
      return next(new AppError("Review not found", 404));
    }

    // Admins can edit/delete any review
    if (userRole === "admin") {
      return next();
    }

    // Users can only edit/delete their own reviews
    if (review.userId !== userId) {
      return next(
        new AppError("You do not have permission to modify this review", 403)
      );
    }

    next();
  }
);

// 5. Update Review (prevent changing productId or userId)
export const updateReview = catchAsync(
  async (req: UserRequest, res: Response, next: NextFunction) => {
    const id = parseInt(req.params.id);
    if (isNaN(id)) {
      return next(new AppError("Invalid ID format", 400));
    }

    // Only the review's own content can change here. Author, product and
    // approval are not editable (admins approve through /:id/status).
    const result = validateReviewInput(req.body, { partial: true });
    if (!result.ok) return next(new AppError(result.error, 400));
    const updateData = result.data;
    if (Object.keys(updateData).length === 0) {
      return next(new AppError("Nothing to update", 400));
    }

    const doc = await prisma.review.update({
      where: { id },
      data: updateData,
      include: {
        user: { select: publicUserSelect },
        product: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    res.status(200).json({
      status: "success",
      requestedAt: (req as any).requestTime,
      data: {
        data: doc,
      },
    });
  }
);

// 6. Delete Review
export const deleteReview = factory.deleteOne(prisma.review);

// 6. Update Review Status (Admin only)
export const updateReviewStatus = catchAsync(
  async (req: UserRequest, res: Response, next: NextFunction) => {
    const { id } = req.params;
    const { isApproved } = req.body;

    // Validate ID
    const reviewId = parseInt(id);
    if (isNaN(reviewId)) {
      return next(new AppError("Invalid review ID format", 400));
    }

    // Validate isApproved is provided
    if (isApproved === undefined || isApproved === null) {
      return next(new AppError("isApproved field is required", 400));
    }

    // Ensure isApproved is a boolean (handle string "true"/"false" or "1"/"0")
    let approvedStatus: boolean;
    if (typeof isApproved === "string") {
      approvedStatus =
        isApproved.toLowerCase() === "true" || isApproved === "1";
    } else if (typeof isApproved === "number") {
      approvedStatus = isApproved === 1;
    } else {
      approvedStatus = Boolean(isApproved);
    }

    // Check if review exists
    const existingReview = await prisma.review.findUnique({
      where: { id: reviewId },
    });

    if (!existingReview) {
      return next(new AppError("Review not found", 404));
    }

    // Update the review
    const review = await prisma.review.update({
      where: { id: reviewId },
      data: { isApproved: approvedStatus },
      include: {
        user: {
          select: {
            name: true,
            role: true,
          },
        },
        product: {
          select: {
            name: true,
          },
        },
      },
    });

    res.status(200).json({
      status: "success",
      data: {
        data: review,
      },
    });
  }
);
