import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import type { ConfigurePreview, RunDetail } from "../../api/types";
import { groupTasks, roleChangedFiles, taskLines, type TaskGroup } from "../../lib/tasks";

/** The paths of a preview's changed files, which it lists as `git diff --name-status` lines such as `M path`. */
function changedPaths(preview: ConfigurePreview): string[] {
  return (preview.changedFiles ?? []).map((line) => line.replace(/^[A-Z]\s+/, ""));
}

/** One role's tasks, or a play's own, as a row that opens in place to the numbered task names. */
function GroupRow({ group, label, changed }: { group: TaskGroup; label: string; changed: number }) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const count = group.tasks.length;
  return (
    <li className="run-line run-role" data-tone={changed > 0 ? "warn" : undefined}>
      <button type="button" className="run-line__head run-role__head" aria-expanded={open} aria-controls={bodyId}
        onClick={() => setOpen((on) => !on)}>
        <span className={group.role ? "run-role__name mono" : "run-role__name"}>{label}</span>
        <span className="run-role__count">
          {count} {count === 1 ? "task" : "tasks"}
          {changed > 0 ? (
            <span className="run-role__changed">
              {" "}
              · {changed} changed {changed === 1 ? "file" : "files"} in this role
            </span>
          ) : null}
        </span>
        <ChevronRight className="run-chevron" size={15} aria-hidden="true" />
      </button>
      {open ? (
        <ol id={bodyId} className="run-plays__tasks run-role__tasks" aria-label={`Tasks of ${label}`}>
          {group.tasks.map((task, i) => <li key={i}>{task}</li>)}
        </ol>
      ) : null}
    </li>
  );
}

/** One playbook: what it is, where it runs, and its tasks by role, under their plays when it has several. */
function PlaybookTasks({ preview, workflow, stage }: { preview: ConfigurePreview; workflow: string | null; stage: string | null }) {
  const plays = groupTasks(taskLines(preview.tasks));
  const tasks = plays.reduce((sum, play) => sum + play.groups.reduce((n, group) => n + group.tasks.length, 0), 0);
  const paths = changedPaths(preview);
  const headings = plays.length > 1;
  return (
    <div className="run-plays">
      <p className="run-plays__what">
        {stage ? <span className="mono run-plays__stage">{stage}</span> : null}
        <span className="mono">{preview.playbook}</span>
        {workflow ? (
          <span className="muted">
            {" "}
            of <span className="mono">{workflow}</span>
          </span>
        ) : null}
        {preview.host ? (
          <span className="muted">
            {" "}
            on <span className="mono">{preview.host}</span>
          </span>
        ) : null}
        <span className="muted">
          {" "}
          · {tasks} {tasks === 1 ? "task" : "tasks"}
        </span>
      </p>
      {plays.map((play, i) => (
        <div key={i} className="run-roles__play">
          {headings && play.play ? <p className="run-roles__heading">{play.play}</p> : null}
          <ul className="run-list run-roles">
            {play.groups.map((group, j) => (
              <GroupRow key={j} group={group} label={group.role ?? play.play ?? "Tasks"}
                changed={group.role ? roleChangedFiles(group.role, paths) : 0} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** What a run's playbooks run, by role, as each preview listed them. Nothing for a run without a preview. */
export function RunTasks({ detail, finished }: { detail: RunDetail; finished: boolean }) {
  const steps = [...detail.steps].sort((a, b) => Number(a.ordinal) - Number(b.ordinal)).filter((step) => step.configurePreview);
  if (steps.length === 0) return null;
  const workflow = detail.workflow ? `${detail.workflow.id}@${detail.workflow.version}` : null;
  return (
    <section className="run-section" aria-labelledby="run-tasks-title">
      <h2 id="run-tasks-title" className="run-section__title">{finished ? "What it ran" : "What it runs"}</h2>
      <div className="run-card">
        {steps.map((step) => (
          <PlaybookTasks key={step.id} preview={step.configurePreview!} workflow={workflow} stage={step.stage ?? null} />
        ))}
      </div>
      <p className="run-section__note">
        The tasks the preview listed, by role, in order. Each group opens to its task names. A task may find nothing to do.
      </p>
    </section>
  );
}
