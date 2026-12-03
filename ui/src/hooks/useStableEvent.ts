import { useLayoutEffect, useMemo, useRef } from "react";

/** Same wrapper identity for as long as the callback stays defined; calls reach the latest callback. */
export function useStableEvent<T extends (...args: never[]) => unknown>(callback: T): T;
export function useStableEvent<T extends (...args: never[]) => unknown>(callback: T | undefined): T | undefined;
export function useStableEvent<T extends (...args: never[]) => unknown>(
  callback: T | undefined,
): T | undefined {
  const callbackRef = useRef(callback);
  useLayoutEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  return useMemo(() => {
    if (!callback) return undefined;
    return ((...args: Parameters<T>) => callbackRef.current?.(...args)) as T;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(callback)]);
}
