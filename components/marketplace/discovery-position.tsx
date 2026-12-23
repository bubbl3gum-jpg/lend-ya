"use client";

import { createContext, useState, type ReactNode } from "react";

// Keep just this visit's filters in the listings layout. A fresh tab, reload
// or departure from listings discards the query. No URL, cookie or storage.
type Visit = {
  query: string;
  category: string;
  station: string;
  status: string;
  initialCategory: string;
  scroll: number;
};

export const DiscoveryPosition = createContext<{
  visit: Visit | null;
  remember: (visit: Visit | null) => void;
}>({ visit: null, remember: () => {} });

export function DiscoveryMemory({ children }: { children: ReactNode }) {
  const [visit, remember] = useState<Visit | null>(null);
  return (
    <DiscoveryPosition.Provider value={{ visit, remember }}>
      {children}
    </DiscoveryPosition.Provider>
  );
}
