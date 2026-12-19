import LoadingSpinner from "../LoadingSpinner.jsx";
import { useEffect } from "react";
import { PackageX, ArrowLeft, Trash2 } from "lucide-react";
import { getCatalogImageUrl, PRODUCT_PLACEHOLDER_URL } from "../../utils/imageUtils";
import { cleanProductTitle } from "../../utils/productUtils";

/**
 * Mobile-responsive notification modal displayed during checkout when
 * items in the cart are detected to be out of stock.
 *
 * Replaces the raw inline card error block with an actionable notification.
 */
function StockNotificationModal({
  isOpen,
  onClose,
  items = [],
  cartItems = [],
  onRemoveAndContinue,
  onReturnToCart,
  removing = false,
}) {
  // Lock body scroll when modal is open
  useEffect(() => {
    if (!isOpen) return;
    const origOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = origOverflow;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const hasRemainingItems = Array.isArray(cartItems) && cartItems.some((cartItem) => {
    const affected = items.find((item) =>
      (item?.key && item.key === cartItem.key) ||
      (item?.id && Number(item.id) === Number(cartItem.id)) ||
      (item?.name && item.name === cartItem.name)
    );
    if (!affected) return true;
    return Number(affected.available) > 0;
  });

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="stock-alert-title"
      aria-describedby="stock-alert-description"
      className="stock-notice fixed inset-0 z-[120] flex items-center justify-center p-4 sm:p-6"
    >
      {/* Backdrop */}
      <div
        onClick={() => {
          if (!removing && typeof onClose === "function") onClose();
        }}
        className="fixed inset-0 bg-black/45 backdrop-blur-xs transition-opacity animate-[fadeIn_0.2s_ease-out]"
      />

      {/* Modal Dialog Card */}
      <div className="stock-notice-panel relative z-10 w-full max-w-[480px] overflow-hidden rounded-[32px] sm:rounded-[36px] p-5 sm:p-7 animate-[scaleUp_0.2s_ease-out] flex flex-col max-h-[90vh]">
        {/* Header with Warning Icon */}
        <div className="flex items-start gap-3.5 mb-4">
          <div className="cart-stock-alert-icon flex h-11 w-11 shrink-0 items-center justify-center rounded-full border shadow-xs">
            <PackageX size={22} strokeWidth={2.2} />
          </div>

          <div className="flex-1 min-w-0 pt-0.5">
            <h3
              id="stock-alert-title"
              className="stock-notice-title text-[17px] sm:text-[19px] font-black leading-tight"
            >
              Availability Changed
            </h3>
            <p id="stock-alert-description" className="stock-notice-copy mt-1 text-[13px] sm:text-sm leading-relaxed">
              {hasRemainingItems
                ? "Some quantities exceed what is available. Reduce them to continue with the rest of your order:"
                : "Please review the available quantity for this item:"}
            </p>
          </div>
        </div>

        {/* Scrollable list of unavailable items */}
        <div className="my-2 min-h-0 max-h-[240px] overflow-y-auto space-y-2.5 pr-1">
          {items.map((item, idx) => {
            const rawTitle = typeof item === "string" ? item : item?.name || `Product #${item?.id || idx + 1}`;
            const cleanTitle = cleanProductTitle(rawTitle);
            const matchedCartItem = Array.isArray(cartItems)
              ? cartItems.find(
                  (c) =>
                    (item.key && c.key === item.key) ||
                    (item.id && Number(c.id) === Number(item.id)) ||
                    c.name === rawTitle ||
                    c.name === cleanTitle
                )
              : null;

            const imageUrl = matchedCartItem ? getCatalogImageUrl(matchedCartItem) : PRODUCT_PLACEHOLDER_URL;
            const requested = item.requested || matchedCartItem?.quantity || 1;
            const available = typeof item.available === "number" ? item.available : 0;

            return (
              <div
                key={item.key || item.id || idx}
                className="cart-stock-alert flex items-center gap-3 rounded-[32px] sm:rounded-full border p-3 sm:p-3.5 transition-colors"
              >
                {/* Thumbnail */}
                <div className="stock-notice-thumbnail flex h-12 w-12 sm:h-14 sm:w-14 shrink-0 items-center justify-center overflow-hidden rounded-full border p-1">
                  <img
                    src={imageUrl}
                    alt={cleanTitle}
                    className="h-full w-full object-contain"
                    onError={(e) => {
                      if (e.currentTarget.getAttribute("data-fallback") !== "true") {
                        e.currentTarget.setAttribute("data-fallback", "true");
                        e.currentTarget.src = PRODUCT_PLACEHOLDER_URL;
                      }
                    }}
                  />
                </div>

                {/* Details */}
                <div className="flex-1 min-w-0">
                  <h4 className="stock-notice-title line-clamp-2 text-[13px] sm:text-sm font-bold leading-snug">
                    {cleanTitle}
                  </h4>
                  <div className="mt-1 flex items-center gap-2 flex-wrap">
                    <span className="store-out-of-stock inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-extrabold">
                      {available > 0 ? "Limited Stock" : "Sold Out"}
                    </span>
                    <span className="cart-stock-alert-copy text-xs font-medium leading-relaxed">
                      Qty in cart: {requested}
                      {available > 0 ? ` (Only ${available} available)` : ""}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Action Buttons */}
        <div className="stock-notice-actions mt-5 flex flex-col gap-2.5 pt-3.5 border-t">
          {hasRemainingItems ? (
            <button
              type="button"
              disabled={removing}
              onClick={onRemoveAndContinue}
              className="stock-notice-action stock-notice-primary flex min-h-12 w-full items-center justify-center gap-2 rounded-full border px-4 py-3 text-[13px] sm:text-sm font-extrabold leading-snug transition-colors active:scale-[0.98]"
            >
              {removing ? (
                <>
                  <LoadingSpinner size={16} />
                  Updating your cart...
                </>
              ) : (
                <>
                  <Trash2 size={16} className="shrink-0" />
                  Continue with available items
                </>
              )}
            </button>
          ) : null}

          <button
            type="button"
            disabled={removing}
            onClick={onReturnToCart}
            className={`stock-notice-action flex min-h-12 w-full items-center justify-center gap-2 rounded-full border px-4 py-3 text-[13px] sm:text-sm font-extrabold leading-snug transition-colors active:scale-[0.98] ${
              hasRemainingItems ? "stock-notice-secondary" : "stock-notice-primary"
            }`}
          >
            <ArrowLeft size={16} className="shrink-0" />
            {hasRemainingItems ? "Return to Cart" : "Return to Cart to Update"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default StockNotificationModal;
