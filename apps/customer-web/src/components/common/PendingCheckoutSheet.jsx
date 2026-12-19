import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, ShoppingBag, X } from "lucide-react";
import { PENDING_CART_EDIT_BLOCKED, usePendingCartLock } from "../../hooks/usePendingCartLock";
import { PENDING_PAYMENT_STATUS_REQUESTED } from "../../utils/checkoutIdempotency";

export function PendingCheckoutDialog({ onClose, onCart, onCheck }) {
  const dialogRef = useRef(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    dialog.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <dialog
      ref={dialogRef}
      className="pending-checkout-sheet"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <section className="pending-checkout-sheet__content">
        <div className="pending-checkout-sheet__handle" aria-hidden="true" />
        <button type="button" className="pending-checkout-sheet__close" aria-label="Close checkout reminder" onClick={onClose}>
          <X size={19} aria-hidden="true" />
        </button>
        <div className="pending-checkout-sheet__icon" aria-hidden="true"><ShoppingBag size={25} strokeWidth={1.8} /></div>
        <h2 id={titleId}>Your previous checkout is still open</h2>
        <p id={descriptionId}>We’re checking your payment. Please don’t pay again.</p>
        <div className="pending-checkout-sheet__actions">
          <button type="button" className="pending-checkout-sheet__primary" onClick={onCheck || onCart}>
            {onCheck ? "Check payment status" : <>Go to cart <ArrowRight size={18} aria-hidden="true" /></>}
          </button>
          <button type="button" className="pending-checkout-sheet__secondary" onClick={onClose}>{onCheck ? "Close" : "Continue browsing"}</button>
        </div>
      </section>
    </dialog>,
    document.body
  );
}

export default function PendingCheckoutSheet() {
  const { lockIdentity, getLockIdentity } = usePendingCartLock();
  const { key, pathname } = useLocation();
  const navigate = useNavigate();
  const [request, setRequest] = useState(null);

  useEffect(() => {
    setRequest(current => current?.lockIdentity === lockIdentity && current.key === key ? current : null);
  }, [lockIdentity, key]);

  useEffect(() => {
    const show = (event) => {
      const identity = getLockIdentity();
      if (identity && (pathname !== "/cart" || event.detail?.recoveryChecked)) setRequest({ lockIdentity: identity, key });
    };
    window.addEventListener(PENDING_CART_EDIT_BLOCKED, show);
    return () => window.removeEventListener(PENDING_CART_EDIT_BLOCKED, show);
  }, [key, pathname, getLockIdentity]);

  if (!lockIdentity || request?.lockIdentity !== lockIdentity || request?.key !== key) return null;
  return <PendingCheckoutDialog
    onClose={() => setRequest(null)}
    onCart={() => { setRequest(null); navigate("/cart"); }}
    onCheck={pathname === "/cart" ? () => {
      setRequest(null);
      window.dispatchEvent(new Event(PENDING_PAYMENT_STATUS_REQUESTED));
    } : undefined}
  />;
}
