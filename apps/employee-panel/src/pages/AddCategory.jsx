import LoadingSpinner from "../components/LoadingSpinner.jsx";
import { getFriendlyErrorMessage } from "../utils/errorMessage.js";
import { useState, useRef, useEffect, useMemo } from "react";
import { useOutletContext } from "react-router-dom";
import {
  FolderPlus,
  FolderTree,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Layers,
  Lock,
  ChevronDown,
} from "lucide-react";
import {
  getCategories,
  createCategory,
  updateCategory,
  reorderCategories,
  uploadProductImage,
} from "../services/employeeApi.js";
import {
  compressImage,
  CATEGORY_MAX_DIMENSION,
  isAcceptedImage,
  isHeicFile,
  RAW_IMAGE_MAX_INPUT_BYTES,
  MAX_FILE_SIZE_BYTES,
} from "../utils/imageCompressor.js";

import AddCategoryForm from "../components/category/AddCategoryForm.jsx";
import CategoryOrderItem from "../components/category/CategoryOrderItem.jsx";
import UpdateCategoryModal from "../components/category/UpdateCategoryModal.jsx";
import SystemCategoryCard from "../components/category/SystemCategoryCard.jsx";
import { getCategoryImageUrl } from "../utils/categoryImage.js";

function AddCategory() {
  const { categoryAddRequest = 0 } = useOutletContext() || {};
  const lastCategoryAddRequest = useRef(categoryAddRequest);
  const fileInputRef = useRef(null);
  const updateFileInputRef = useRef(null);
  const isSubmittingRef = useRef(false);
  const isUpdatingRef = useRef(false);
  const isReorderingRef = useRef(false);
  const isMountedRef = useRef(true);
  const latestCategoriesRef = useRef([]);
  const queuedOrderRef = useRef(null);
  const savedOrderRef = useRef([]);
  const flushQueueRef = useRef(null);
  const debounceTimerRef = useRef(null);
  const retryTimerRef = useRef(null);
  const toastTimerRef = useRef(null);

  // Drag and Drop refs & state
  const draggedIndexRef = useRef(null);
  const [dragOverIndex, setDragOverIndex] = useState(null);
  const [isSavingOrder, setIsSavingOrder] = useState(false);

  // Existing Categories State
  const [categoriesList, setCategoriesList] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState("");

  // Add Category Toggle & Form State
  const [showAddForm, setShowAddForm] = useState(false);
  useEffect(() => {
    if (categoryAddRequest !== lastCategoryAddRequest.current) {
      lastCategoryAddRequest.current = categoryAddRequest;
      setParentId(0);
      setShowAddForm(true);
    }
  }, [categoryAddRequest]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [parentId, setParentId] = useState(0);
  const [image, setImage] = useState(null); // { file, preview, url, mediaId, uploaded, uploading, error }
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [createdCategory, setCreatedCategory] = useState(null);

  // Update Category Modal State
  const [editingCategory, setEditingCategory] = useState(null); // null or category object
  const [updateName, setUpdateName] = useState("");
  const [updateParentId, setUpdateParentId] = useState(0);
  const updateImageRequestRef = useRef(0);
  const [preparingUpdateImage, setPreparingUpdateImage] = useState(false);
  const [updateImageFile, setUpdateImageFile] = useState(null);
  const [updateImagePreview, setUpdateImagePreview] = useState("");
  const [updating, setUpdating] = useState(false);
  const [updateStatusText, setUpdateStatusText] = useState("");
  const [updateError, setUpdateError] = useState("");

  // Toast Notification State
  const [toast, setToast] = useState(null);

  const showToast = (message, type = "success") => {
    if (!isMountedRef.current) return;
    setToast({ message, type });
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      if (isMountedRef.current) {
        setToast(null);
      }
    }, 3500);
  };

  const isUncategorized = (category) => {
    return (
      String(category?.slug || "").toLowerCase() === "uncategorized" ||
      String(category?.name || "").toLowerCase() === "uncategorized"
    );
  };

  // Only top-level departments belong in the storefront category navigation
  // and merchandising order. Child categories remain separately manageable.
  const storefrontCategories = useMemo(
    () => categoriesList.filter((category) => !isUncategorized(category) && (!category.parent || Number(category.parent) === 0)),
    [categoriesList]
  );

  const subcategoryCategories = useMemo(
    () => categoriesList.filter((category) => !isUncategorized(category) && Number(category.parent) > 0),
    [categoriesList]
  );

  const topLevelCategories = storefrontCategories;

  const systemCategories = useMemo(() => {
    return categoriesList.filter((c) => isUncategorized(c));
  }, [categoriesList]);

  // Fetch live categories from WooCommerce
  const fetchCategoryList = async () => {
    try {
      setLoadingList(true);
      setListError("");
      const res = await getCategories();
      if (!isMountedRef.current) return;
      let list = [];
      if (res.success && Array.isArray(res.categories)) {
        list = res.categories;
      } else if (Array.isArray(res)) {
        list = res;
      }
      latestCategoriesRef.current = list;
      savedOrderRef.current = list.filter((c) => !isUncategorized(c) && (!c.parent || Number(c.parent) === 0)).map((c) => c.id);
      setCategoriesList(list);
    } catch (err) {
      if (!isMountedRef.current) return;
      setListError(getFriendlyErrorMessage(err, "Unable to load store categories right now. Please try again."));
    } finally {
      if (isMountedRef.current) {
        setLoadingList(false);
      }
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    fetchCategoryList();
    return () => {
      isMountedRef.current = false;
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
        void flushQueueRef.current?.();
      }
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isSavingOrder) return undefined;
    const warnBeforeUnload = (event) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [isSavingOrder]);

  // ─────────────────────────────────────────────────────────────
  // REORDERING (DRAG & DROP + TOUCH BUTTONS + PERSISTENCE)
  // ─────────────────────────────────────────────────────────────
  const handleDragStart = (e, storefrontIndex) => {
    draggedIndexRef.current = storefrontIndex;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(storefrontIndex));
  };

  const handleDragOver = (e, storefrontIndex) => {
    e.preventDefault();
    if (dragOverIndex !== storefrontIndex) {
      setDragOverIndex(storefrontIndex);
    }
  };

  const handleDrop = async (e, targetStorefrontIndex) => {
    e.preventDefault();
    const sourceStorefrontIndex = draggedIndexRef.current;
    setDragOverIndex(null);
    draggedIndexRef.current = null;

    const currentList = latestCategoriesRef.current.length > 0 ? latestCategoriesRef.current : categoriesList;
    const currentStorefront = currentList.filter(
      (c) => !isUncategorized(c) && (!c.parent || Number(c.parent) === 0)
    );

    if (
      sourceStorefrontIndex === null ||
      sourceStorefrontIndex === undefined ||
      sourceStorefrontIndex === targetStorefrontIndex ||
      targetStorefrontIndex >= currentStorefront.length
    ) {
      return;
    }

    // Reorder storefront array
    const updatedStorefront = [...currentStorefront];
    const [movedItem] = updatedStorefront.splice(sourceStorefrontIndex, 1);
    updatedStorefront.splice(targetStorefrontIndex, 0, movedItem);

    // Recombine with subcategories and system categories
    const subcategories = currentList.filter(
      (c) => !isUncategorized(c) && Number(c.parent) > 0
    );
    const system = currentList.filter((c) => isUncategorized(c));
    const fullUpdatedList = [...updatedStorefront, ...subcategories, ...system];

    latestCategoriesRef.current = fullUpdatedList;
    setCategoriesList(fullUpdatedList);
    scheduleCategoryOrderPersist(fullUpdatedList);
  };

  const handleDragEnd = () => {
    draggedIndexRef.current = null;
    setDragOverIndex(null);
  };

  // Move up/down handler for mobile touch controls
  const handleMoveCategory = async (storefrontIndex, direction) => {
    const newIndex = direction === "up" ? storefrontIndex - 1 : storefrontIndex + 1;
    const currentList = latestCategoriesRef.current.length > 0 ? latestCategoriesRef.current : categoriesList;
    const currentStorefront = currentList.filter(
      (c) => !isUncategorized(c) && (!c.parent || Number(c.parent) === 0)
    );

    if (newIndex < 0 || newIndex >= currentStorefront.length) return;

    const updatedStorefront = [...currentStorefront];
    const [movedItem] = updatedStorefront.splice(storefrontIndex, 1);
    updatedStorefront.splice(newIndex, 0, movedItem);

    const subcategories = currentList.filter(
      (c) => !isUncategorized(c) && Number(c.parent) > 0
    );
    const system = currentList.filter((c) => isUncategorized(c));
    const fullUpdatedList = [...updatedStorefront, ...subcategories, ...system];

    latestCategoriesRef.current = fullUpdatedList;
    setCategoriesList(fullUpdatedList);
    scheduleCategoryOrderPersist(fullUpdatedList);
  };

  // Debounced category order persistence with queued in-flight state and 409 retry
  const scheduleCategoryOrderPersist = (orderedList) => {
    queuedOrderRef.current = orderedList;
    setIsSavingOrder(true);

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      flushCategoryOrderQueue();
    }, 800);
  };

  const flushCategoryOrderQueue = async () => {
    if (isReorderingRef.current) return;
    if (!queuedOrderRef.current) return;

    const listToPersist = queuedOrderRef.current;
    queuedOrderRef.current = null;
    await executePersist(listToPersist);
  };
  flushQueueRef.current = flushCategoryOrderQueue;

  const executePersist = async (listToPersist, retryCount = 0) => {
    try {
      isReorderingRef.current = true;
      if (isMountedRef.current) setIsSavingOrder(true);

      const validIds = listToPersist
        .filter((category) => !isUncategorized(category) && (!category.parent || Number(category.parent) === 0))
        .map((c) => c.id);

      const idempotencyKey =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `idemp_cat_ord_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;

      await reorderCategories(validIds, {
        "X-Idempotency-Key": idempotencyKey,
      }, savedOrderRef.current);
      savedOrderRef.current = validIds;

      // If component unmounted while HTTP request was in flight, abort cleanly
      // If another order modification was queued while this request was in flight, execute it immediately
      if (queuedOrderRef.current) {
        const nextList = queuedOrderRef.current;
        queuedOrderRef.current = null;
        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
          debounceTimerRef.current = null;
        }
        await executePersist(nextList, 0);
        return;
      }

      isReorderingRef.current = false;
      if (!isMountedRef.current) return;
      setIsSavingOrder(false);
      showToast("Merchandising order saved & published!");
    } catch (err) {
      const status = err?.response?.status;
      const errorCode = err?.response?.data?.code;
      // Retry only HTTP 409 (REORDER_IN_PROGRESS) with bounded exponential backoff (1s, 2s, 4s).
      // Never retry LOCK_LOST (requires immediate abort & reload) or 400/401/403/500/503.
      if (status === 409 && errorCode === "REORDER_IN_PROGRESS" && retryCount < 3) {
        const delay = Math.pow(2, retryCount) * 1000;
        retryTimerRef.current = setTimeout(async () => {
          retryTimerRef.current = null;
          const hasNewQueuedOrder = Boolean(queuedOrderRef.current);
          const targetList = queuedOrderRef.current || listToPersist;
          queuedOrderRef.current = null;
          // A fresh user-queued order restarts with a fresh retry budget (retryCount = 0)
          await executePersist(targetList, hasNewQueuedOrder ? 0 : retryCount + 1);
        }, delay);
        return;
      }

      // Non-retryable error (e.g. LOCK_LOST, 400, 401, 403, 500) or retries exhausted
      isReorderingRef.current = false;
      queuedOrderRef.current = null;
      if (!isMountedRef.current) return;
      setIsSavingOrder(false);
      showToast(
        err?.response?.data?.message || "Failed to save category order. Refreshing list...",
        "error"
      );
      fetchCategoryList();
    }
  };

  // ─────────────────────────────────────────────────────────────
  // ADD CATEGORY HANDLERS
  // ─────────────────────────────────────────────────────────────
  const handleImageSelect = async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    const file = files[0];

    if (!isAcceptedImage(file)) {
      showToast(`"${file.name}" is not a supported image format.`, "error");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    if (file.size > RAW_IMAGE_MAX_INPUT_BYTES) {
      showToast(`"${file.name}" exceeds the 25MB maximum limit.`, "error");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    if (isHeicFile(file)) {
      showToast(
        `"${file.name}" is in HEIC format and not supported directly by your browser. Please select JPEG, PNG, or WebP.`,
        "error"
      );
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    // Compress category image client-side before upload (max 1200px preserving aspect ratio, WebP 0.85 with JPEG fallback)
    let fileToUpload = file;
    try {
      fileToUpload = await compressImage(file, { maxDimension: CATEGORY_MAX_DIMENSION });
    } catch (err) {
      if (isHeicFile(file) || err?.code === "HEIC_UNSUPPORTED") {
        showToast(
          `"${file.name}" is in HEIC format and not supported directly by your browser. Please select JPEG, PNG, or WebP.`,
          "error"
        );
        if (fileInputRef.current) fileInputRef.current.value = "";
        return;
      }
      // Fall back to original file if compression fails on standard images
    }

    if (isHeicFile(fileToUpload)) {
      showToast(
        `"${file.name}" is in HEIC format and cannot be uploaded. Please select JPEG, PNG, or WebP.`,
        "error"
      );
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    if (fileToUpload.size > MAX_FILE_SIZE_BYTES) {
      showToast(`"${file.name}" exceeds the 5MB upload limit after compression.`, "error");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    const preview = URL.createObjectURL(fileToUpload);
    const newImgState = {
      file: fileToUpload,
      preview,
      url: "",
      mediaId: null,
      uploaded: false,
      uploading: true,
      error: null,
    };

    setImage(newImgState);
    if (error) setError("");

    try {
      const uploadRes = await uploadProductImage(fileToUpload);
      if (uploadRes.success && (uploadRes.url || uploadRes.id)) {
        setImage({
          file: fileToUpload,
          preview,
          url: uploadRes.url,
          mediaId: uploadRes.id,
          uploaded: true,
          uploading: false,
          error: null,
        });
        showToast("Category image uploaded to WordPress Media Library!");
      } else {
        setImage({
          file: fileToUpload,
          preview,
          url: "",
          mediaId: null,
          uploaded: false,
          uploading: false,
          error: "Upload failed. Please try again.",
        });
        showToast("Failed to upload image.", "error");
      }
    } catch (err) {
      const message = getFriendlyErrorMessage(err, "Unable to confirm the image upload. Check the media library before retrying.");
      setImage({
        file: fileToUpload,
        preview,
        url: "",
        mediaId: null,
        uploaded: false,
        uploading: false,
        error: message,
      });
      showToast(message, "error");
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleRemoveImage = () => {
    if (image?.preview && typeof image.preview === "string" && image.preview.startsWith("blob:")) {
      URL.revokeObjectURL(image.preview);
    }
    setImage(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleCreateSubmit = async (e) => {
    e.preventDefault();

    if (isSubmittingRef.current || submitting) {
      return;
    }

    setError("");

    if (!name.trim()) {
      setError("Category Name is required.");
      return;
    }

    if (!image) {
      setError("Category image is required.");
      return;
    }

    if (image.uploading) {
      setError("Please wait for the image to finish uploading.");
      return;
    }

    const mediaId = Number(image.mediaId);
    const hasMediaId = Number.isInteger(mediaId) && mediaId > 0;
    if (!image.uploaded || (!hasMediaId && !image.url)) {
      setError("Category image upload failed. Please choose another image or retry.");
      return;
    }

    try {
      isSubmittingRef.current = true;
      setSubmitting(true);

      const payload = {
        name: name.trim(),
        description: description.trim(),
        parent: Number(parentId) || 0,
      };
      if (hasMediaId) payload.image_id = mediaId;
      if (image.url) payload.image_url = image.url;

      const idempotencyKey =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `idemp_cat_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;

      const res = await createCategory(payload, {
        "X-Idempotency-Key": idempotencyKey,
      });

      if (res.success && res.category) {
        setCreatedCategory(res.category);
        showToast(`Category "${res.category.name}" created successfully!`);
        fetchCategoryList();
      } else {
        setError(res.message || "Failed to create category in WooCommerce.");
      }
    } catch (err) {
      setError(
        getFriendlyErrorMessage(err, "Could not confirm the category was created. Check the category list before trying again.")
      );
    } finally {
      isSubmittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleResetCreateForm = () => {
    setName("");
    setDescription("");
    setParentId(0);
    setImage(null);
    setCreatedCategory(null);
    setError("");
  };

  // ─────────────────────────────────────────────────────────────
  // UPDATE CATEGORY HANDLERS
  // ─────────────────────────────────────────────────────────────
  const handleOpenUpdateModal = (cat) => {
    updateImageRequestRef.current += 1;
    setPreparingUpdateImage(false);
    setEditingCategory(cat);
    setUpdateName(cat.name || "");
    setUpdateParentId(typeof cat.parent === "number" ? cat.parent : 0);
    setUpdateImageFile(null);
    setUpdateImagePreview("");
    setUpdateError("");
    setUpdateStatusText("");
  };

  const handleCloseUpdateModal = () => {
    if (updating) return;
    updateImageRequestRef.current += 1;
    setPreparingUpdateImage(false);
    if (updateImagePreview && typeof updateImagePreview === "string" && updateImagePreview.startsWith("blob:")) {
      URL.revokeObjectURL(updateImagePreview);
    }
    setEditingCategory(null);
    setUpdateName("");
    setUpdateParentId(0);
    setUpdateImageFile(null);
    setUpdateImagePreview("");
    setUpdateError("");
    setUpdateStatusText("");
  };

  const handleUpdateImageSelect = async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;

    const file = files[0];

    if (!isAcceptedImage(file)) {
      showToast(`"${file.name}" is not a supported image format.`, "error");
      if (updateFileInputRef.current) updateFileInputRef.current.value = "";
      return;
    }

    if (file.size > RAW_IMAGE_MAX_INPUT_BYTES) {
      showToast(`"${file.name}" exceeds the 25MB maximum limit.`, "error");
      if (updateFileInputRef.current) updateFileInputRef.current.value = "";
      return;
    }

    if (isHeicFile(file)) {
      showToast(
        `"${file.name}" is in HEIC format and not supported directly by your browser. Please select JPEG, PNG, or WebP.`,
        "error"
      );
      if (updateFileInputRef.current) updateFileInputRef.current.value = "";
      return;
    }

    const request = ++updateImageRequestRef.current;
    setPreparingUpdateImage(true);

    // Compress category update image client-side (max 1200px preserving aspect ratio, WebP 0.85 with JPEG fallback)
    let fileToUpload = file;
    try {
      fileToUpload = await compressImage(file, { maxDimension: CATEGORY_MAX_DIMENSION });
    } catch (err) {
      if (request !== updateImageRequestRef.current) return;
      if (isHeicFile(file) || err?.code === "HEIC_UNSUPPORTED") {
        showToast(
          `"${file.name}" is in HEIC format and not supported directly by your browser. Please select JPEG, PNG, or WebP.`,
          "error"
        );
        if (updateFileInputRef.current) updateFileInputRef.current.value = "";
        return;
      }
      // Fall back to original file if compression fails on standard images
    } finally {
      if (request === updateImageRequestRef.current) setPreparingUpdateImage(false);
    }

    if (request !== updateImageRequestRef.current) return;
    if (isHeicFile(fileToUpload)) {
      showToast(
        `"${file.name}" is in HEIC format and cannot be uploaded. Please select JPEG, PNG, or WebP.`,
        "error"
      );
      if (updateFileInputRef.current) updateFileInputRef.current.value = "";
      return;
    }

    if (fileToUpload.size > MAX_FILE_SIZE_BYTES) {
      showToast(`"${file.name}" exceeds the 5MB upload limit after compression.`, "error");
      if (updateFileInputRef.current) updateFileInputRef.current.value = "";
      return;
    }

    if (updateImagePreview && typeof updateImagePreview === "string" && updateImagePreview.startsWith("blob:")) {
      URL.revokeObjectURL(updateImagePreview);
    }
    setUpdateImageFile(fileToUpload);
    setUpdateImagePreview(URL.createObjectURL(fileToUpload));
    if (updateError) setUpdateError("");
  };

  const handleCancelNewImage = () => {
    updateImageRequestRef.current += 1;
    setPreparingUpdateImage(false);
    if (updateImagePreview && typeof updateImagePreview === "string" && updateImagePreview.startsWith("blob:")) {
      URL.revokeObjectURL(updateImagePreview);
    }
    setUpdateImageFile(null);
    setUpdateImagePreview("");
    if (updateFileInputRef.current) updateFileInputRef.current.value = "";
  };

  const handleUpdateSubmit = async (e) => {
    e.preventDefault();

    if (isUpdatingRef.current || updating || preparingUpdateImage || !editingCategory) {
      return;
    }

    setUpdateError("");

    const trimmedName = updateName.trim();
    if (!trimmedName) {
      setUpdateError("Category Name cannot be empty.");
      return;
    }

    const nameChanged = trimmedName !== editingCategory.name;
    const imageChanged = !!updateImageFile;
    const parentChanged = (Number(updateParentId) || 0) !== (Number(editingCategory.parent) || 0);

    // If no changes were made, close modal cleanly
    if (!nameChanged && !imageChanged && !parentChanged) {
      handleCloseUpdateModal();
      return;
    }

    try {
      isUpdatingRef.current = true;
      setUpdating(true);

      const payload = {};

      if (nameChanged) {
        payload.name = trimmedName;
      }

      if (parentChanged) {
        payload.parent = Number(updateParentId) || 0;
      }

      if (imageChanged) {
        setUpdateStatusText("Uploading new image to WordPress...");
        const uploadRes = await uploadProductImage(updateImageFile);
        if (!uploadRes.success || (!uploadRes.id && !uploadRes.url)) {
          throw new Error(uploadRes.message || "Failed to upload new category image.");
        }
        const mediaId = Number(uploadRes.id);
        if (Number.isInteger(mediaId) && mediaId > 0) payload.image_id = mediaId;
        if (uploadRes.url) payload.image_url = uploadRes.url;
      }

      setUpdateStatusText("Updating WooCommerce category...");
      const idempotencyKey =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `idemp_cat_up_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;

      const res = await updateCategory(editingCategory.id, payload, {
        "X-Idempotency-Key": idempotencyKey,
      });

      if (res.success && res.category) {
        showToast(`Category "${res.category.name}" updated successfully!`);
        handleCloseUpdateModal();
        fetchCategoryList();
      } else {
        setUpdateError(res.message || "Failed to update category.");
      }
    } catch (err) {
      setUpdateError(
        getFriendlyErrorMessage(err, "Could not confirm the category update. Check the category list before trying again.")
      );
    } finally {
      isUpdatingRef.current = false;
      setUpdating(false);
      setUpdateStatusText("");
    }
  };

  return (
    <div className="space-y-6 sm:space-y-8 max-w-5xl mx-auto pb-16 px-1 sm:px-0">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed top-6 right-6 z-50 flex items-center gap-2.5 rounded-2xl px-5 py-3.5 text-xs font-bold text-white shadow-xl animate-in slide-in-from-top duration-300 ${
            toast.type === "error"
              ? "bg-rose-600 shadow-rose-600/30"
              : "bg-emerald-600 shadow-emerald-600/30"
          }`}
        >
          {toast.type === "error" ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}
          <span>{toast.message}</span>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* SECTION 1: ADD NEW CATEGORY FORM COMPONENT                    */}
      {/* ───────────────────────────────────────────────────────────── */}
      <AddCategoryForm
        show={showAddForm}
        onClose={() => setShowAddForm(false)}
        name={name}
        setName={setName}
        description={description}
        setDescription={setDescription}
        parentId={parentId}
        setParentId={setParentId}
        categories={categoriesList}
        image={image}
        onImageSelect={handleImageSelect}
        onRemoveImage={handleRemoveImage}
        fileInputRef={fileInputRef}
        submitting={submitting}
        error={error}
        setError={setError}
        createdCategory={createdCategory}
        onSubmit={handleCreateSubmit}
        onReset={handleResetCreateForm}
      />

      {/* ───────────────────────────────────────────────────────────── */}
      {/* SECTION 2: STOREFRONT CATEGORIES (MERCHANDISING REORDERABLE)  */}
      {/* ───────────────────────────────────────────────────────────── */}
      <div className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Layers size={18} className="text-gray-700" />
            <h2 className="text-sm font-black uppercase tracking-wider text-gray-900">
              Storefront Categories
            </h2>
            <span className="rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 px-2 py-0.5 text-xs font-extrabold">
              {storefrontCategories.length}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {isSavingOrder && (
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg animate-pulse">
                <LoadingSpinner size={13} />
                Saving order...
              </span>
            )}

            <button
              type="button"
              onClick={fetchCategoryList}
              disabled={loadingList}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-gray-500 hover:text-gray-800 transition cursor-pointer disabled:opacity-50"
            >
              {loadingList ? <LoadingSpinner size={13} /> : <RefreshCw size={13} />}
              Refresh
            </button>
          </div>
        </div>

        <p className="text-xs text-gray-500">
          💡 <span className="font-semibold text-gray-700">Desktop:</span> drag cards to reorder. <span className="font-semibold text-gray-700">Mobile:</span> tap [ ↑ ] / [ ↓ ] buttons to move departments up or down.
        </p>

        {listError && (
          <div className="flex items-center gap-2.5 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs font-bold text-rose-700">
            <AlertCircle size={16} className="shrink-0 text-rose-600" />
            <span>{listError}</span>
          </div>
        )}

        {loadingList ? (
          <div className="space-y-3">
            {[1, 2, 3, 4].map((n) => (
              <div
                key={n}
                className="h-20 rounded-2xl border border-gray-200 bg-white p-3.5 shadow-xs animate-pulse flex items-center gap-4"
              >
                <div className="h-12 w-12 rounded-xl bg-gray-100 shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-1/3 bg-gray-100 rounded" />
                  <div className="h-3 w-1/4 bg-gray-100 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : storefrontCategories.length === 0 ? (
          <div className="rounded-3xl border border-gray-200 bg-white p-10 text-center space-y-3 shadow-xs">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gray-100 text-gray-400">
              <FolderPlus size={24} />
            </div>
            <h3 className="text-sm font-bold text-gray-900">No storefront categories found</h3>
            <p className="text-xs text-gray-500">
              Click "+ Add Category" above to create your first department.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {storefrontCategories.map((category, index) => (
              <CategoryOrderItem
                key={category.id}
                category={category}
                index={index}
                totalCount={storefrontCategories.length}
                allCategories={categoriesList}
                isOver={dragOverIndex === index}
                onDragStart={handleDragStart}
                onDragOver={handleDragOver}
                onDrop={handleDrop}
                onDragEnd={handleDragEnd}
                onMoveUp={(idx) => handleMoveCategory(idx, "up")}
                onMoveDown={(idx) => handleMoveCategory(idx, "down")}
                onOpenUpdateModal={handleOpenUpdateModal}
              />
            ))}
          </div>
        )}
      </div>

      {/* ───────────────────────────────────────────────────────────── */}
      {/* SECTION 4: SYSTEM PROTECTED CATEGORIES (UNCATEGORIZED)        */}
      {/* ───────────────────────────────────────────────────────────── */}
      {systemCategories.length > 0 && (
        <div className="space-y-3 pt-4 border-t border-gray-200">
          <div className="flex items-center gap-2">
            <Lock size={16} className="text-amber-600" />
            <h3 className="text-xs font-black uppercase tracking-wider text-gray-600">
              System Category (Protected)
            </h3>
          </div>

          <div className="space-y-2">
            {systemCategories.map((category) => (
              <SystemCategoryCard key={category.id} category={category} />
            ))}
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* UPDATE CATEGORY MODAL COMPONENT                               */}
      {/* ───────────────────────────────────────────────────────────── */}
      <UpdateCategoryModal
        editingCategory={editingCategory}
        updateName={updateName}
        setUpdateName={setUpdateName}
        updateParentId={updateParentId}
        setUpdateParentId={setUpdateParentId}
        categories={categoriesList}
        updateImageFile={updateImageFile}
        updateImagePreview={updateImagePreview}
        updateFileInputRef={updateFileInputRef}
        onUpdateImageSelect={handleUpdateImageSelect}
        onCancelNewImage={handleCancelNewImage}
        updating={updating}
        preparingImage={preparingUpdateImage}
        updateStatusText={updateStatusText}
        updateError={updateError}
        setUpdateError={setUpdateError}
        onClose={handleCloseUpdateModal}
        onSubmit={handleUpdateSubmit}
      />
    </div>
  );
}

export default AddCategory;
