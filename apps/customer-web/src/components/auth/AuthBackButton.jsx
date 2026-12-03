import { ArrowLeft } from "lucide-react";

export function AuthBackButton({ onClick, disabled = false, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex min-h-10 w-fit cursor-pointer items-center gap-1.5 rounded-full border border-[#22499F]/25 bg-[#F0F8E8] px-3.5 py-1.5 text-sm font-semibold text-[#22499F] no-underline transition-colors hover:border-[#22499F] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#22499F] disabled:cursor-not-allowed disabled:opacity-60"
    >
      <ArrowLeft size={16} aria-hidden="true" /> {children}
    </button>
  );
}
