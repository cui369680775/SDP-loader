import { createContext, useContext } from "react";
import type { AppShellJmxV5ControllerValue } from "./AppShellJmxV5Controller";

export type AppShellJmxV5ContextValue = AppShellJmxV5ControllerValue;

export const AppShellJmxV5Context = createContext<AppShellJmxV5ContextValue | null>(null);

export function useAppShellJmxV5Context(): AppShellJmxV5ContextValue {
  const value = useContext(AppShellJmxV5Context);
  if (!value) throw new Error("AppShellJmxV5Context is missing");
  return value;
}
