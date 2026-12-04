import type { Metadata } from "next";
import { CalendarBoard } from "@/components/vendiora/CalendarBoard";

export const metadata: Metadata = { title: "Calendario · Vendiora" };
export default function Page() { return <CalendarBoard />; }
