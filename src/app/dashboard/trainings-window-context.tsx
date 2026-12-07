"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { TrainingsWindow } from "@/lib/trainings-window";

// Période d'entraînements RÉELLEMENT chargée par le serveur (page.tsx), lue
// par calendar-view.tsx pour savoir si un mois est déjà là ou s'il faut le
// demander. Fournie par le serveur plutôt que redéduite de l'adresse : celle-ci
// change dès qu'on change de mois, avant que les données suivent.
const TrainingsWindowContext = createContext<TrainingsWindow | null>(null);

export function TrainingsWindowProvider({
  start,
  end,
  children,
}: TrainingsWindow & { children: ReactNode }) {
  return (
    <TrainingsWindowContext.Provider value={{ start, end }}>{children}</TrainingsWindowContext.Provider>
  );
}

export function useTrainingsWindow() {
  return useContext(TrainingsWindowContext);
}
