import { useSyncExternalStore } from "react";

export type View = "documents" | "ask";

// The active view lives in the URL hash, so no router library is needed
// (docs/specs/ask-view.md, decision 1): `#/ask` is Ask, anything else is Documents.
const ASK_HASH = "#/ask";
const DOCUMENTS_HASH = "#/";

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function currentView(): View {
  return window.location.hash === ASK_HASH ? "ask" : "documents";
}

export function useView(): View {
  return useSyncExternalStore(subscribe, currentView);
}

export function showView(view: View): void {
  window.location.hash = view === "ask" ? ASK_HASH : DOCUMENTS_HASH;
}
