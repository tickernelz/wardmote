import { useRef } from "react";

/** Keeps the previous reference while `equal` reports the new value unchanged. */
export function useStableValue<T>(value: T, equal: (previous: T, next: T) => boolean): T {
  const ref = useRef(value);
  if (ref.current !== value && !equal(ref.current, value)) ref.current = value;
  return ref.current;
}
