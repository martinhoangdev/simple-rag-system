import { DocumentList } from "./document-list.tsx";
import { DropZone } from "./drop-zone.tsx";
import { ErrorBanner } from "./error-banner.tsx";
import { ViewSwitch } from "./view-switch.tsx";

export function App() {
  return (
    <>
      <header className="bg-lime text-charcoal">
        <div className="mx-auto flex max-w-[1000px] items-center justify-between gap-4 px-4 py-3">
          <h1 className="text-lg font-semibold">simple-rag-system</h1>
          <ViewSwitch />
        </div>
      </header>
      <main className="mx-auto max-w-[1000px] px-4 py-6">
        <ErrorBanner />
        <DropZone />
        <DocumentList />
      </main>
    </>
  );
}
