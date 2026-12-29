import { useId, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "../../shared/icons.ts";
import { tr } from "../../shared/ja.ts";
import { GradleTask } from "./GradleTask.tsx";
import { GradleDependencies } from "./GradleDependencies.tsx";

function GradleSection({
  name,
  open,
  toggle,
  children,
}: {
  name: string;
  open: boolean;
  toggle: () => void;
  children: ReactNode;
}) {
  const panel = useId();
  return (
    <section className="mb-3 border-b border-grove-line pb-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={toggle}
      >
        {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
        {name}
      </button>
      <div id={panel}>{open && children}</div>
    </section>
  );
}

export function GradleOperations(props: {
  id: string;
  modulePath?: string;
  busy: boolean;
  done: () => void;
}) {
  const [open, setOpen] = useState<"task" | "dependencies">();
  const [taskPath, setTaskPath] = useState("");
  const [dependencies, setDependencies] = useState({
    configuration: "",
    dependency: "",
  });
  return (
    <>
      <GradleSection
        name={tr("Gradle タスク", "Gradle task")}
        open={open === "task"}
        toggle={() => setOpen(open === "task" ? undefined : "task")}
      >
        <GradleTask {...props} taskPath={taskPath} setTaskPath={setTaskPath} />
      </GradleSection>
      <GradleSection
        name={tr("Gradle の依存関係", "Gradle dependencies")}
        open={open === "dependencies"}
        toggle={() =>
          setOpen(open === "dependencies" ? undefined : "dependencies")
        }
      >
        <GradleDependencies
          {...props}
          draft={dependencies}
          setDraft={setDependencies}
        />
      </GradleSection>
    </>
  );
}
