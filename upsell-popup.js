(() => {
  // File galti se do baar load ho to listeners double na lagein
  if (window.__upsellPopupLoaded) return;

  const modal = document.getElementById("custom-upsell-modal");
  if (!modal) return;
  window.__upsellPopupLoaded = true;

  if (modal.parentElement !== document.body) document.body.appendChild(modal);

  const $ = (id) => document.getElementById(id);
  const addBothBtn = $("upsell-add-both-btn");
  const skipBtn = $("upsell-skip-btn");
  const closeBtn = $("upsell-close-btn");
  const discountedPriceEl = $("upsell-discounted-price");
  const originalPriceEl = $("upsell-original-price");
  const titleEl = $("upsell-product-title");
  const descriptionEl = $("upsell-description");
  const imgEl = $("upsell-product-img");
  const variantWrapperEl = $("upsell-variant-wrapper");
  const variantSelectEl = $("upsell-variant-select");
  const badgeEl = $("upsell-badge");
  const modalTitleEl = $("upsell-modal-title");
  const modaldescriptionEl = $("upsell-persnol-discription");
  const thumbsEl = $("upsell-thumbs");

  const fallbackDiscount = Number(modal.dataset.discountPercent || 10);
  const popupTime = Number(modal.dataset.popupTime || 5);
  const upsellAddText = modal.dataset.upsellAddText || "Add to Cart with Upsell";

  const getDiscount = () => Number(activeUpsell?.discountPercent) || fallbackDiscount;

  const currentHandle = (modal.dataset.currentProductHandle || "").trim();
  const root = window.Shopify?.routes?.root || "/";

  const QUICK_VIEW =
    "quick-add-modal, quick-view-modal, quick-view, .quick-view-modal, .quick-view, [id*='QuickView'], dialog";

  const OFFER_SECONDS = popupTime * 60; // countdown ka time (seconds)

  let busy = false;
  let pendingItems = []; // main item(s): normal product ya bundle
  let activeUpsell = null;
  let selectedVariant = null;

  /* ---------- Countdown ---------- */

  let offerCountdownInterval;

  function offerInitCountdown() {
    clearInterval(offerCountdownInterval);

    let timeLeft = OFFER_SECONDS;

    const timer = document.getElementById("popup-countdown");
    const expired = document.getElementById("popup-expired");

    if (!timer || !expired) return;

    timer.style.display = "block";
    expired.style.display = "none";

    function updateCountdown() {
      const minutes = Math.floor(timeLeft / 60);
      const seconds = timeLeft % 60;

      timer.textContent =
        String(minutes).padStart(2, "0") + ":" + String(seconds).padStart(2, "0");

      if (timeLeft <= 0) {
        clearInterval(offerCountdownInterval);
        timer.style.display = "none";
        expired.style.display = "block";
        return;
      }

      timeLeft--;
    }

    updateCountdown();
    offerCountdownInterval = setInterval(updateCountdown, 1000);
  }

  /* ---------- Upsell data ---------- */

  function readPageData(doc) {
    try {
      const el = doc.getElementById("current-product-upsell-json");
      return el ? JSON.parse(el.textContent.trim()) : null;
    } catch (err) {
      console.warn("Upsell JSON  wrong:", err);
      return null;
    }
  }

  const cache = new Map();
  const initialData = readPageData(document);
  if (currentHandle && initialData) cache.set(currentHandle, initialData);

  async function getProductData(handle) {
    if (cache.has(handle)) return cache.get(handle);
    try {
      const res = await fetch(`${root}products/${encodeURIComponent(handle)}`, {
        headers: { Accept: "text/html" },
        signal: AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined,
      });
      if (!res.ok) return null;
      const data = readPageData(new DOMParser().parseFromString(await res.text(), "text/html"));
      if (data) cache.set(handle, data);
      return data;
    } catch (err) {
      console.warn("Upsell lookup fail:", err);
      return null;
    }
  }

  function handleFromUrl(url) {
    const match = String(url || "").match(/\/products\/([^/?#]+)/);
    return match ? decodeURIComponent(match[1]) : "";
  }

  // Button ke aas-paas se possible product handles (sabse nazdeek pehle)
  function collectHandles(form, button) {
    const handles = new Set();
    const add = (h) => h && handles.add(h);

    add(button.getAttribute("data-product-handle"));
    add(form.getAttribute("data-product-handle"));

    let node = form;
    while (node && node !== document.body && handles.size < 4) {
      add(node.getAttribute("data-product-handle"));
      add(handleFromUrl(node.getAttribute("data-product-url") || node.getAttribute("data-url")));
      node.querySelectorAll('a[href*="/products/"]').forEach((a) => {
        if (handles.size < 4) add(handleFromUrl(a.getAttribute("href")));
      });
      node = node.parentElement;
    }

    add(handleFromUrl(window.location.pathname));
    return Array.from(handles);
  }

  // Sirf wahi data use karo jisme add ho raha variant sach me maujood hai
  async function findUpsell(variantId, handles) {
    const matches = (data) => data?.productVariantIds?.includes(variantId);

    if (matches(initialData)) return initialData.upsell;

    for (const handle of handles) {
      const data = await getProductData(handle);
      if (matches(data)) return data.upsell;
    }
    return null;
  }

  /* ---------- Main product item ---------- */

  function extractMainItem(form) {
    const formData = new FormData(form);
    const id = Number(formData.get("id") || form.querySelector('[name="id"]')?.value);
    if (!id) return null;

    const quantity = Number(formData.get("quantity") || 1);
    const item = { id, quantity: quantity >= 1 ? quantity : 1 };

    const sellingPlan = formData.get("selling_plan");
    if (sellingPlan) item.selling_plan = Number(sellingPlan);

    const properties = {};
    for (const [key, value] of formData.entries()) {
      const match = key.match(/^properties\[(.+)\]$/);
      if (match && typeof value === "string" && value.trim() !== "") {
        properties[match[1]] = value;
      }
    }
    if (Object.keys(properties).length) item.properties = properties;

    return item;
  }

  /* ---------- Quick view band karna ---------- */

  function closeQuickView(qv) {
    if (!qv || !qv.isConnected || qv === modal || qv.contains(modal)) return;

    // Theme ka apna close method / button use karo.
    // hidden attribute khud mat lagao, warna quick view dobara nahi khulta.
    if (typeof qv.hide === "function") return qv.hide();
    if (typeof qv.close === "function") return qv.close();

    qv.querySelector(
      '[id^="ModalClose-"], [data-modal-close], [data-quick-view-close], .quick-view__close, [aria-label="Close"]'
    )?.click();
  }

  /* ---------- Popup UI ---------- */

  function formatMoney(cents) {
    return new Intl.NumberFormat(document.documentElement.lang || "en", {
      style: "currency",
      currency: window.Shopify?.currency?.active || modal.dataset.currency || "INR",
    }).format(cents / 100);
  }

  function setMainImage(src) {
    if (!imgEl) return;
    imgEl.hidden = !src;
    if (src) {
      imgEl.src = src;
      imgEl.alt = activeUpsell?.title || "";
    }
    thumbsEl?.querySelectorAll(".upsell-thumb").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.src === src);
    });
  }
 

  // Upsell product ki saari images ke thumbnails (2 ya zyada ho tabhi dikhao)
  function renderThumbs(upsell) {
    if (!thumbsEl) return;
    thumbsEl.replaceChildren();

    const images = upsell.images || [];
    thumbsEl.hidden = images.length < 2;

    if (images.length >= 2) {
      images.forEach((image, index) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "upsell-thumb";
        btn.dataset.src = image.src;
        btn.setAttribute("aria-label", `${upsell.title} image ${index + 1}`);

        const img = document.createElement("img");
        img.src = image.thumb || image.src;
        img.alt = "";
        img.loading = "lazy";
        btn.appendChild(img);

        btn.addEventListener("click", () => setMainImage(image.src));
        thumbsEl.appendChild(btn);
      });
    }

    // Default: first image dikhao aur uska thumb active karo
    if (images.length) setMainImage(images[0].src);
  }

  function showVariant(variant) {
    selectedVariant = variant;
    const discountPercent = getDiscount();
    if (badgeEl) badgeEl.textContent = `${discountPercent}% OFF`;
    if (modalTitleEl) modalTitleEl.textContent = activeUpsell?.upseltitle;
    if (modaldescriptionEl) modaldescriptionEl.textContent = activeUpsell?.upselldescription;

    if (titleEl) titleEl.textContent = activeUpsell.title;

    setMainImage(variant.image || activeUpsell.image);

    if (originalPriceEl) originalPriceEl.textContent = formatMoney(variant.priceCents);
    if (discountedPriceEl) {
      discountedPriceEl.textContent = formatMoney(
        Math.round(variant.priceCents * (1 - discountPercent / 100))
      );
    }

    if (addBothBtn) {
      addBothBtn.disabled = !variant.availableForSale;
      addBothBtn.textContent = variant.availableForSale
        ? `${upsellAddText}`
        : "Selected Variant Sold Out";
    }
  }

  function openModal(mainItems, upsell) {
    pendingItems = mainItems;
    activeUpsell = upsell;
    const firstAvailable = upsell.variants.find((v) => v.availableForSale);

    if (variantSelectEl) {
      variantSelectEl.innerHTML = "";
      upsell.variants.forEach((v) => {
        const option = new Option(v.availableForSale ? v.title : `${v.title} (Sold Out)`, v.id);
        option.disabled = !v.availableForSale;
        variantSelectEl.add(option);
      });
      variantSelectEl.value = String(firstAvailable.id);
    }

    if (variantWrapperEl) {
      variantWrapperEl.hidden =
        upsell.variants.length === 1 && upsell.variants[0].title === "Default Title";
    }

    // Upsell product ka description (khali ho to chhupa do)
    if (descriptionEl) {
      descriptionEl.textContent = upsell.description || "";
      descriptionEl.hidden = !upsell.description;
    }

    renderThumbs(upsell);
    showVariant(firstAvailable);
    if (upsell.images?.length) setMainImage(upsell.images[0].src);
    modal.hidden = false;
    offerInitCountdown();
  }

  function closeModal() {
    modal.hidden = true;
    clearInterval(offerCountdownInterval);
    thumbsEl?.replaceChildren();
    pendingItems = [];
    activeUpsell = null;
    selectedVariant = null;
  }

  /* ---------- Cart ---------- */

  const DRAWER_SELECTORS = [
    "cart-drawer",
    "cart-notification",
    "#CartDrawer",
    "#cart-drawer",
    "[data-cart-drawer]",
    ".cart-drawer",
  ];

  // Priority ke hisaab se pehla milne wala drawer
  function getDrawer() {
    for (const selector of DRAWER_SELECTORS) {
      const el = document.querySelector(selector);
      if (el) return el;
    }
    return null;
  }

  function getSectionIds() {
    const drawer = getDrawer();
    const ids = new Set();

    const hostId = drawer?.closest("[id^='shopify-section-']")?.id;
    if (hostId) ids.add(hostId.replace("shopify-section-", ""));

    (drawer?.getSectionsToRender?.() || []).forEach((s) => ids.add(s.section || s.id));

    ids.add("cart-drawer");
    ids.add("cart-icon-bubble");

    // Shopify ek request me max 5 sections deta hai
    return Array.from(ids).filter(Boolean).slice(0, 5);
  }

  async function addToCart(items) {
    const res = await fetch(`${root}cart/add.js`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        items,
        sections: getSectionIds(),
        sections_url: window.location.pathname,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.description || "Cart me add nahi ho paya");
    return data;
  }

  function updateSections(sections) {
    Object.entries(sections || {}).forEach(([id, html]) => {
      if (!html) return;
      const parsed = new DOMParser().parseFromString(html, "text/html");
      const current =
        document.getElementById(`shopify-section-${id}`) || document.getElementById(id);
      const next =
        parsed.getElementById(`shopify-section-${id}`) ||
        parsed.getElementById(id) ||
        parsed.querySelector(".shopify-section");
      if (current && next) current.innerHTML = next.innerHTML;
    });
  }

  function openDrawer(drawer) {
    if (typeof drawer.open === "function") return drawer.open();

    const toggle = document.querySelector(
      '[data-cart-drawer-toggle], [aria-controls="CartDrawer"], [aria-controls="cart-drawer"], .js-drawer-open-cart'
    );
    if (toggle) return toggle.click();

    drawer.classList.remove("is-empty", "hidden");
    drawer.classList.add("active", "open", "is-open");
    drawer.removeAttribute("hidden");
    drawer.setAttribute("open", "");
    drawer.setAttribute("aria-hidden", "false");
  }

  async function showCart(response) {
    const drawer = getDrawer();

    // Theme me drawer hai hi nahi (ya cart page par ho) tabhi cart page
    if (!drawer || window.location.pathname === `${root}cart`) {
      window.location.href = `${root}cart`;
      return;
    }

    try {
      // Dawn jaisi themes
      if (typeof drawer.renderContents === "function" && response.sections) {
        const first = response.items?.[0];
        drawer.classList.remove("is-empty");
        drawer.renderContents({ ...response, id: first?.id, key: first?.key });
        return;
      }
    } catch (err) {
      console.warn("renderContents fail, fallback use ho raha hai:", err);
    }

    // Baaki themes
    updateSections(response.sections);

    const cart = await fetch(`${root}cart.js`).then((r) => r.json()).catch(() => null);
    const emit = (name, detail) =>
      document.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
    emit("cart:updated", { cart });
    emit("cart:refresh", { cart, open: true });
    emit("ajaxProduct:added", { product: response });

    // Section replace hone ke baad drawer element naya ho sakta hai
    openDrawer(getDrawer() || drawer);
  }

  async function submitItems(items, quickView) {
    try {
      const response = await addToCart(items);
      closeModal();
      closeQuickView(quickView);
      await showCart(response);
    } catch (err) {
      console.error("Upsell cart error:", err);
      closeModal();
      alert(err.message);
    }
  }

  /* ---------- Shared entry point (form button + bundle button) ---------- */

  // items = [{ id, quantity, ... }], options.handles = product handles (upsell lookup ke liye)
  async function handleItems(items, { handles = [], quickView = null } = {}) {
    if (busy || !modal.hidden || !items?.length) return;
    busy = true;

    try {
      // Bundle me jis bhi item ka upsell mile, pehla use karo
      let upsell = null;
      for (const item of items) {
        upsell = await findUpsell(Number(item.id), handles);
        if (upsell) break;
      }

      const showPopup =
        upsell?.variants?.some((v) => v.availableForSale) &&
        // upsell product pehle se bundle me ho to popup skip
        !upsell.variants.some((v) => items.some((i) => Number(i.id) === v.id));

      if (showPopup) {
        closeQuickView(quickView);
        openModal(items, upsell);
      } else {
        await submitItems(items, quickView);
      }
    } finally {
      busy = false;
    }
  }

  /* ---------- Add to cart intercept (normal forms) ---------- */

  function isCartForm(form) {
    return (
      form instanceof HTMLFormElement &&
      (form.getAttribute("action") || "").includes("/cart/add")
    );
  }

  // "Choose options" / Quick view kholne wale button ko mat roko
  function isQuickViewOpener(button) {
    return (
      button.hasAttribute("data-product-url") ||
      button.closest("modal-opener, [data-quick-view]") !== null
    );
  }

  async function intercept(event, form, button) {
    if (modal.contains(button) || isQuickViewOpener(button)) return;
    if (button.closest(".shopify-payment-button")) return; // Buy it now
    // Bundle / custom button: apna click handler window.UpsellPopup.add() se chalayega
    if (button.closest("[data-upsell-skip]")) return;

    const mainItem = extractMainItem(form);
    if (!mainItem) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    // Quick view band hone se pehle saari info nikaal lo
    await handleItems([mainItem], {
      handles: collectHandles(form, button),
      quickView: button.closest(QUICK_VIEW),
    });
  }

  document.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest(
        'button, input[type="submit"], [data-action="add-to-cart"]'
      );
      if (!button) return;

      const isSubmit = button.type === "submit";
      if (!isSubmit && !button.matches('[data-action="add-to-cart"]')) return;

      // button.form "form=..." attribute wale bahar ke buttons bhi pakadta hai
      const form = button.form || button.closest("form");
      if (isCartForm(form)) intercept(event, form, button);
    },
    true
  );

  // Enter key se submit hone wale case ke liye
  document.addEventListener(
    "submit",
    (event) => {
      if (isCartForm(event.target)) {
        intercept(event, event.target, event.submitter || event.target);
      }
    },
    true
  );

  /* ---------- Popup buttons ---------- */

  async function finishFromModal(withUpsell) {
    if (busy || !pendingItems.length) return;
    if (withUpsell && !selectedVariant?.availableForSale) return;
    busy = true;
    const discountPercent = getDiscount();

    const items = [...pendingItems];
    if (withUpsell) {
      items.push({
        id: selectedVariant.id,
        quantity: 1,
        properties: {
          _upsell_offer: "true",
          _upsell_discount_percent: String(discountPercent),
        },
      });
    }

    try {
      await submitItems(items);
    } finally {
      busy = false;
    }
  }

  variantSelectEl?.addEventListener("change", () => {
    const found = activeUpsell?.variants.find((v) => String(v.id) === variantSelectEl.value);
    if (found) showVariant(found);
  });

  addBothBtn?.addEventListener("click", () => finishFromModal(true));
  skipBtn?.addEventListener("click", () => finishFromModal(false));
  closeBtn?.addEventListener("click", () => finishFromModal(false));
  modal.addEventListener("click", (event) => {
    if (event.target === modal) finishFromModal(false);
  });

  /* ---------- Public API: bundle / custom blocks yahan se popup trigger karein ---------- */

  window.UpsellPopup = {
    add: (items, options) => handleItems(items, options),
  };
})();
