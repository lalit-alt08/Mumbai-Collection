import { ArrowLeft } from "lucide-react";
import { Link } from "react-router-dom";

const baseClass = "inline-flex w-fit items-center gap-1.5 rounded-full border border-[#22499F]/25 bg-[#F0F8E8] font-semibold text-[#22499F] no-underline transition-colors hover:border-[#22499F] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#22499F] disabled:cursor-not-allowed disabled:opacity-60";

export function AuthBackButton({ to, onClick, disabled = false, compact = false, children }) {
  const sizeClass = compact ? "min-h-9 px-3 py-1 text-[13px]" : "min-h-10 px-3.5 py-1.5 text-sm";
  const buttonClass = `${baseClass} ${sizeClass}`;
  const label = <><ArrowLeft size={compact ? 14 : 16} aria-hidden="true" /> {children}</>;

  return to ? (
    <Link to={to} className={buttonClass}>{label}</Link>
  ) : (
    <button type="button" onClick={onClick} disabled={disabled} className={`${buttonClass} cursor-pointer`}>
      {label}
    </button>
  );
}
