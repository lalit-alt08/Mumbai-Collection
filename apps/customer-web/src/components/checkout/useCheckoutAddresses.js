import { useState, useEffect, useRef, useCallback } from "react";
import { loadSavedAddresses, SAVED_ADDRESSES_CHANGED } from "../../services/savedAddresses.js";
import safeStorage from "../../utils/safeStorage.js";

const DELIVERY_FIELDS = ["type", "first_name", "last_name", "full_name", "email", "phone", "address_line1", "address_line2", "city", "state", "pincode"];

export function useCheckoutAddresses({
  user,
  isAuthenticated,
  handleSessionExpired,
  locationState,
  setError,
}) {
  const currentUserId = isAuthenticated ? user?.id : null;
  const routeAddressId = locationState?.selectedAddressId;
  const [addressBook, setAddressBook] = useState(null);
  const [selection, setSelection] = useState(null);
  const selectionRef = useRef(null);
  const revisionRef = useRef(0);
  const getAddressRevision = useCallback(() => revisionRef.current, []);
  const ownsAddressBook = Boolean(currentUserId && addressBook?.userId === currentUserId);
  const addresses = ownsAddressBook ? addressBook.addresses : [];

  const [loadingAddresses, setLoadingAddresses] = useState(true);
  const [addressLoadFailed, setAddressLoadFailed] = useState(false);
  const [addressRetry, setAddressRetry] = useState(0);
  const [addressSignInRequired, setAddressSignInRequired] = useState(false);
  const selectedAddressKey = `selected_address_id_${currentUserId}`;

  const saveSelection = useCallback((address, needsConfirmation = false) => {
    const next = { userId: currentUserId, routeAddressId, address, needsConfirmation };
    selectionRef.current = next;
    setSelection(next);
    if (address) safeStorage.setItem(selectedAddressKey, String(address.id));
    else safeStorage.removeItem(selectedAddressKey);
  }, [currentUserId, routeAddressId, selectedAddressKey]);

  useEffect(() => {
    if (!currentUserId) return;
    const refresh = () => {
      revisionRef.current += 1;
      setLoadingAddresses(true);
      setAddressRetry((value) => value + 1);
    };
    window.addEventListener(SAVED_ADDRESSES_CHANGED, refresh);
    return () => window.removeEventListener(SAVED_ADDRESSES_CHANGED, refresh);
  }, [currentUserId]);

  useEffect(() => {
    if (!currentUserId) {
      setAddressBook(null);
      selectionRef.current = null;
      setSelection(null);
      setAddressLoadFailed(false);
      setLoadingAddresses(false);
      return;
    }

    let isMounted = true;
    const revision = revisionRef.current;
    const isCurrentRead = () => isMounted && revisionRef.current === revision;

    const loadAddresses = async () => {
      try {
        setLoadingAddresses(true);
        setAddressLoadFailed(false);
        setError("");

        const savedAddresses = await loadSavedAddresses(currentUserId);

        if (!isCurrentRead()) return;

        setAddressSignInRequired(false);

        setAddressBook({ userId: currentUserId, addresses: savedAddresses });

        const previous = selectionRef.current;
        if (previous?.userId === currentUserId && previous.routeAddressId === routeAddressId) {
          if (previous.needsConfirmation) return;
          if (previous.address) {
            const current = savedAddresses.find((address) => String(address.id) === String(previous.address.id));
            const changed = !current || DELIVERY_FIELDS.some((field) => (current[field] ?? "") !== (previous.address[field] ?? ""));
            saveSelection(changed ? null : current, changed);
            return;
          }
        }

        const preferredId = safeStorage.getItem(selectedAddressKey);
        const chosenAddress = savedAddresses.find((a) => String(a.id) === String(routeAddressId))
          || savedAddresses.find((a) => String(a.id) === preferredId)
          || savedAddresses[0];
        saveSelection(chosenAddress || null);
      } catch (error) {
        if (!isCurrentRead()) return;
        setAddressBook({ userId: currentUserId, addresses: [] });
        if (error.response?.status === 401) {
          setAddressSignInRequired(true);
          setAddressLoadFailed(false);
          setError("");
          handleSessionExpired?.({ checkout: true });
        } else {
          setAddressLoadFailed(true);
        }
      } finally {
        if (isCurrentRead()) {
          setLoadingAddresses(false);
        }
      }
    };

    loadAddresses();

    return () => {
      isMounted = false;
    };
  }, [currentUserId, routeAddressId, addressRetry, saveSelection]);

  const selectedAddress = ownsAddressBook && selection?.userId === currentUserId
    ? addresses.find((address) => String(address.id) === String(selection.address?.id))
    : undefined;
  const selectAddress = (addressId) => {
    if (loadingAddresses) return;
    const address = addresses.find((entry) => String(entry.id) === String(addressId));
    if (!address) return;
    revisionRef.current += 1;
    saveSelection(address);
  };

  return {
    addresses,
    selectedAddressId: selectedAddress ? String(selectedAddress.id) : null,
    selectAddress,
    selectedAddress,
    addressNeedsConfirmation: selection?.userId === currentUserId && selection?.needsConfirmation === true,
    getAddressRevision,
    loadingAddresses: loadingAddresses || Boolean(currentUserId && !ownsAddressBook),
    addressLoadFailed,
    setAddressRetry,
    addressSignInRequired,
    setAddressSignInRequired,
  };
}
