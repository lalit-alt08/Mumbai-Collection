import axios from "axios";
import API_URL from "../config/api.js";
import safeStorage from "../utils/safeStorage.js";

const CACHE_TTL_MS = 30_000;
export const SAVED_ADDRESSES_CHANGED = "mc_saved_addresses_changed";

let addressBook;

export function clearSavedAddresses() {
  const previous = addressBook;
  addressBook = undefined;
  clearTimeout(previous?.expirationTimer);
  previous?.controller.abort();
}

export function notifySavedAddressesChanged() {
  clearSavedAddresses();
  globalThis.window?.dispatchEvent(new Event(SAVED_ADDRESSES_CHANGED));
}

export function trackSavedAddressWrite(request) {
  // A lost response can still mean the server applied the change.
  return request.finally(() => {
    notifySavedAddressesChanged();
    safeStorage.setItem(SAVED_ADDRESSES_CHANGED, `${Date.now()}-${Math.random()}`);
  });
}

export async function loadSavedAddresses(userId) {
  const owner = String(userId);
  if (addressBook?.owner === owner &&
      (addressBook.expiresAt === undefined || addressBook.expiresAt > Date.now())) {
    return addressBook.promise;
  }

  clearSavedAddresses();
  const entry = { owner, controller: new AbortController() };
  addressBook = entry;
  entry.promise = (async () => {
    try {
      const { data } = await axios.get(`${API_URL}/addresses`, {
        withCredentials: true,
        signal: entry.controller.signal,
        timeout: 12000,
      });
      if (addressBook !== entry) throw new axios.CanceledError();
      if (!Array.isArray(data?.addresses)) throw new Error("Invalid address response");
      if (data.userId == null) {
        // During a rolling deployment, older backends can still serve uncached reads.
        clearSavedAddresses();
        return data.addresses;
      }
      if (String(data.userId) !== owner) throw new Error("Address response belongs to a different account");

      entry.expiresAt = Date.now() + CACHE_TTL_MS;
      entry.expirationTimer = setTimeout(() => {
        if (addressBook === entry) clearSavedAddresses();
      }, CACHE_TTL_MS);
      return data.addresses;
    } catch (error) {
      if (addressBook === entry) clearSavedAddresses();
      throw error;
    }
  })();
  return entry.promise;
}
