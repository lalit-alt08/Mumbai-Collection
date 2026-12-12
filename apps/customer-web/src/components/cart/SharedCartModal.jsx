import LoadingSpinner from "../LoadingSpinner.jsx";
import { useState, useEffect, useRef } from "react";
import { ShoppingBag, X, AlertCircle, CheckCircle2 } from "lucide-react";
import { getCatalogImageUrl, PRODUCT_PLACEHOLDER_URL } from "../../utils/imageUtils";

function SharedCartModal(props) {
  if (!props.isOpen) return null;
  return <SharedCartModalContent key={props.sessionKey ?? JSON.stringify(props.sharedItems || [])} {...props} />;
}

function SharedCartModalContent({
  isOpen,
  onClose,
  sharedItems = [],
  catalogProducts = [],
  loading = false,
  error = "",
  onAddToCart,
  onRetry,
  hasExistingCart = false,
  existingCartCount = 0,
}) {
  const [submitting, setSubmitting] = useState(false);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [actionSuccess, setActionSuccess] = useState("");
  const activeSessionRef = useRef(true);
  const closeTimerRef = useRef(null);

  useEffect(() => {
    activeSessionRef.current = true;
    return () => {
      activeSessionRef.current = false;
      clearTimeout(closeTimerRef.current);
    };
  }, []);

  // Lock background scroll when modal open
  useEffect(() => {
    if (!isOpen) return;
    const origOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = origOverflow;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleConfirmAdd = async () => {
    if (submitting || actionSuccess) return;
    try {
      setSubmitting(true);
      setActionSuccess("");
      await onAddToCart({ replace: replaceExisting, isCurrentSession: () => activeSessionRef.current });
      if (!activeSessionRef.current) return;
      setActionSuccess("Items added to your cart!");
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = setTimeout(() => {
        if (activeSessionRef.current) onClose();
      }, 1200);
    } catch {
      // error handled in caller
    } finally {
      if (activeSessionRef.current) setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="shared-cart-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
    >
      {/* Backdrop */}
      <div
        onClick={() => {
          if (!submitting) onClose();
        }}
        className="fixed inset-0 bg-black/40 backdrop-blur-sm transition-opacity animate-[fadeIn_0.2s_ease-out]"
      />

      {/* Modal Container */}
      <div className="relative z-10 w-full max-w-[500px] overflow-hidden rounded-[26px] border border-[#E2E8F0] bg-[#FFFFFF] p-5 shadow-[0_25px_65px_rgba(0,0,0,0.6)] animate-[scaleUp_0.2s_ease-out] sm:p-7 max-h-[90vh] flex flex-col">
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          disabled={submitting}
          aria-label="Close modal"
          className="store-dialog-close absolute right-4 top-4 flex h-9 w-9 items-center justify-center rounded-full transition disabled:opacity-50 cursor-pointer"
        >
          <X size={20} />
        </button>

        {/* Icon & Title */}
        <div className="flex items-center gap-3.5 pb-3 border-b border-[#E2E8F0]/70">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#FFFFFF] text-[#22499F] border border-[#E2E8F0]">
            <ShoppingBag size={24} />
          </div>
          <div>
            <h3
              id="shared-cart-title"
              className="text-lg font-black tracking-tight text-[#1E293B] sm:text-xl"
            >
              Shared Cart
            </h3>
            <p className="text-xs text-[#64748B] font-medium">
              Someone shared {sharedItems.length} item{sharedItems.length === 1 ? "" : "s"} with you
            </p>
          </div>
        </div>

        {/* Feedback / Error notifications */}
        {error && (
          <div className="mt-3 rounded-xl bg-rose-950/40 p-3 text-xs font-semibold text-rose-300 border border-rose-800/60 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0" />
              <span>{error}</span>
            </div>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                disabled={loading || submitting}
                className="shrink-0 rounded-lg bg-rose-800/70 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-700 transition cursor-pointer"
              >
                Retry
              </button>
            )}
          </div>
        )}

        {actionSuccess && (
          <div className="mt-3 rounded-xl bg-[#FFFFFF] p-3 text-xs font-semibold text-[#22499F] border border-[#E2E8F0] flex items-center gap-2">
            <CheckCircle2 size={15} className="shrink-0" />
            <span>{actionSuccess}</span>
          </div>
        )}

        {/* Items List (Validated from live catalog) */}
        <div className="my-4 flex-1 overflow-y-auto space-y-2.5 pr-1">
          {loading ? (
            <div className="py-12 text-center text-xs text-[#64748B] flex flex-col items-center justify-center gap-2">
              <LoadingSpinner size={24} />
              <span>Verifying product availability...</span>
            </div>
          ) : catalogProducts.length === 0 ? (
            error ? null : (
              <div className="rounded-2xl border border-dashed border-[#E2E8F0] p-6 text-center bg-[#F0F8E8]">
                <p className="text-xs font-bold text-[#1E293B]">No items available</p>
                <p className="text-[11px] text-[#64748B] mt-0.5">
                  The shared items may have been discontinued or are currently out of stock.
                </p>
              </div>
            )
          ) : (
            catalogProducts.map(({ product, quantity, isAvailable, outOfStockMessage, variation }) => {
              const livePrice = Number(product.price || product.regular_price || 0);

              return (
                <div
                  key={product.id + (variation && variation.length ? JSON.stringify(variation) : "")}
                  className={`flex items-center gap-3 rounded-xl border p-2.5 transition ${
                    isAvailable
                      ? "border-[#E2E8F0]/80 bg-[#F0F8E8]"
                      : "border-amber-800/40 bg-amber-950/20 opacity-70"
                  }`}
                >
                  <div className="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-[#E2E8F0]/60 bg-[#F0F8E8] p-1">
                    <img
                      src={getCatalogImageUrl(product)}
                      alt={product.name}
                      className="h-full w-full object-contain"
                      onError={(e) => {
                        if (e.currentTarget.getAttribute("data-fallback") !== "true") {
                          e.currentTarget.setAttribute("data-fallback", "true");
                          e.currentTarget.src = PRODUCT_PLACEHOLDER_URL;
                        }
                      }}
                    />
                  </div>

                  <div className="flex-1 min-w-0">
                    <h4 className="text-xs font-bold text-[#1E293B] truncate">
                      {product.name}
                    </h4>
                    {/* Variation Attributes Badge */}
                    {Array.isArray(variation) && variation.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-0.5">
                        {variation.map((v, i) => (
                          <span
                            key={i}
                            className="inline-block rounded-md bg-[#FFFFFF] px-1.5 py-0.2 text-[10px] font-semibold text-[#22499F] border border-[#E2E8F0]"
                          >
                            {v.attribute?.replace(/^pa_/, "")}: {v.value}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className="text-xs font-extrabold text-[#22499F]">
                        ₹{livePrice}
                      </span>
                      <span className="text-[11px] font-medium text-[#64748B]">
                        Qty: {quantity}
                      </span>
                    </div>
                    {outOfStockMessage && (
                      <p className="text-[10px] font-bold text-amber-400 mt-0.5">
                        {outOfStockMessage}
                      </p>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Existing Cart Notice & Choice */}
        {hasExistingCart && (
          <div className="mb-4 rounded-xl bg-[#FFFFFF]/50 border border-[#E2E8F0] p-3 text-xs text-[#64748B] space-y-2">
            <p className="font-semibold text-[#1E293B]">
              You already have {existingCartCount} item{existingCartCount === 1 ? "" : "s"} in your cart.
            </p>
            <div className="flex flex-col gap-1.5 text-[11px]">
              <label className="flex items-center gap-2 cursor-pointer font-medium text-[#CBD5E1]">
                <input
                  type="radio"
                  name="cartAction"
                  checked={!replaceExisting}
                  onChange={() => setReplaceExisting(false)}
                  className="accent-[#22499F]"
                />
                <span>Merge with my existing items (Keep both)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer font-medium text-[#CBD5E1]">
                <input
                  type="radio"
                  name="cartAction"
                  checked={replaceExisting}
                  onChange={() => setReplaceExisting(true)}
                  className="accent-[#22499F]"
                />
                <span>Replace my current cart items</span>
              </label>
            </div>
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-col gap-2.5 pt-2 border-t border-[#E2E8F0]/70">
          <button
            type="button"
            onClick={handleConfirmAdd}
            disabled={submitting || Boolean(actionSuccess) || loading || catalogProducts.filter((p) => p.isAvailable).length === 0}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#22499F] px-5 text-xs font-black text-[#FFFFFF] shadow-md transition hover:bg-[#1B3B82] hover:text-[#FFFFFF] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            {submitting ? (
              <>
                <LoadingSpinner size={16} />
                <span>Adding to Cart...</span>
              </>
            ) : (
              <span>Add Available Items to My Cart</span>
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="flex h-10 w-full items-center justify-center rounded-xl border border-[#E2E8F0] bg-transparent px-4 text-xs font-bold text-[#64748B] hover:bg-[#FFFFFF] transition cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}

export default SharedCartModal;
