"use client";

import type { ReactNode } from "react";
import { AppLayout } from "@/plugins/app-pages";

export default function Layout({ children }: { children: ReactNode }) {
	return <AppLayout app="app-calendar-sync" layout="layout">{children}</AppLayout>;
}
