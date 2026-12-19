"use client";

import SurveyList from "@/components/stickers/SurveyList";
import { useEvents } from "@/hooks/useEvents";

export default function StickersPage() {
  const { events } = useEvents();
  return <SurveyList events={events} />;
}
