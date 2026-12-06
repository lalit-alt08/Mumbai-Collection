import { Link } from "react-router-dom";
import {
  MapPin,
  Home,
  Building2,
  Pencil,
  Trash2,
  Plus,
  AlertCircle,
} from "lucide-react";

export function ProfileAddressCard({
  requiresAddress,
  addresses,
  isEditingAddress,
  hasHome,
  hasOffice,
  startEditAddress,
  handleDeleteAddress,
  startNewAddress,
  addressForm,
  setAddressForm,
  errors,
  setErrors,
  handleAddressChange,
  DELIVERY_REGIONS,
  setMessage,
  setIsEditingAddress,
  setEditingAddressId,
}) {
  return (
    <div className="appearance-pill-surface space-y-4 rounded-[28px] bg-[#FFFFFF] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0]/60 pb-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#22499F]/10 text-[#22499F] border border-[#22499F]/20">
            <MapPin size={17} strokeWidth={2.2} />
          </div>
          <div>
            <h2 className="text-[15.5px] sm:text-base font-extrabold text-[#1E293B] leading-snug">
              Delivery Address
            </h2>
            <p className="text-[12.5px] sm:text-[13px] font-medium text-[#475569]">
              Where your orders will be delivered
            </p>
          </div>
        </div>

        <span className="appearance-pill-surface rounded-full bg-[#F0F8E8] px-3 py-1 text-[11.5px] font-bold text-[#22499F]">
          Step 2 of 2 {requiresAddress ? "• Required" : ""}
        </span>
      </div>

      {/* If existing addresses exist and user is not currently editing */}
      {addresses.length > 0 && !isEditingAddress ? (
        <div className="space-y-2.5">
          {addresses.map((address) => {
            const isHome = address.type === "home";
            return (
              <div
                key={address.id}
                className="appearance-pill-surface rounded-[24px] bg-[#F0F8E8] p-3.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2.5">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="appearance-pill-surface flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#FFFFFF] text-[#22499F]">
                      {isHome ? <Home size={16} /> : <Building2 size={16} />}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-[14px] font-extrabold text-[#1E293B] capitalize">
                          {address.type} Address
                        </h4>
                        <span className="appearance-pill-surface rounded-full bg-[#FFFFFF] px-2 py-0.5 text-[11px] font-bold uppercase text-[#22499F]">
                          Saved
                        </span>
                      </div>
                      <p className="text-[13px] font-medium text-[#475569] line-clamp-2 mt-1 leading-relaxed">
                        {address.address_line1}
                        {address.address_line2 ? `, ${address.address_line2}` : ""}
                        , {address.city}, Maharashtra
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 gap-1.5">
                    <button
                      type="button"
                      onClick={() => startEditAddress(address)}
                      className="appearance-pill-surface flex min-h-10 items-center gap-1.5 rounded-full bg-[#FFFFFF] px-3 text-[12.5px] font-bold text-[#22499F] transition active:scale-95 cursor-pointer"
                    >
                      <Pencil size={13} />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteAddress(address.id)}
                      className="address-action-delete flex size-10 items-center justify-center rounded-full border transition active:scale-95 cursor-pointer"
                      title="Delete address"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          {/* Add second address toggle if only 1 saved */}
          <div className="flex flex-wrap gap-2 pt-1">
            {!hasHome && (
              <button
                type="button"
                onClick={() => startNewAddress("home")}
                className="appearance-pill-surface flex min-h-10 items-center gap-1.5 rounded-full bg-[#FFFFFF] px-3 text-[13px] font-bold text-[#22499F] transition active:scale-95 cursor-pointer"
              >
                <Plus size={14} />
                <span>Add Home Address</span>
              </button>
            )}
            {!hasOffice && (
              <button
                type="button"
                onClick={() => startNewAddress("office")}
                className="appearance-pill-surface flex min-h-10 items-center gap-1.5 rounded-full bg-[#FFFFFF] px-3 text-[13px] font-bold text-[#22499F] transition active:scale-95 cursor-pointer"
              >
                <Plus size={14} />
                <span>Add Office Address</span>
              </button>
            )}
          </div>
        </div>
      ) : (
        /* Inline Address Fields */
        <div className="space-y-3.5">
          {/* Address Type Toggle (Home / Office) */}
          <div>
            <p id="setup-address-type" className="mb-1.5 text-[13px] font-bold text-[#334155]">
              Address Type
            </p>
            <div className="store-theme-options w-full" role="group" aria-labelledby="setup-address-type">
              <button
                type="button"
                aria-pressed={addressForm.type === "home"}
                onClick={() => setAddressForm((prev) => ({ ...prev, type: "home" }))}
                className="flex h-11 flex-1 items-center justify-center gap-2"
              >
                <Home size={16} />
                <span>Home</span>
              </button>

              <button
                type="button"
                aria-pressed={addressForm.type === "office"}
                onClick={() => setAddressForm((prev) => ({ ...prev, type: "office" }))}
                className="flex h-11 flex-1 items-center justify-center gap-2"
              >
                <Building2 size={16} />
                <span>Office</span>
              </button>
            </div>
          </div>

          {/* Street Address */}
          <div>
            <label htmlFor="setup-address-line1" className={`mb-1.5 block text-[13px] font-bold ${errors.address_line1 ? "auth-field-error" : "text-[#334155]"}`}>
              Flat, Building, Street Address <span className="text-[#22499F]">*</span>
            </label>
            <input
              id="setup-address-line1"
              type="text"
              name="address_line1"
              autoComplete="address-line1"
              placeholder="e.g. Flat 302, Station Road"
              value={addressForm.address_line1}
              onChange={handleAddressChange}
              required
              className={`h-12 w-full rounded-full border bg-[#F0F8E8] px-4 text-base font-medium text-[#1E293B] placeholder-[#64748B] transition ${
                errors.address_line1
                  ? "address-input-error"
                  : "appearance-pill-surface"
              }`}
            />
            {errors.address_line1 && (
              <p className="mt-1.5 flex items-center gap-1.5 text-[12px] font-semibold auth-field-error">
                <AlertCircle size={13} className="shrink-0" />
                <span>{errors.address_line1}</span>
              </p>
            )}
          </div>

          {/* Landmark / Area */}
          <div>
            <label htmlFor="setup-address-line2" className="mb-1.5 block text-[13px] font-bold text-[#334155]">
              Landmark / Area <span className="text-[#64748B] font-medium">(Optional)</span>
            </label>
            <input
              id="setup-address-line2"
              type="text"
              name="address_line2"
              autoComplete="address-line2"
              placeholder="e.g. Near Ganpati Mandir"
              value={addressForm.address_line2}
              onChange={handleAddressChange}
              className="appearance-pill-surface h-12 w-full rounded-full bg-[#F0F8E8] px-4 text-base font-medium text-[#1E293B] placeholder-[#64748B] transition"
            />
          </div>

          {/* Delivery Region Selection (4 Zones) */}
          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <p id="setup-delivery-region" className={`text-[13px] font-bold ${errors.city ? "auth-field-error" : "text-[#334155]"}`}>
                Delivery Region <span className="text-[#22499F]">*</span>
              </p>
              <span className="text-[11.5px] font-semibold text-[#64748B]">
                Local delivery zones
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:gap-2.5" role="group" aria-labelledby="setup-delivery-region">
              {DELIVERY_REGIONS.map((region) => {
                const isSelected = addressForm.city?.toLowerCase() === region.toLowerCase();

                return (
                  <button
                    key={region}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      setAddressForm((prev) => ({ ...prev, city: region }));
                      if (errors.city) {
                        setErrors((prev) => {
                          const updated = { ...prev };
                          delete updated.city;
                          return updated;
                        });
                      }
                      setMessage({ type: "", text: "" });
                    }}
                    className={`flex min-h-12 min-w-0 items-center justify-center gap-1.5 rounded-full border px-2 py-1.5 text-center text-[12.5px] font-bold leading-tight transition cursor-pointer active:scale-95 sm:px-3 sm:text-[13.5px] ${
                      isSelected
                        ? "appearance-pill-primary bg-[#22499F] text-[#FFFFFF]"
                        : errors.city
                        ? "address-region-btn-error"
                        : "appearance-pill-surface bg-[#F0F8E8] text-[#475569] hover:bg-[#FFFFFF]"
                    }`}
                  >
                    <MapPin size={14} aria-hidden="true" className="shrink-0" />
                    <span>{region}</span>
                  </button>
                );
              })}
            </div>
            {errors.city && (
              <p className="mt-1.5 flex items-center gap-1.5 text-[12px] font-semibold auth-field-error">
                <AlertCircle size={13} className="shrink-0" />
                <span>{errors.city}</span>
              </p>
            )}
            <p className="mt-2.5 text-center sm:text-left text-[12.5px] sm:text-[13px] text-[#475569] leading-relaxed">
              For delivery outside these 4 zones, please{" "}
              <Link
                to="/contact"
                target="_blank"
                rel="noopener noreferrer"
                className="font-bold text-[#22499F] hover:text-[#1B3B82] transition-colors"
              >
                contact the store
              </Link>
              .
            </p>
          </div>

          {/* State / Store Zone Badge */}
          <div className="appearance-pill-surface flex flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-full bg-[#F0F8E8] px-3.5 py-3 text-[13px] font-bold text-[#475569]">
            <div className="flex items-center gap-1.5">
              <span className="text-[#1E293B]">Maharashtra</span>
              <span className="text-[12px] font-semibold text-[#64748B]">(MH)</span>
            </div>
            <span className="appearance-pill-surface rounded-full bg-[#FFFFFF] px-2.5 py-0.5 text-[11px] font-extrabold text-[#22499F]">
              Store Delivery Zone
            </span>
          </div>

          {/* Return to saved addresses without saving this form. */}
          {addresses.length > 0 && (
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => {
                  setIsEditingAddress(false);
                  setEditingAddressId(null);
                }}
                className="appearance-pill-surface min-h-10 rounded-full bg-[#F0F8E8] px-4 text-[13px] font-bold text-[#22499F] transition active:scale-95 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
