import { useEffect, useState } from "react";

type Result<T> = { value?: T; error?: string; pending: boolean };

export function useGitHubQuery<T>(
  load: () => Promise<T>,
  revision: number,
): Result<T> {
  const [settled, setSettled] = useState<{
    load: () => Promise<T>;
    revision: number;
    value?: T;
    error?: string;
  }>();
  useEffect(() => {
    let active = true;
    void load().then(
      (value) => {
        if (active) setSettled({ load, revision, value });
      },
      (error: unknown) => {
        if (active)
          setSettled((prior) => ({
            load,
            revision,
            value: prior?.load === load ? prior.value : undefined,
            error: String(error),
          }));
      },
    );
    return () => {
      active = false;
    };
  }, [load, revision]);
  if (settled?.load !== load) return { pending: true };
  return {
    value: settled.value,
    error: settled.revision === revision ? settled.error : undefined,
    pending: settled.revision !== revision,
  };
}
