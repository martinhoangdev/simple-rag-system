import {
  type InfiniteData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import type { Api } from "./api.ts";
import { useApi } from "./api-provider.tsx";

type Page = Awaited<ReturnType<Api["listDocuments"]>>;

export const DOCUMENTS_KEY = ["documents"] as const;
const FIRST_PAGE_KEY = [...DOCUMENTS_KEY, "first-page"] as const;
const POLL_INTERVAL_MS = 2000;

// Every loaded page for the table, plus a poll of the first page only (decision 7): an infinite
// query would refetch every loaded page on each tick.
export function useDocuments() {
  const api = useApi();
  const queryClient = useQueryClient();

  const pages = useInfiniteQuery({
    queryKey: DOCUMENTS_KEY,
    queryFn: ({ pageParam }) => api.listDocuments(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: Page) => last.nextCursor ?? undefined,
  });

  const firstPage = pages.data?.pages[0];
  // Later pages are not polled, so only rows on the first page can make polling worthwhile.
  const inProgress =
    firstPage?.items.some((d) => d.status === "queued" || d.status === "processing") ?? false;

  const poll = useQuery({
    queryKey: FIRST_PAGE_KEY,
    queryFn: () => api.listDocuments(undefined),
    enabled: inProgress,
    refetchInterval: POLL_INTERVAL_MS,
  });

  useEffect(() => {
    if (!poll.data) return;
    const fresh = poll.data;
    queryClient.setQueryData<InfiniteData<Page, string | undefined>>(DOCUMENTS_KEY, (old) =>
      old ? { ...old, pages: [fresh, ...old.pages.slice(1)] } : old,
    );
  }, [poll.data, queryClient]);

  const documents = useMemo(
    () => pages.data?.pages.flatMap((page) => page.items) ?? [],
    [pages.data],
  );

  return {
    documents,
    // False until the first page arrives, so "no Documents" is not mistaken for "not loaded yet".
    loaded: pages.isSuccess,
    hasMore: pages.hasNextPage,
    loadMore: () => pages.fetchNextPage(),
    loadingMore: pages.isFetchingNextPage,
  };
}
