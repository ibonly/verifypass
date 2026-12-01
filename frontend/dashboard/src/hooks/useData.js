import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";

/**
 * GET `path` and keep the answer. Refetches when `path` changes, so put every
 * input (filters, ids) in the path. Only the newest request may set state: an
 * older answer that arrives late, or after unmount, is dropped.
 * @returns {{data: object|null, error: Error|null, reload: () => void}}
 */
export function useData(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const reqIdRef = useRef(0);
  const reload = useCallback(() => {
    const id = ++reqIdRef.current;
    api(path).then((d) => {
      if (id === reqIdRef.current) {
        setData(d);
        setError(null);
      }
    }).catch((err) => {
      if (id === reqIdRef.current) setError(err);
    });
    return () => { if (id === reqIdRef.current) reqIdRef.current++; };
  }, [path]);
  useEffect(() => reload(), [reload]);
  return { data, error, reload };
}
