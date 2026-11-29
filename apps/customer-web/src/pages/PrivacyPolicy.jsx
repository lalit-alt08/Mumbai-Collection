import { useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ShieldCheck, Lock, Eye, FileText, Bell, PhoneCall, ChevronLeft } from "lucide-react";
import { triggerHaptic } from "../utils/haptics";
import { usePageCanonical } from "../hooks/usePageCanonical";

function PrivacyPolicy() {
  const navigate = useNavigate();
  usePageCanonical("https://mumbaicollections.in/privacy-policy");

  useEffect(() => {
    document.title = "Privacy Policy | Mumbai Collection Vasai";
  }, []);

  const handleBack = () => {
    if (window.history.length > 2) {
      navigate(-1);
    } else {
      navigate("/");
    }
  };

  return (
    <div className="min-h-screen bg-[#F0F8E8] text-[#1E293B] px-4 pt-4 pb-24 sm:px-6 md:pt-8 md:pb-16">
      <div className="mx-auto max-w-4xl space-y-4 sm:space-y-6">
        {/* ================= TOP BAR / NAVIGATION (Pill Design) ================= */}
        <div className="flex items-center justify-between gap-2.5 sm:gap-3">
          {/* Left: Circular Back Button */}
          <button
            type="button"
            onClick={() => {
              triggerHaptic("light");
              handleBack();
            }}
            aria-label="Go back"
            className="flex h-12 w-12 sm:h-[52px] sm:w-[52px] shrink-0 items-center justify-center rounded-full bg-[#FFFFFF]/90 backdrop-blur-md text-[#1E293B] border border-[#E2E8F0] shadow-[inset_0_1px_1px_rgba(255,255,255,0.1),0_2px_8px_rgba(0,0,0,0.06)] transition-all hover:bg-[#FFFFFF] hover:border-[#22499F]/40 hover:text-[#22499F] active:scale-95 cursor-pointer"
          >
            <ChevronLeft size={23} strokeWidth={2.5} />
          </button>

          {/* Center: Capsule Pill */}
          <div className="flex-1 min-w-0 flex items-center justify-center rounded-full bg-[#FFFFFF]/95 backdrop-blur-md border border-[#E2E8F0] px-4 sm:px-7 py-2.5 sm:py-3 min-h-[48px] sm:min-h-[52px] shadow-[inset_0_1px_1px_rgba(255,255,255,0.12),0_2px_10px_rgba(0,0,0,0.06)]">
            <h1 className="text-[16px] sm:text-[19px] font-extrabold text-[#1E293B] tracking-[-0.01em] leading-normal antialiased select-none truncate">
              Privacy Policy
            </h1>
          </div>

          {/* Symmetrical Spacer */}
          <div className="w-12 sm:w-[52px] shrink-0" aria-hidden="true" />
        </div>

        <div className="policy-page-card rounded-[24px] border border-[#C9D2DF] bg-[#FFFFFF] p-6 shadow-[0_8px_20px_rgba(30,41,59,0.15)] md:p-12">

        {/* Header */}
        <div className="mb-8 border-b border-[#E2E8F0]/60 pb-6">
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-[#AFC3E3] bg-[#F5F8FF] px-4 py-1.5 text-xs font-extrabold text-[#22499F]">
            <ShieldCheck size={16} /> Privacy & Data Protection
          </div>
          <h1 className="text-[28px] font-black tracking-[-0.03em] text-[#17233A] md:text-3xl">
            Privacy Policy
          </h1>
          <p className="mt-2 text-[15px] font-medium text-[#60718A]">
            Last updated: November 2026 • Mumbai Collection, Vasai, Maharashtra
          </p>
        </div>

        {/* Content Sections */}
        <div className="policy-reading space-y-8 text-[15px] leading-7 text-[#52647E] md:text-[16px]">
          {/* Section 1 */}
          <section>
            <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-[#1E293B] md:text-lg">
              <FileText size={18} className="text-[#22499F]" /> 1. Introduction
            </h2>
            <p>
              Welcome to <strong className="text-[#1E293B]">Mumbai Collection</strong> ("we", "our", or "us"). We operate retail stores in Vasai, Maharashtra and provide this online store. This policy explains the information we use, why we use it, and how to contact us about your information.
            </p>
          </section>

          {/* Section 2 */}
          <section>
            <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-[#1E293B] md:text-lg">
              <Eye size={18} className="text-[#22499F]" /> 2. Information We Collect
            </h2>
            <p className="mb-2">When you browse our store, create an account, or place an order, we may collect:</p>
            <ul className="list-inside list-disc space-y-1.5 pl-2 text-[#64748B]">
              <li><strong className="text-[#1E293B]">Contact Information:</strong> Full name, mobile phone number, email address.</li>
              <li><strong className="text-[#1E293B]">Delivery Information:</strong> Street address, flat/house number, landmark, city, state (e.g. Maharashtra), and 6-digit PIN code.</li>
              <li><strong className="text-[#1E293B]">Order & Transaction History:</strong> Products purchased, order amounts, chosen payment method, and fulfillment statuses.</li>
              <li><strong className="text-[#1E293B]">Account Information:</strong> Account details, login and verification information, and profile preferences. If you choose Google sign-in, we receive account details provided through that service.</li>
              <li><strong className="text-[#1E293B]">Technical Data:</strong> IP address, browser and device information, and information stored in your browser as described below.</li>
            </ul>
          </section>

          {/* Section 3 */}
          <section>
            <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-[#1E293B] md:text-lg">
              <Lock size={18} className="text-[#22499F]" /> 3. How We Use Your Information
            </h2>
            <p className="mb-2">We use your information for purposes including:</p>
            <ul className="list-inside list-disc space-y-1.5 pl-2 text-[#64748B]">
              <li>Processing, packing, and delivering your online orders via our local Vasai riders and courier partners.</li>
              <li>Sending account verification, order, payment, refund, and support messages where applicable.</li>
              <li>Managing customer accounts, address books, and profile preferences.</li>
              <li>Preventing fraudulent orders, spam, and unpaid RTO (Return to Origin) delivery losses.</li>
              <li>Providing responsive customer support for inquiries, exchanges, or returns.</li>
            </ul>
            <p className="mt-3">We currently use contact details for account and order-related communication, not promotional messages.</p>
          </section>

          {/* Section 4 */}
          <section>
            <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-[#1E293B] md:text-lg">
              <ShieldCheck size={18} className="text-[#22499F]" /> 4. Payment & Data Security
            </h2>
            <p>
              We use HTTPS and access controls to help protect personal information.
              <strong className="text-[#1E293B]"> We do not store sensitive payment details such as debit/credit card numbers, CVVs, or UPI PINs.</strong>
            </p>
          </section>

          {/* Section 5 */}
          <section>
            <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-[#1E293B] md:text-lg">
              <Bell size={18} className="text-[#22499F]" /> 5. Cookies & Browser Storage
            </h2>
            <p>
              We use cookies and browser storage to support sign-in, protect sessions, remember your cart and selected address, and help recover an unfinished checkout. We store the reference for your selected address on your device and fetch the full saved addresses from your account when needed. We also store preferences such as your theme and recently viewed products on your device. Some information lasts only for a browser session. Other information may remain until it is cleared or replaced.
            </p>
            <p className="mt-3">
              Services you choose to use, such as Google sign-in and Razorpay checkout, may also use cookies or similar technologies under their own policies. You can clear or block cookies and site data in your browser settings. Doing so may sign you out, clear your cart or preferences, or affect checkout recovery.
            </p>
          </section>

          {/* Section 6 */}
          <section>
            <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-[#1E293B] md:text-lg">
              <FileText size={18} className="text-[#22499F]" /> 6. Sharing with Third Parties
            </h2>
            <p>
              We share information as needed to operate the store, including with delivery partners, payment providers such as Razorpay, email providers such as Brevo, hosting and technical service providers, and Google if you choose Google sign-in. These providers handle information according to their own terms and privacy policies. We may also disclose information where required by law.
            </p>
          </section>

          {/* Section 7 */}
          <section>
            <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-[#1E293B] md:text-lg">
              <FileText size={18} className="text-[#22499F]" /> 7. Retention & Your Requests
            </h2>
            <p>
              We keep information for as long as needed to operate the store, complete orders, handle returns and disputes, maintain security, or meet legal and accounting requirements. Some information may remain in backups or service-provider records for a period after it is removed from the active account.
            </p>
            <p className="mt-3">
              You can update profile and address details in your account and request account deletion through your profile. You may also contact us to ask about access, correction, deletion, or a privacy concern. We may need to verify your identity and retain some information where necessary or required by law.
            </p>
          </section>

          {/* Section 8 */}
          <section className="rounded-2xl bg-[#F0F8E8] p-5 border border-[#E2E8F0]">
            <h2 className="mb-2 flex items-center gap-2 text-base font-bold text-[#1E293B]">
              <PhoneCall size={18} className="text-[#22499F]" /> 8. Contact Us & Grievance Redressal
            </h2>
            <p className="text-[#64748B]">
              If you have any questions regarding this Privacy Policy, wish to update your stored data, or have concerns regarding your account, please reach out to:
            </p>
            <div className="mt-3 space-y-1 text-sm font-medium text-[#1E293B]">
              <p className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-1.5"><strong>Store:</strong><span>Mumbai Collection</span></p>
              <p className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-1.5"><strong>Location:</strong><span>Vasai, Maharashtra, India</span></p>
              <div className="space-y-1">
                <p className="flex flex-wrap items-baseline gap-x-1.5"><strong>Customer Care:</strong><span className="whitespace-nowrap">+91 87936 01567</span></p>
                <p>Mon–Sat, 10:00 AM – 9:00 PM</p>
              </div>
            </div>
          </section>
        </div>
      </div>
      </div>
    </div>
  );
}

export default PrivacyPolicy;
