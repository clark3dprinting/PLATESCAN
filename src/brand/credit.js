/**
 * PlateScan creator identity.
 * Copyright (c) Crossley Clark. Attribution required — see LICENSE / NOTICE.
 *
 * This module is the single source of truth for the public credit mark.
 * Removing or hiding it violates the project license.
 */

export const CREATOR = Object.freeze({
  name: "Crossley Clark",
  product: "PlateScan",
  year: 2026,
  notice: "Created by Crossley Clark",
  url: "",
});

Object.freeze(CREATOR);

const MARK_ID = "platescan-creator-mark";

export function creditText() {
  return `${CREATOR.product} · © ${CREATOR.year} ${CREATOR.name}`;
}

export function ensureCreatorMark(root = document.body) {
  if (typeof document === "undefined") return null;
  let el = document.getElementById(MARK_ID);
  if (!el) {
    el = document.createElement("footer");
    el.id = MARK_ID;
    el.className = "creator-mark";
    el.setAttribute("data-platescan-credit", "1");
    el.setAttribute("aria-label", "Product credit");
    root.appendChild(el);
  }
  el.textContent = creditText();
  el.hidden = false;
  el.style.display = "";
  // Soft lock against casual CSS hide on this node
  el.style.visibility = "visible";
  el.style.opacity = "1";
  return el;
}

/** Re-assert credit if someone deletes the footer from the live DOM. */
export function watchCreatorMark(root = document.body) {
  ensureCreatorMark(root);
  const mo = new MutationObserver(() => {
    const el = document.getElementById(MARK_ID);
    if (!el || !root.contains(el) || el.hidden || el.textContent !== creditText()) {
      ensureCreatorMark(root);
    }
  });
  mo.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
  // Also periodic check (covers style hacks / display:none on ancestors less reliably)
  const timer = setInterval(() => ensureCreatorMark(root), 4000);
  return () => {
    mo.disconnect();
    clearInterval(timer);
  };
}

export function printConsoleBanner() {
  try {
    console.info(
      `%c${CREATOR.product}%c ${CREATOR.notice} · © ${CREATOR.year}`,
      "font-weight:700;font-size:12px",
      "color:#666;font-size:11px"
    );
  } catch {
    // ignore
  }
}
