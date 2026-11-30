import { getFriendlyErrorMessage } from "../../utils/errorMessage.js";
import { useState, useEffect, useRef, useCallback } from "react";
import { Star, CheckCircle2, Trash2, Loader2, ArrowRight, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import {
  getProductReviews,
  submitProductReview,
  deleteProductReview,
} from "../../services/reviewService";
import ConfirmModal from "../common/ConfirmModal.jsx";

function ProductReviews({ productId }) {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [reviews, setReviews] = useState([]);
  const [averageRating, setAverageRating] = useState(0);
  const [totalReviews, setTotalReviews] = useState(0);
  const [ratingDistribution, setRatingDistribution] = useState({ 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  // Form State
  const [showForm, setShowForm] = useState(false);
  const [rating, setRating] = useState(5);
  const [hoverRating, setHoverRating] = useState(0);
  const [reviewText, setReviewText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const [formSuccess, setFormSuccess] = useState("");

  const isSubmittingRef = useRef(false);
  const submitSuccessTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (submitSuccessTimerRef.current) {
        clearTimeout(submitSuccessTimerRef.current);
      }
    };
  }, []);

  const loadReviews = useCallback(async () => {
    if (!productId) return;
    try {
      setLoading(true);
      setLoadError("");
      const data = await getProductReviews(productId);
      if (data.success) {
        setReviews(data.reviews || []);
        setAverageRating(data.averageRating || 0);
        setTotalReviews(data.totalReviews || 0);
        setRatingDistribution(data.ratingDistribution || { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 });
      }
    } catch {
      setLoadError("Unable to load reviews right now. Please check your connection.");
    } finally {
      setLoading(false);
    }
  }, [productId]);

  useEffect(() => {
    loadReviews();
  }, [loadReviews]);

  // Handle Review Submission with Concurrency Lock
  const handleSubmitReview = async (e) => {
    e.preventDefault();

    if (isSubmittingRef.current || submitting) return;

    if (!rating || rating < 1 || rating > 5) {
      setFormError("Please select a rating from 1 to 5 stars.");
      return;
    }

    if (!reviewText.trim()) {
      setFormError("Please write a few words about your experience.");
      return;
    }

    setFormError("");
    setFormSuccess("");

    try {
      isSubmittingRef.current = true;
      setSubmitting(true);

      const res = await submitProductReview(productId, {
        rating,
        review: reviewText.trim(),
      });

      if (res.success) {
        setFormSuccess(res.message || "Review submitted successfully!");
        setReviewText("");
        setRating(5);
        await loadReviews();
        if (submitSuccessTimerRef.current) {
          clearTimeout(submitSuccessTimerRef.current);
        }
        submitSuccessTimerRef.current = setTimeout(() => {
          setShowForm(false);
          setFormSuccess("");
          submitSuccessTimerRef.current = null;
        }, 2000);
      } else {
        setFormError(res.message || "Failed to submit review.");
      }
    } catch (err) {
      setFormError(
        getFriendlyErrorMessage(err, "Could not confirm your review was submitted. Check your reviews before trying again.")
      );
    } finally {
      isSubmittingRef.current = false;
      setSubmitting(false);
    }
  };

  // Delete Review Modal State
  const [reviewToDelete, setReviewToDelete] = useState(null);
  const [isDeletingReview, setIsDeletingReview] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const handlePromptDeleteReview = (reviewId) => {
    setDeleteError("");
    setReviewToDelete(reviewId);
  };

  const handleConfirmDeleteReview = async () => {
    if (!reviewToDelete || isDeletingReview) return;
    try {
      setIsDeletingReview(true);
      setDeleteError("");
      await deleteProductReview(reviewToDelete);
      await loadReviews();
      setReviewToDelete(null);
    } catch (err) {
      setDeleteError(getFriendlyErrorMessage(err, "Could not confirm your review was deleted. Refresh the page to check."));
    } finally {
      setIsDeletingReview(false);
    }
  };

  const currentUserReview = reviews.find((r) => r.isOwner === true);

  return (
    <section id="product-reviews" className="rounded-2xl bg-[#FFFFFF] p-4 sm:p-5 shadow-[0_4px_16px_rgba(0,0,0,0.2)] border border-[#E2E8F0]/80 space-y-3.5 sm:space-y-4 scroll-mt-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-[#E2E8F0]/70 pb-3">
        <div>
          <h2 className="text-sm sm:text-[15px] font-bold uppercase tracking-wide text-[#1E293B]">
            Customer Reviews & Ratings
          </h2>
          <p className="text-xs font-medium text-[#64748B]">
            Verified ratings and feedback from shoppers
          </p>
        </div>

        {user ? (
          currentUserReview ? (
            <div className="inline-flex items-center gap-1.5 rounded-lg bg-[#FFFFFF] border border-[#E2E8F0] px-3 py-1.5 text-xs font-semibold text-[#22499F] shrink-0">
              <CheckCircle2 size={13} className="text-[#22499F]" /> You reviewed this
            </div>
          ) : (
            <button
              onClick={() => {
                setShowForm((prev) => !prev);
                setFormError("");
                setFormSuccess("");
              }}
              aria-label={showForm ? "Close Review Form" : "Write Review"}
              title={showForm ? "Close Review Form" : "Write Review"}
              className={`flex h-8 w-8 sm:h-8.5 sm:w-8.5 items-center justify-center rounded-full border border-[#22499F] transition active:scale-95 cursor-pointer shrink-0 shadow-xs ${
                showForm
                  ? "bg-[#22499F] text-[#FFFFFF]"
                  : "bg-transparent text-[#22499F] hover:bg-[#22499F] hover:text-[#FFFFFF]"
              }`}
            >
              {showForm ? (
                <X size={15} strokeWidth={2.2} />
              ) : (
                <ArrowRight size={15} strokeWidth={2.2} />
              )}
            </button>
          )
        ) : (
          <button
            onClick={() => navigate("/login")}
            aria-label="Sign in to Review"
            title="Sign in to Review"
            className="flex h-8 w-8 sm:h-8.5 sm:w-8.5 items-center justify-center rounded-full border border-[#22499F] bg-transparent text-[#22499F] hover:bg-[#22499F] hover:text-[#FFFFFF] transition active:scale-95 cursor-pointer shrink-0 shadow-xs"
          >
            <ArrowRight size={15} strokeWidth={2.2} />
          </button>
        )}
      </div>

      {/* Rating Breakdown & Summary */}
      <div className="grid grid-cols-[90px_1fr] sm:grid-cols-[110px_1fr] gap-3 sm:gap-4 items-center bg-[#F0F8E8] p-3 sm:p-3.5 rounded-xl border border-[#E2E8F0]/70">
        {/* Score & Stars */}
        <div className="flex flex-col items-center justify-center text-center border-r border-[#E2E8F0]/70 pr-3 sm:pr-4">
          <div className="text-2xl sm:text-3xl font-black leading-none text-[#1E293B]">
            {averageRating > 0 ? averageRating.toFixed(1) : "0.0"}
          </div>
          <div className="flex items-center gap-0.5 mt-1">
            {[1, 2, 3, 4, 5].map((star) => (
              <Star
                key={star}
                size={12}
                className={
                  star <= Math.round(averageRating)
                    ? "fill-amber-400 text-amber-400"
                    : "fill-[#E2E8F0] text-[#E2E8F0]"
                }
              />
            ))}
          </div>
          <p className="text-[10px] sm:text-[11px] text-[#64748B] mt-0.5 font-medium">
            {totalReviews} review{totalReviews === 1 ? "" : "s"}
          </p>
        </div>

        {/* Rating Breakdown Bars */}
        <div className="space-y-1">
          {[5, 4, 3, 2, 1].map((stars) => {
            const count = ratingDistribution[stars] || 0;
            const pct = totalReviews > 0 ? Math.round((count / totalReviews) * 100) : 0;
            return (
              <div key={stars} className="flex items-center gap-1.5 sm:gap-2 text-[11px] text-[#64748B]">
                <span className="w-4 font-bold flex items-center gap-0.5 text-[10px] text-[#64748B]">
                  {stars} <Star size={9} className="fill-amber-400 text-amber-400 inline" />
                </span>
                <div className="h-1.5 flex-1 rounded-full bg-[#FFFFFF] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#22499F] transition-all duration-500"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className="w-5 text-right font-medium text-[#64748B] text-[10px]">
                  {count}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Review Submission Form */}
      {showForm && !currentUserReview && (
        <form
          onSubmit={handleSubmitReview}
          className="rounded-xl border border-[#22499F]/30 bg-[#F0F8E8] p-3.5 sm:p-4 space-y-3 animate-[fadeIn_0.3s_ease-out]"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-[#1E293B]">
              Write Your Review
            </h3>
          </div>

          <p className="text-[11px] text-[#64748B] font-medium">
            Share your feedback and rating for this product.
          </p>

          {formError && (
            <div className="rounded-lg bg-rose-950/40 p-2.5 text-xs font-semibold text-rose-300 border border-rose-800/60">
              {formError}
            </div>
          )}

          {formSuccess && (
            <div className="rounded-lg bg-[#FFFFFF] p-2.5 text-xs font-semibold text-[#22499F] border border-[#E2E8F0] flex items-center gap-1.5">
              <CheckCircle2 size={14} /> {formSuccess}
            </div>
          )}

          {/* Star Rating Picker */}
          <div>
            <label className="block text-[11px] font-bold text-[#1E293B] mb-1">
              Your Rating:
            </label>
            <div className="flex items-center gap-1">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  onClick={() => setRating(star)}
                  onMouseEnter={() => setHoverRating(star)}
                  onMouseLeave={() => setHoverRating(0)}
                  className="p-0.5 transition-transform hover:scale-125 cursor-pointer"
                >
                  <Star
                    size={20}
                    className={
                      star <= (hoverRating || rating)
                        ? "fill-amber-400 text-amber-400"
                        : "fill-[#E2E8F0] text-[#E2E8F0]"
                    }
                  />
                </button>
              ))}
              <span className="ml-2 text-[11px] font-bold text-amber-400">
                {rating === 5
                  ? "5 Stars - Excellent!"
                  : rating === 4
                  ? "4 Stars - Good"
                  : rating === 3
                  ? "3 Stars - Average"
                  : rating === 2
                  ? "2 Stars - Below Average"
                  : "1 Star - Poor"}
              </span>
            </div>
          </div>

          {/* Review Textarea */}
          <div>
            <label className="block text-[11px] font-bold text-[#1E293B] mb-1">
              Your Comments & Experience:
            </label>
            <textarea
              rows={2}
              value={reviewText}
              onChange={(e) => setReviewText(e.target.value)}
              placeholder="Share details about quality, packaging..."
              maxLength={2000}
              className="w-full rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] p-2.5 text-xs text-[#1E293B] placeholder-[#64748B] focus:border-[#22499F] focus:outline-none focus:ring-2 focus:ring-[#22499F]/20 resize-none"
            />
            <div className="flex justify-end text-[10px] text-[#64748B] mt-0.5">
              {reviewText.length}/2000 characters
            </div>
          </div>

          {/* Form Actions */}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-lg border border-[#E2E8F0] bg-transparent px-3 py-1.5 text-xs font-bold text-[#64748B] hover:bg-[#FFFFFF] transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#22499F] px-4 py-1.5 text-xs font-black text-[#FFFFFF] hover:bg-[#1B3B82] hover:text-[#FFFFFF] transition active:scale-95 cursor-pointer disabled:opacity-50"
            >
              {submitting ? (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  Submitting...
                </>
              ) : (
                "Submit Review"
              )}
            </button>
          </div>
        </form>
      )}

      {/* Review List */}
      <div className="space-y-2.5">
        {loading ? (
          <div className="py-4 text-center text-xs text-[#64748B] flex items-center justify-center gap-2">
            <Loader2 size={14} className="animate-spin text-[#22499F]" />
            Loading reviews...
          </div>
        ) : loadError ? (
          <div className="rounded-xl border border-rose-200 bg-rose-50 py-3.5 px-4 text-center">
            <p className="text-xs font-semibold text-rose-700">{loadError}</p>
            <button
              type="button"
              onClick={loadReviews}
              className="mt-2 rounded-full bg-rose-100 border border-rose-300 px-3 py-1 text-[11px] font-bold text-rose-800 hover:bg-rose-200 transition cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : reviews.length === 0 ? (
          <div className="rounded-xl border border-[#E2E8F0] py-3.5 px-4 text-center bg-[#F0F8E8]">
            <p className="text-sm font-semibold text-[#1E293B]">No reviews yet for this product</p>
            <p className="text-xs font-medium text-[#64748B] mt-1">
              Be the first to share your experience with other shoppers!
            </p>
          </div>
        ) : (
          reviews.map((r) => {
            const isOwnReview = r.isOwner === true;

            const reviewDate = r.dateCreated
              ? new Date(r.dateCreated).toLocaleDateString("en-IN", {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                })
              : "";

            return (
              <div
                key={r.id}
                className="rounded-xl border border-[#E2E8F0]/70 bg-[#F0F8E8] p-3 sm:p-3.5 space-y-1.5 transition hover:border-[#22499F]/50"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-[#1E293B]">
                        {(isOwnReview && (user?.name || user?.full_name))
                          ? (user.name || user.full_name)
                          : (r.reviewer || "Customer")}
                      </span>
                      {r.verified && (
                        <span className="inline-flex items-center gap-0.5 text-[9px] font-bold text-[#22499F] bg-[#FFFFFF] px-1.5 py-0.2 rounded-full border border-[#E2E8F0]">
                          <CheckCircle2 size={10} /> Verified Buyer
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 mt-0.5">
                      <div className="flex items-center gap-0.5">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <Star
                            key={star}
                            size={11}
                            className={
                              star <= r.rating
                                ? "fill-amber-400 text-amber-400"
                                : "fill-[#E2E8F0] text-[#E2E8F0]"
                            }
                          />
                        ))}
                      </div>
                      {reviewDate && (
                        <span className="text-[10px] text-[#64748B] font-medium">
                          • {reviewDate}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Actions for own review */}
                  {isOwnReview && (
                    <button
                      onClick={() => handlePromptDeleteReview(r.id)}
                      title="Delete your review"
                      className="p-1 text-[#64748B] hover:text-rose-400 rounded-md hover:bg-rose-950/30 transition cursor-pointer"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>

                <p className="text-xs text-[#334155] leading-relaxed">
                  {r.review}
                </p>
              </div>
            );
          })
        )}
      </div>

      {/* Delete Review Confirmation Modal */}
      <ConfirmModal
        isOpen={Boolean(reviewToDelete)}
        onClose={() => {
          if (!isDeletingReview) setReviewToDelete(null);
        }}
        onConfirm={handleConfirmDeleteReview}
        title="Delete your review?"
        message={deleteError || "Are you sure you want to delete your review? This action cannot be undone."}
        confirmText="Delete Review"
        cancelText="Cancel"
        isLoading={isDeletingReview}
        variant="danger"
      />
    </section>
  );
}

export default ProductReviews;
