import { AskView } from "./ask-view.tsx";
import { DocumentList } from "./document-list.tsx";
import { DropZone } from "./drop-zone.tsx";
import { ErrorBanner } from "./error-banner.tsx";
import { useAskSession } from "./use-ask-session.ts";
import { useView } from "./use-view.ts";
import { ViewSwitch } from "./view-switch.tsx";

export function App() {
  const view = useView();
  const askSession = useAskSession();
  return (
    <>
      <header className="bg-lime text-charcoal">
        <div className="mx-auto flex max-w-[1000px] items-center justify-between gap-4 px-4 py-3">
          <h1 className="text-lg font-semibold">simple-rag-system</h1>
          <ViewSwitch view={view} />
        </div>
      </header>
      <main className="mx-auto max-w-[1000px] px-4 py-6">
        <ErrorBanner />
        {view === "ask" ? (
          <AskView session={askSession} />
        ) : (
          <>
            <DropZone />
            <DocumentList />
          </>
        )}
      </main>
    </>
  );
}
