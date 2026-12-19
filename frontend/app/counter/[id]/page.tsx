"use client";

import { useParams } from "next/navigation";
import SurveyDetail from "@/components/stickers/SurveyDetail";

export default function CounterSurveyPage() {
  const { id } = useParams<{ id: string }>();
  return <SurveyDetail id={id} />;
}
