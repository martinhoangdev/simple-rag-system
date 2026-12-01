import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createApi } from "./api.ts";
import { ApiProvider } from "./api-provider.tsx";
import { App } from "./app.tsx";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={new QueryClient()}>
      <ApiProvider api={createApi(fetch.bind(globalThis))}>
        <App />
      </ApiProvider>
    </QueryClientProvider>
  </StrictMode>,
);
