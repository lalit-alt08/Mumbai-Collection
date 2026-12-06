import LoadingSpinner from "../components/LoadingSpinner.jsx";
import { useCallback, useEffect, useState, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import axios from "axios";
import API_URL from "../config/api.js";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
  ShieldCheck,
} from "lucide-react";
import { ProfileSecurityCard } from "../components/profile/ProfileSecurityCard.jsx";
import { ProfileAddressCard } from "../components/profile/ProfileAddressCard.jsx";
import {
  DELIVERY_REGIONS,
  isValidDeliveryRegion,
  isValidIndianPhone,
} from "../data/indianStates.js";
import { normalizePersonName, isValidPersonName } from "../utils/nameValidator.js";
import { validatePassword, getPasswordRuleChecks } from "../utils/passwordValidator.js";
import { useAuth } from "../context/AuthContext";
import { trackSavedAddressWrite } from "../services/savedAddresses.js";
import { exitProfileSetup, getSafeInternalPath } from "../utils/navigation.js";
import { triggerHaptic } from "../utils/haptics.js";
import { ACCOUNT_TERMS_VERSION } from "../config/accountTerms.js";

function ProfileSetup() {
  const navigate = useNavigate();
  const location = useLocation();
  const submittingRef = useRef(false);
  const { user, refreshUser, handleSessionExpired } = useAuth();
  const activeUserIdRef = useRef(user?.id);
  activeUserIdRef.current = user?.id;
  const termsRequestRef = useRef(0);
  const needsPassword = user?.is_google_user !== true && user?.has_usable_password === false;

  const passedFirst = location.state?.first_name || "";
  const passedLast = location.state?.last_name || "";
  const initialName = user?.name || user?.full_name || "";
  const nameTokens = initialName.trim().split(/\s+/);
  const defaultFirst = passedFirst || user?.first_name || nameTokens[0] || "";
  const defaultLast = passedLast || user?.last_name || (!passedFirst && !user?.first_name ? nameTokens.slice(1).join(" ") : "");
  const defaultPhone = user?.phone || user?.billing_phone || "";

  // Personal Information (Name is preserved in state from registration)
  const [form, setForm] = useState({
    first_name: defaultFirst,
    last_name: defaultLast,
    phone: defaultPhone,
  });
  const [editingName, setEditingName] = useState(false);
  const [confirmPhone, setConfirmPhone] = useState(defaultPhone);
  const [phoneChecking, setPhoneChecking] = useState(false);
  const [phoneAvailable, setPhoneAvailable] = useState(null);
  const phoneCheckTimeoutRef = useRef(null);
  const phoneCheckRequestIdRef = useRef(0);
  const phoneCheckControllerRef = useRef(null);
  const latestPhoneRef = useRef(defaultPhone);
  latestPhoneRef.current = form.phone;

  useEffect(() => {
    return () => {
      if (phoneCheckTimeoutRef.current) clearTimeout(phoneCheckTimeoutRef.current);
      phoneCheckControllerRef.current?.abort();
    };
  }, []);

  const verifyPhoneAvailability = async (phoneToCheck) => {
    const raw = String(phoneToCheck || "").replace(/\D/g, "");
    const requestId = ++phoneCheckRequestIdRef.current;
    phoneCheckControllerRef.current?.abort();
    phoneCheckControllerRef.current = null;

    if (raw.length !== 10) {
      setPhoneAvailable(null);
      setPhoneChecking(false);
      return null;
    }
    if (!/^[6-9]\d{9}$/.test(raw)) {
      setErrors((prev) => ({
        ...prev,
        phone: "Mobile number must start with 6, 7, 8, or 9.",
      }));
      setPhoneAvailable(false);
      setPhoneChecking(false);
      return false;
    }

    const isStillCurrent = () =>
      requestId === phoneCheckRequestIdRef.current &&
      String(latestPhoneRef.current || "").replace(/\D/g, "") === raw;

    const controller = new AbortController();
    phoneCheckControllerRef.current = controller;

    try {
      setPhoneChecking(true);
      const res = await axios.get(`${API_URL}/profile/check-phone`, {
        params: { phone: raw },
        withCredentials: true,
        signal: controller.signal,
      });

      if (!isStillCurrent()) return null;

      if (res.data?.exists) {
        setErrors((prev) => ({
          ...prev,
          phone: "This mobile number is already registered to another account. Please use a different number.",
        }));
        setPhoneAvailable(false);
        return false;
      } else if (res.data?.available) {
        setPhoneAvailable(true);
        setErrors((prev) => {
          if (!prev.phone) return prev;
          const copy = { ...prev };
          delete copy.phone;
          return copy;
        });
        return true;
      } else if (res.data?.message) {
        setErrors((prev) => ({
          ...prev,
          phone: res.data.message,
        }));
        setPhoneAvailable(false);
        return false;
      }
      return true;
    } catch (err) {
      if (controller.signal.aborted || err?.code === "ERR_CANCELED" || !isStillCurrent()) {
        return null;
      }
      if (err.response?.status === 409 || err.response?.data?.exists) {
        setErrors((prev) => ({
          ...prev,
          phone: "This mobile number is already registered to another account. Please use a different number.",
        }));
        setPhoneAvailable(false);
        return false;
      }
      return true;
    } finally {
      if (requestId === phoneCheckRequestIdRef.current) {
        setPhoneChecking(false);
        phoneCheckControllerRef.current = null;
      }
    }
  };

  // Mandatory Password
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const passwordChecks = getPasswordRuleChecks(password);

  // Saved Addresses from server
  const [addresses, setAddresses] = useState([]);
  const [addressLoadError, setAddressLoadError] = useState("");
  const [retryingAddresses, setRetryingAddresses] = useState(false);

  // Active address entry form
  const [addressForm, setAddressForm] = useState({
    type: "home",
    address_line1: "",
    address_line2: "",
    city: "Vasai West",
    state: "MH",
  });

  // Whether user is currently adding/editing an address
  const [isEditingAddress, setIsEditingAddress] = useState(true);
  const [editingAddressId, setEditingAddressId] = useState(null);

  const requiresAddress = addresses.length === 0 || isEditingAddress;

  // Initial loading state
  const [loading, setLoading] = useState(!Boolean(defaultFirst || user?.id));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState({ type: "", text: "" });
  const [errors, setErrors] = useState({});
  const [termsStatus, setTermsStatus] = useState("loading");
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  const loadTermsStatus = useCallback(async () => {
    const userId = user?.id;
    const requestId = ++termsRequestRef.current;
    if (!userId) return;
    setTermsStatus("loading");
    try {
      const response = await axios.get(`${API_URL}/profile/complete`, {
        withCredentials: true,
        headers: { "X-Mumbai-Panel": "customer" },
        timeout: 8000,
      });
      if (requestId !== termsRequestRef.current || String(activeUserIdRef.current) !== String(userId)) return;
      if (typeof response.data?.terms_required !== "boolean") throw new Error("Invalid terms status");
      setTermsStatus(response.data.terms_required ? "required" : "accepted");
    } catch {
      if (requestId === termsRequestRef.current && String(activeUserIdRef.current) === String(userId)) setTermsStatus("error");
    }
  }, [user?.id]);

  // Load existing profile & addresses on mount concurrently
  useEffect(() => {
    let isMounted = true;

    const loadProfile = async () => {
      try {
        setLoading(true);

        const [profileResult, addressResult] = await Promise.allSettled([
          axios.get(`${API_URL}/profile`, {
            withCredentials: true,
            headers: { "X-Mumbai-Panel": "customer" },
            timeout: 8000,
          }),
          axios.get(`${API_URL}/addresses`, {
            withCredentials: true,
            headers: { "X-Mumbai-Panel": "customer" },
            timeout: 8000,
          }),
        ]);

        if (profileResult.status === "fulfilled") {
          const profileData = profileResult.value.data?.profile || {};
          const loadedPhone =
            profileResult.value.data?.billing_phone ||
            profileData.phone ||
            user?.phone ||
            "";

          const rawFullName = profileData.full_name || user?.name || user?.full_name || "";
          const tokens = rawFullName.trim().split(/\s+/);
          const initialFirst = profileData.first_name || defaultFirst || tokens[0] || "";
          const initialLast = profileData.last_name || defaultLast ||
            (!profileData.first_name && !passedFirst && !user?.first_name ? tokens.slice(1).join(" ") : "");

          if (isMounted) {
            setForm((prev) => ({
              first_name: prev.first_name || initialFirst,
              last_name: prev.last_name || initialLast,
              phone: loadedPhone || prev.phone || "",
            }));
            setConfirmPhone((prev) => prev || loadedPhone || "");
          }
        }

        if (addressResult.status === "fulfilled") {
          const loadedAddresses = addressResult.value.data?.addresses || [];
          if (isMounted) {
            setAddressLoadError("");
            setAddresses(loadedAddresses);
            if (loadedAddresses.length > 0) {
              setIsEditingAddress(false);
            } else {
              setIsEditingAddress(true);
            }
          }
        } else if (isMounted && addressResult.reason?.response?.status !== 401) {
          setAddressLoadError(
            "We couldn't load your saved addresses. Retry to check existing addresses before adding a new one."
          );
        }

        // Only redirect to login if session was explicitly invalidated (both initial requests return 401)
        const bothUnauthorized =
          profileResult.status === "rejected" &&
          profileResult.reason?.response?.status === 401 &&
          addressResult.status === "rejected" &&
          addressResult.reason?.response?.status === 401;

        if (bothUnauthorized) {
          if (handleSessionExpired) {
            handleSessionExpired();
          }
          navigate("/login", {
            replace: true,
            state: { from: location.pathname + location.search },
          });
          return;
        }
      } catch (error) {
        if (isMounted) {
          setMessage({
            type: "error",
            text: error.response?.data?.message || "Unable to load profile data.",
          });
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadProfile();

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    setAcceptedTerms(false);
    void loadTermsStatus();
    return () => { termsRequestRef.current += 1; };
  }, [loadTermsStatus]);

  const handleRetryAddresses = async () => {
    try {
      setRetryingAddresses(true);
      setAddressLoadError("");
      const res = await axios.get(`${API_URL}/addresses`, {
        withCredentials: true,
        headers: { "X-Mumbai-Panel": "customer" },
        timeout: 8000,
      });
      const loadedAddresses = res.data?.addresses || [];
      setAddresses(loadedAddresses);
      if (loadedAddresses.length > 0) {
        setIsEditingAddress(false);
      } else {
        setIsEditingAddress(true);
      }
    } catch (err) {
      if (err?.response?.status === 401) {
        if (handleSessionExpired) handleSessionExpired();
        navigate("/login", {
          replace: true,
          state: { from: location.pathname + location.search },
        });
        return;
      }
      setAddressLoadError(
        "Still unable to load your saved addresses. Please check your connection and try again."
      );
    } finally {
      setRetryingAddresses(false);
    }
  };

  const handleChange = (e) => {
    let { name, value } = e.target;
    if (name === "first_name" || name === "last_name") setEditingName(true);
    if (name === "phone" || name === "confirm_phone") {
      value = value.replace(/\D/g, "").slice(0, 10);
    }
    if (name === "confirm_phone") {
      setConfirmPhone(value);
      setErrors((prev) => {
        if (!prev.confirm_phone) return prev;
        const copy = { ...prev };
        delete copy.confirm_phone;
        return copy;
      });
      setMessage({ type: "", text: "" });
      return;
    }
    if (name === "phone") {
      latestPhoneRef.current = value;
      phoneCheckRequestIdRef.current += 1;
      phoneCheckControllerRef.current?.abort();
      phoneCheckControllerRef.current = null;
      setPhoneChecking(false);
      setPhoneAvailable(null);
      if (phoneCheckTimeoutRef.current) {
        clearTimeout(phoneCheckTimeoutRef.current);
      }
      if (value.length === 10 && /^[6-9]\d{9}$/.test(value)) {
        phoneCheckTimeoutRef.current = setTimeout(() => {
          verifyPhoneAvailability(value);
        }, 350);
      }
    }
    setForm((prev) => ({
      ...prev,
      [name]: value,
    }));
    setErrors((prev) => {
      if (!prev[name] && !(name === "phone" && prev.confirm_phone)) return prev;
      const copy = { ...prev };
      delete copy[name];
      if (name === "phone") delete copy.confirm_phone;
      return copy;
    });
    setMessage({ type: "", text: "" });
  };

  const handleAddressChange = (e) => {
    const { name, value } = e.target;
    setAddressForm((prev) => ({
      ...prev,
      [name]: value,
    }));
    setErrors((prev) => {
      if (!prev[name]) return prev;
      const copy = { ...prev };
      delete copy[name];
      return copy;
    });
    setMessage({ type: "", text: "" });
  };

  const startEditAddress = (address) => {
    setEditingAddressId(address.id);
    setAddressForm({
      type: address.type || "home",
      address_line1: address.address_line1 || "",
      address_line2: address.address_line2 || "",
      city: address.city || "Vasai West",
      state: "MH",
    });
    setIsEditingAddress(true);
  };

  const startNewAddress = (type = "office") => {
    setEditingAddressId(null);
    setAddressForm({
      type,
      address_line1: "",
      address_line2: "",
      city: "Vasai West",
      state: "MH",
    });
    setIsEditingAddress(true);
  };

  const handleDeleteAddress = async (addressId) => {
    try {
      const response = await trackSavedAddressWrite(axios.delete(
        `${API_URL}/addresses/${addressId}`,
        {
          withCredentials: true,
          headers: { "X-Mumbai-Panel": "customer" },
        }
      ));
      const remaining = response.data.addresses || [];
      setAddresses(remaining);
      if (remaining.length === 0) {
        setIsEditingAddress(true);
        setEditingAddressId(null);
      }
      setMessage({
        type: "success",
        text: "Address removed.",
      });
    } catch (error) {
      if (error.response?.status === 401) {
        if (handleSessionExpired) handleSessionExpired();
        navigate("/login", { replace: true, state: { from: location.pathname + location.search } });
        return;
      }
      setMessage({
        type: "error",
        text: error.response?.data?.message || "Unable to delete address.",
      });
    }
  };

  const handleSubmit = async (e) => {
    if (e && e.preventDefault) {
      e.preventDefault();
    }
    if (submittingRef.current || saving) return;
    setMessage({ type: "", text: "" });

    if (termsStatus === "loading" || termsStatus === "error") {
      setMessage({ type: "error", text: "Could not check account setup. Please try again." });
      return;
    }
    if (termsStatus === "required" && !acceptedTerms) {
      setMessage({ type: "error", text: "Please accept the terms to continue." });
      return;
    }

    const cleanFirst = normalizePersonName(form.first_name);
    const cleanLast = normalizePersonName(form.last_name);
    const cleanFullName = `${cleanFirst} ${cleanLast}`;
    const cleanPhone = form.phone.trim();

    const newErrors = {};

    // 1. Mandatory Password Validation (Entering first as requested)
    if (needsPassword && !password) {
      newErrors.password = "Please create a password for your account.";
    } else if (needsPassword) {
      const passwordValidation = validatePassword(password);
      if (!passwordValidation.isValid) {
        newErrors.password = passwordValidation.message;
      }
    }

    if (needsPassword && !confirmPassword) {
      newErrors.confirm_password = "Please confirm your password.";
    } else if (needsPassword && password && password !== confirmPassword) {
      newErrors.confirm_password = "Passwords do not match.";
    }

    if (!cleanFirst) {
      newErrors.first_name = "First name is required.";
    } else if (!isValidPersonName(cleanFirst)) {
      newErrors.first_name = "First name can only contain letters, spaces, hyphens, apostrophes, and periods.";
    }
    if (!cleanLast) {
      newErrors.last_name = "Last name is required.";
    } else if (!isValidPersonName(cleanLast)) {
      newErrors.last_name = "Last name can only contain letters, spaces, hyphens, apostrophes, and periods.";
    }

    // 2. Mobile Number Validation
    if (!cleanPhone || !isValidIndianPhone(cleanPhone)) {
      newErrors.phone = "Please enter a valid 10-digit mobile number.";
    }

    if (!confirmPhone) {
      newErrors.confirm_phone = "Please re-enter your mobile number.";
    } else if (cleanPhone !== confirmPhone) {
      newErrors.confirm_phone = "Mobile numbers do not match.";
    }

    // 3. Validate Address Details
    let hasAddressError = false;
    if (requiresAddress) {
      if (!addressForm.address_line1.trim() || addressForm.address_line1.trim().length < 3) {
        newErrors.address_line1 = "Please enter your street address / flat number (minimum 3 characters).";
        hasAddressError = true;
      }

      if (!addressForm.city.trim() || !isValidDeliveryRegion(addressForm.city)) {
        newErrors.city =
          "Please select your delivery region (Vasai West, Vasai East, Nallasopara West, or Nallasopara East).";
        hasAddressError = true;
      }
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      if (hasAddressError) {
        setMessage({
          type: "error",
          text: "Add your delivery address to finish account setup.",
        });
      } else {
        setMessage({ type: "", text: "" });
      }
      const errorKeys = ["password", "confirm_password", "first_name", "last_name", "phone", "confirm_phone", "address_line1", "city"];
      const firstKey = errorKeys.find((k) => newErrors[k]);
      if (firstKey) {
        const inputElem = document.querySelector(`[name="${firstKey}"]`);
        if (inputElem) {
          inputElem.focus();
          inputElem.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
      return;
    }

    if (phoneAvailable === false) {
      setErrors((prev) => ({
        ...prev,
        phone: "This mobile number is already registered to another account. Please use a different number.",
      }));
      const inputElem = document.querySelector('[name="phone"]');
      if (inputElem) {
        inputElem.focus();
        inputElem.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      return;
    }

    if (phoneAvailable === null && cleanPhone.length === 10) {
      // Lock immediately before the asynchronous availability check so rapid
      // double-clicks cannot both pass preflight and submit the profile twice.
      submittingRef.current = true;
      setSaving(true);
      let isAvailable = false;
      try {
        isAvailable = await verifyPhoneAvailability(cleanPhone);
      } catch {
        setMessage({
          type: "error",
          text: "Could not verify your mobile number. Please try again.",
        });
        submittingRef.current = false;
        setSaving(false);
        return;
      }
      if (!isAvailable) {
        const inputElem = document.querySelector('[name="phone"]');
        if (inputElem) {
          inputElem.focus();
          inputElem.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        submittingRef.current = false;
        setSaving(false);
        return;
      }
    }

    setErrors({});

    try {
      submittingRef.current = true;
      setSaving(true);

      // Save the profile first so server-side phone uniqueness checks run before any address is stored.
      await axios.put(
        `${API_URL}/profile`,
        {
          first_name: cleanFirst,
          last_name: cleanLast,
          full_name: cleanFullName,
          phone: cleanPhone,
          ...(needsPassword ? { password } : {}),
        },
        {
          withCredentials: true,
          headers: { "X-Mumbai-Panel": "customer" },
        }
      );

      // Save Address using personal name & phone automatically (no duplicate fields required)
      if (requiresAddress) {
        const addressPayload = {
          type: addressForm.type || "home",
          first_name: cleanFirst,
          last_name: cleanLast,
          full_name: cleanFullName,
          phone: cleanPhone,
          address_line1: addressForm.address_line1.trim(),
          address_line2: addressForm.address_line2.trim(),
          city: addressForm.city.trim(),
          state: "MH",
        };

        if (editingAddressId) {
          await trackSavedAddressWrite(axios.put(`${API_URL}/addresses/${editingAddressId}`, addressPayload, {
            withCredentials: true,
            headers: { "X-Mumbai-Panel": "customer" },
          }));
        } else {
          try {
            await trackSavedAddressWrite(axios.post(`${API_URL}/addresses`, addressPayload, {
              withCredentials: true,
              headers: { "X-Mumbai-Panel": "customer" },
            }));
          } catch (addrErr) {
            const isDuplicateType =
              addrErr.response?.status === 400 &&
              (addrErr.response?.data?.code === "ADDRESS_TYPE_EXISTS" ||
                String(addrErr.response?.data?.message || "").toLowerCase().includes("already have a saved"));
            if (isDuplicateType) {
              const fetchRes = await axios.get(`${API_URL}/addresses`, {
                withCredentials: true,
                headers: { "X-Mumbai-Panel": "customer" },
              });
              const currentAddrs = fetchRes.data?.addresses || [];
              setAddresses(currentAddrs);
              setSaving(false);
              const typeLabel = (addressPayload.type === "office" ? "Office" : "Home");
              setMessage({
                type: "error",
                text: `You already have a saved ${typeLabel} address. Please review your saved addresses below or edit the existing one.`,
              });
              setIsEditingAddress(false);
              return;
            } else {
              throw addrErr;
            }
          }
        }
      }

      if (termsStatus === "required") {
        if (String(activeUserIdRef.current) !== String(user?.id)) throw new Error("Account changed");
        const termsResponse = await axios.post(`${API_URL}/profile/accept-terms`, {
          accepted: true,
          terms_version: ACCOUNT_TERMS_VERSION,
          expected_user_id: Number(user.id),
        }, { withCredentials: true, headers: { "X-Mumbai-Panel": "customer" }, timeout: 8000 });
        if (termsResponse.data?.success !== true || termsResponse.data?.terms_required !== false) throw new Error("Acceptance not confirmed");
        setTermsStatus("accepted");
      }

      // 3. Authoritative Completion Check Before Success
      let completeRes;
      try {
        completeRes = await axios.get(`${API_URL}/profile/complete`, {
          withCredentials: true,
          headers: { "X-Mumbai-Panel": "customer" },
          timeout: 8000,
        });
      } catch (checkErr) {
        if (checkErr.response?.status === 401) {
          if (handleSessionExpired) {
            handleSessionExpired();
          }
          navigate("/login", {
            replace: true,
            state: { from: location.pathname + location.search },
          });
          return;
        }

        // Timeout, network error, 502, 503
        setMessage({
          type: "error",
          text: "Your details were saved, but we could not confirm completion. Please retry.",
        });
        return;
      }

      if (!completeRes?.data || completeRes.data.complete !== true) {
        const missing = [];
        if (completeRes?.data?.profile_complete === false) {
          missing.push("profile details");
        }
        if (completeRes?.data?.address_complete === false) {
          missing.push("delivery address");
        }
        if (completeRes?.data?.terms_required === true) {
          missing.push("terms acceptance");
        }
        const missingText = missing.length > 0 ? ` (${missing.join(" and ")})` : "";
        setMessage({
          type: "error",
          text: `Account setup is not complete yet${missingText}. Please review your details and retry.`,
        });
        return;
      }

      // 4. Session refresh
      if (refreshUser) {
        const refreshResult = await refreshUser();
        if (refreshResult && refreshResult.ok === false && refreshResult.reason === "unauthorized") {
          navigate("/login", {
            replace: true,
            state: { from: location.pathname + location.search },
          });
          return;
        }
      }

      // 5. Navigate immediately to safe destination or home
      const safeReturn = getSafeInternalPath(location.state?.from, "/");
      navigate(safeReturn, {
        replace: true,
        state: { message: "Account setup completed successfully" },
      });
    } catch (error) {
      if (error.response?.status === 401) {
        if (handleSessionExpired) {
          handleSessionExpired();
        }
        navigate("/login", {
          replace: true,
          state: { from: location.pathname + location.search },
        });
        return;
      }

      const serverMsg = error.response?.data?.message || "Unable to save profile.";
      const status = error.response?.status;
      const lower = serverMsg.toLowerCase();

      let targetField = null;
      if (
        status === 409 ||
        lower.includes("phone") ||
        lower.includes("mobile") ||
        lower.includes("number") ||
        lower.includes("already registered") ||
        lower.includes("already exists")
      ) {
        targetField = "phone";
        if (status === 409 || lower.includes("already")) {
          setPhoneAvailable(false);
        }
      } else if (lower.includes("first name")) {
        targetField = "first_name";
      } else if (lower.includes("last name")) {
        targetField = "last_name";
      } else if (lower.includes("password")) {
        targetField = "password";
      } else if (
        lower.includes("street") ||
        lower.includes("flat") ||
        lower.includes("address")
      ) {
        targetField = "address_line1";
      } else if (lower.includes("city") || lower.includes("region")) {
        targetField = "city";
      }

      if (targetField) {
        setErrors((prev) => ({
          ...prev,
          [targetField]: serverMsg,
        }));
        setMessage({ type: "", text: "" });
        setTimeout(() => {
          const inputElem = document.querySelector(`[name="${targetField}"]`);
          if (inputElem) {
            inputElem.focus();
            inputElem.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        }, 50);
      } else {
        setMessage({
          type: "error",
          text: serverMsg,
        });
      }
    } finally {
      setSaving(false);
      submittingRef.current = false;
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center bg-[#F0F8E8]">
        <LoadingSpinner size={24} />
      </div>
    );
  }

  const hasHome = addresses.some((a) => a.type === "home");
  const hasOffice = addresses.some((a) => a.type === "office");

  const handleExitSetup = () => {
    if (saving || submittingRef.current) return;
    triggerHaptic("light");
    exitProfileSetup(navigate, location.state, window.history.state?.idx);
  };

  return (
    <div className="account-setup min-h-screen bg-[#F0F8E8] text-[#1E293B] px-4 pt-3 pb-28 sm:px-6 sm:pt-6 md:pb-16 font-sans">
      <div className="mx-auto max-w-xl space-y-4 sm:space-y-5">
        {/* Top Header */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
          <button
            type="button"
            onClick={handleExitSetup}
            disabled={saving}
            aria-label="Back"
            className="appearance-pill-surface grid size-11 place-items-center rounded-full bg-[#FFFFFF] text-[#22499F] transition active:scale-95 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
          >
            <ArrowLeft size={19} strokeWidth={2.4} />
          </button>
          <h1 className="appearance-pill-surface grid min-h-11 place-items-center rounded-full bg-[#FFFFFF] px-2 py-2 text-center text-base font-extrabold leading-tight tracking-tight text-[#1E293B] min-[375px]:text-lg sm:text-xl">
            Account Setup
          </h1>
          <button
            type="button"
            onClick={handleExitSetup}
            disabled={saving}
            className="appearance-pill-surface min-h-11 whitespace-nowrap rounded-full bg-[#FFFFFF] px-3 text-xs font-bold text-[#22499F] transition active:scale-95 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60 sm:px-4 sm:text-[13px]"
          >
            Skip for now
          </button>
          <p className="col-span-3 text-center text-[13px] font-medium text-[#475569]">
            Complete your contact &amp; delivery details
          </p>
        </div>

        {/* Step Progress Pill */}
        <div className="appearance-pill-surface flex items-center justify-between gap-2 rounded-full bg-[#FFFFFF] px-3.5 py-2.5 text-[12.5px] font-bold sm:text-[13px]">
          <span className="flex items-center gap-1.5 text-[#22499F]">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#22499F] text-[11px] font-black text-[#FFFFFF]">
              ✓
            </span>
            Email Verified
          </span>
          <div className="h-0.5 flex-1 bg-[#E2E8F0] rounded-full overflow-hidden">
            <div className="h-full w-full bg-[#22499F]" />
          </div>
          <span className="flex items-center gap-1.5 text-[#1E293B]">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[#22499F] text-[11px] font-black text-[#FFFFFF]">
              2
            </span>
            Delivery Setup
          </span>
        </div>

        {/* Status Toast */}
        {message.text && (
          <div
            role="alert"
            className={`flex items-center gap-2.5 rounded-[24px] px-4 py-3 text-[13px] font-semibold shadow-xs border animate-in fade-in duration-200 ${
              message.type === "error"
                ? "auth-error-banner"
                : "track-order-delivered"
            }`}
          >
            {message.type === "error" ? (
              <AlertCircle size={17} className="shrink-0" />
            ) : (
              <CheckCircle2 size={17} className="shrink-0" />
            )}
            <span>{message.text}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <ProfileSecurityCard
            needsPassword={needsPassword}
            showNameFields={editingName || Boolean(errors.first_name || errors.last_name) ||
              !isValidPersonName(form.first_name) || !isValidPersonName(form.last_name)}
            password={password}
            setPassword={setPassword}
            confirmPassword={confirmPassword}
            setConfirmPassword={setConfirmPassword}
            showPassword={showPassword}
            setShowPassword={setShowPassword}
            showConfirmPassword={showConfirmPassword}
            setShowConfirmPassword={setShowConfirmPassword}
            passwordChecks={passwordChecks}
            errors={errors}
            setErrors={setErrors}
            form={form}
            confirmPhone={confirmPhone}
            handleChange={handleChange}
            phoneChecking={phoneChecking}
            phoneAvailable={phoneAvailable}
            verifyPhoneAvailability={verifyPhoneAvailability}
          />

          {addressLoadError && (
            <div
              role="alert"
              className="minimum-order-notice flex items-center justify-between gap-3 rounded-[24px] border px-4 py-3 text-[13px] font-semibold"
            >
              <div className="flex items-center gap-2">
                <AlertCircle size={16} className="shrink-0" />
                <span>{addressLoadError}</span>
              </div>
              <button
                type="button"
                onClick={handleRetryAddresses}
                disabled={retryingAddresses}
                className="minimum-order-badge min-h-10 shrink-0 rounded-full border px-3 py-1.5 text-[12px] font-bold hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
              >
                {retryingAddresses ? "Retrying..." : "Retry"}
              </button>
            </div>
          )}

          <ProfileAddressCard
            requiresAddress={requiresAddress}
            addresses={addresses}
            isEditingAddress={isEditingAddress}
            hasHome={hasHome}
            hasOffice={hasOffice}
            startEditAddress={startEditAddress}
            handleDeleteAddress={handleDeleteAddress}
            startNewAddress={startNewAddress}
            addressForm={addressForm}
            setAddressForm={setAddressForm}
            errors={errors}
            setErrors={setErrors}
            handleAddressChange={handleAddressChange}
            DELIVERY_REGIONS={DELIVERY_REGIONS}
            setMessage={setMessage}
            setIsEditingAddress={setIsEditingAddress}
            setEditingAddressId={setEditingAddressId}
          />

          {termsStatus === "required" && (
            <div className="appearance-pill-surface rounded-[28px] bg-[#FFFFFF] p-4">
              <div className="flex items-start gap-2.5">
                <div className="relative grid size-6 shrink-0 place-items-center">
                  <input
                    id="checkout-terms"
                    name="terms"
                    type="checkbox"
                    checked={acceptedTerms}
                    onChange={(event) => setAcceptedTerms(event.target.checked)}
                    className="setup-consent-check peer size-6 appearance-none rounded-full border border-[#E2E8F0] bg-[#F0F8E8] cursor-pointer"
                  />
                  <Check size={15} strokeWidth={2.8} aria-hidden="true" className="pointer-events-none absolute opacity-0 peer-checked:opacity-100" />
                </div>
                <div className="text-sm text-[#1E293B]">
                  <label htmlFor="checkout-terms" className="cursor-pointer font-semibold">I agree to the Terms &amp; Conditions.</label>
                  <div className="flex flex-wrap gap-x-3">
                    <Link to="/terms" target="_blank" rel="noopener" className="font-medium text-[#22499F] no-underline">Read the Terms</Link>
                    <Link to="/privacy-policy" target="_blank" rel="noopener" className="font-medium text-[#22499F] no-underline">Privacy Policy</Link>
                  </div>
                </div>
              </div>
            </div>
          )}
          {termsStatus === "error" && (
            <div role="alert" className="appearance-pill-surface flex flex-wrap items-center justify-between gap-2 rounded-[24px] bg-[#FFFFFF] p-3 pl-4 text-sm">
              <span>Could not check account setup.</span>
              <button type="button" onClick={loadTermsStatus} className="appearance-pill-surface min-h-10 rounded-full bg-[#F0F8E8] px-3 text-xs font-bold text-[#22499F] cursor-pointer">Try again</button>
            </div>
          )}

          {/* ──────────────────────────────────────────────────────── */}
          {/* PRIMARY SUBMIT CTA                                       */}
          {/* ──────────────────────────────────────────────────────── */}
          <div className="space-y-3 pt-2">
            <button
              type="submit"
              disabled={saving || phoneChecking || termsStatus === "loading" || termsStatus === "error"}
              className="appearance-pill-primary flex min-h-[52px] w-full items-center justify-center gap-2 rounded-full bg-[#22499F] px-4 py-2 text-[15px] sm:text-[16px] font-black text-[#FFFFFF] transition-all hover:bg-[#1B3B82] active:scale-[0.99] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              {saving ? (
                <>
                  <LoadingSpinner size={16} />
                  <span>Saving Information...</span>
                </>
              ) : (
                <>
                  <span>Save Information &amp; Continue</span>
                  <ArrowRight size={18} strokeWidth={2.4} />
                </>
              )}
            </button>

            <div className="flex items-center justify-center gap-1.5 text-center text-[12.5px] font-semibold text-[#475569]">
              <ShieldCheck size={15} className="text-[#22499F] shrink-0" />
              <span>Your profile details are private &amp; securely encrypted.</span>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

export default ProfileSetup;
