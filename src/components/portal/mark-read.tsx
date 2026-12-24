"use client";

import { useEffect } from "react";
import type { Locale } from "@/i18n/config";
import { markJobReadAction } from "@/app/[locale]/(portal)/portal/actions";

/** Reads a job's notifications once the page is really opened (not when it is only prefetched). */
export function MarkRead({ locale, jobId }: { locale: Locale; jobId: string }) {
  useEffect(() => { markJobReadAction(locale, jobId).catch(() => {}); }, [locale, jobId]);
  return null;
}
