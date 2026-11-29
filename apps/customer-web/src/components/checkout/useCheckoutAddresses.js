import { useState, useEffect } from "react";
import axios from "axios";
import API_URL from "../../config/api.js";
import safeStorage from "../../utils/safeStorage.js";

export function useCheckoutAddresses({
  user,
  isAuthenticated,
  handleSessionExpired,
  locationState,
  setError,
}) {
  const currentUserId = isAuthenticated ? user?.id : null;
  const [addressBook, setAddressBook] = useState(null);
  const [selectedAddressId, setSelectedAddressId] = useState(null);
  const ownsAddressBook = Boolean(currentUserId && addressBook?.userId === currentUserId);
  const addresses = ownsAddressBook ? addressBook.addresses : [];

  const [loadingAddresses, setLoadingAddresses] = useState(true);
  const [addressLoadFailed, setAddressLoadFailed] = useState(false);
  const [addressRetry, setAddressRetry] = useState(0);
  const [addressSignInRequired, setAddressSignInRequired] = useState(false);

  useEffect(() => {
    if (!currentUserId) {
      setAddressBook(null);
      setSelectedAddressId(null);
      setAddressLoadFailed(false);
      setLoadingAddresses(false);
      return;
    }

    let isMounted = true;
    const controller = new AbortController();
    const selectedAddressKey = `selected_address_id_${currentUserId}`;

    const loadAddresses = async () => {
      try {
        setLoadingAddresses(true);
        setAddressLoadFailed(false);
        setError("");

        const response = await axios.get(`${API_URL}/addresses`, {
          withCredentials: true,
          signal: controller.signal,
          timeout: 12000,
        });

        if (!isMounted) return;

        if (!Array.isArray(response.data?.addresses)) throw new Error("Invalid address response");
        const savedAddresses = response.data.addresses;
        setAddressSignInRequired(false);

        setAddressBook({ userId: currentUserId, addresses: savedAddresses });

        if (savedAddresses.length > 0) {
          const preferredId = safeStorage.getItem(selectedAddressKey);
          const chosenAddress = savedAddresses.find((a) => String(a.id) === String(locationState?.selectedAddressId))
            || savedAddresses.find((a) => String(a.id) === preferredId)
            || savedAddresses[0];
          const nextId = String(chosenAddress.id);
          setSelectedAddressId(nextId);
          safeStorage.setItem(selectedAddressKey, nextId);
        } else {
          setSelectedAddressId(null);
          safeStorage.removeItem(selectedAddressKey);
        }
      } catch (error) {
        if (!isMounted) return;
        setAddressBook({ userId: currentUserId, addresses: [] });
        setSelectedAddressId(null);
        if (error.response?.status === 401) {
          setAddressSignInRequired(true);
          setAddressLoadFailed(false);
          setError("");
          handleSessionExpired?.({ checkout: true });
        } else {
          setAddressLoadFailed(true);
        }
      } finally {
        if (isMounted) {
          setLoadingAddresses(false);
        }
      }
    };

    loadAddresses();

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [currentUserId, locationState?.selectedAddressId, addressRetry]);

  const selectedAddress = addresses.find(
    (address) => String(address.id) === String(selectedAddressId)
  );

  return {
    addresses,
    selectedAddressId: ownsAddressBook ? selectedAddressId : null,
    setSelectedAddressId,
    selectedAddress,
    loadingAddresses: loadingAddresses || Boolean(currentUserId && !ownsAddressBook),
    addressLoadFailed,
    setAddressRetry,
    addressSignInRequired,
    setAddressSignInRequired,
  };
}
