import { useEffect, useState } from "react";
import { employeeReviewModes, type EmployeeReviewMode } from "../../../packages/contracts/src/assistant-employees";

export function useEmployeeReviewMode(userId: string | number) {
  const key = "xuti.employee.reviewMode." + userId;
  const read = (): EmployeeReviewMode => {
    try {
      const saved = localStorage.getItem(key);
      return employeeReviewModes.find((item) => item === saved) ?? "adaptive";
    } catch { return "adaptive"; }
  };
  const [mode, setMode] = useState(read);
  useEffect(() => {
    const sync = () => setMode(read());
    sync();
    window.addEventListener("storage", sync);
    window.addEventListener(key, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(key, sync);
    };
  }, [key]);
  return [mode, (value: EmployeeReviewMode) => {
    setMode(value);
    try {
      localStorage.setItem(key, value);
      window.dispatchEvent(new Event(key));
    } catch { /* preserve the current selection without persistence */ }
  }] as const;
}
