import type { ReactNode } from "react";
import type { ForgeProject } from "../../types";
import { TerminalKey } from "./presentation";

export function ForgeTerminalProjectRail({
  projects,
  selectedProjectId,
  onSelectProject,
  onRegisterProject,
  header,
}: {
  projects: ForgeProject[];
  selectedProjectId?: string;
  onSelectProject?: (projectId: string) => void | Promise<void>;
  onRegisterProject: () => void;
  header?: ReactNode;
}) {
  const runSelect = (projectId: string) => {
    void Promise.resolve(onSelectProject?.(projectId)).catch(
      () => undefined,
    );
  };

  return (
    <aside
      className="flex w-14 shrink-0 flex-col overflow-hidden border-r border-text-inverted/15 md:w-56"
      aria-label="Terminal workspace navigator"
    >
      {header}
      <div className="hidden h-9 items-center justify-between px-3 text-[9px] tracking-[0.12em] text-text-inverted/45 md:flex">
        <span>WORKSPACES</span>
        <span>{projects.length}</span>
      </div>
      <div className="stable-scrollbar min-h-0 flex-1 overflow-y-auto px-1.5">
        {projects.map((project) => {
          const selected = project.id === selectedProjectId;
          return (
            <button
              key={project.id}
              type="button"
              aria-pressed={selected}
              aria-label={project.name}
              title={project.name}
              onClick={() => runSelect(project.id)}
              className={
                "mb-1 flex w-full items-center justify-center border-l-2 px-1 py-2 md:items-start md:justify-start md:gap-2 md:px-2 text-left text-[10px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary " +
                (selected
                  ? "border-primary bg-surface-primary/10 text-text-inverted"
                  : "border-transparent text-text-inverted/55 hover:bg-surface-primary/5 hover:text-text-inverted")
              }
            >
              <span className="hidden w-2 text-primary md:block">
                {selected ? "›" : " "}
              </span>
              <span className="hidden min-w-0 flex-1 md:block">
                <strong className="block truncate font-medium">
                  {project.name}
                </strong>
                <small className="mt-1 block truncate text-[9px] text-text-inverted/35">
                  {project.branch +
                    " · " +
                    project.activeRuntimeCount +
                    " active"}
                </small>
              </span>
              <span aria-hidden="true" className="truncate md:hidden">{project.name.slice(0, 2)}</span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        aria-label="new project"
        title="new project"
        className="mx-2 mb-3 border-t border-text-inverted/15 pt-3 text-left text-[10px] text-text-inverted/55 hover:text-primary md:mx-3"
        onClick={onRegisterProject}
      >
        + <span className="hidden md:inline">new project <TerminalKey>n</TerminalKey></span>
      </button>
    </aside>
  );
}
