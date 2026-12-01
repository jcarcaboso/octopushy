/** A line of a preview's task list, which is what `ansible-playbook --list-tasks` printed: a play, or a task under one. */
export interface TaskLine {
  play: boolean;
  text: string;
}

/**
 * The plays and tasks of a preview, in order, without the listing's own lines (`playbook: …`, `tasks:`) and tags.
 * The lines are tool output about repository content, so anything that is not one of those stays as a task.
 */
export function taskLines(lines: string[]): TaskLine[] {
  return lines.flatMap((line): TaskLine[] => {
    const text = line.replace(/\s+TAGS:.*$/, "").trim();
    if (!text || /^playbook:/.test(text) || text === "tasks:") return [];
    const play = /^play #\d+ \(([^)]*)\):\s*(.*)$/.exec(text);
    return [play ? { play: true, text: play[2] || `Play on ${play[1]}` } : { play: false, text }];
  });
}

/** The tasks of one role in a play, or with `role` null, the play's own tasks; in the order they were first listed. */
export interface TaskGroup {
  role: string | null;
  tasks: string[];
}

/** A play and its tasks by role. `play` is null for tasks listed before any play. */
export interface PlayTasks {
  play: string | null;
  groups: TaskGroup[];
}

/** `role : task`, as Ansible prints a role's task. A role's name is a plain one, or a collection's `ns.collection.role`. */
const roleTask = /^([A-Za-z0-9_][\w.-]*) : (.+)$/;

/**
 * Tasks grouped by the role Ansible names before them, under their plays. A role listed twice in a play is one group,
 * where it first appears; a task with no role stays in its play's own group.
 */
export function groupTasks(lines: TaskLine[]): PlayTasks[] {
  const plays: PlayTasks[] = [];
  for (const line of lines) {
    if (line.play) {
      plays.push({ play: line.text, groups: [] });
      continue;
    }
    if (plays.length === 0) plays.push({ play: null, groups: [] });
    const play = plays[plays.length - 1];
    const match = roleTask.exec(line.text);
    const role = match ? match[1] : null;
    let group = play.groups.find((g) => g.role === role);
    if (!group) {
      group = { role, tasks: [] };
      play.groups.push(group);
    }
    group.tasks.push(match ? match[2] : line.text);
  }
  return plays;
}

/**
 * How many of `paths` are in the role's folder, `roles/<name>/` anywhere in the path. A collection's role is looked for by
 * its last name.
 */
export function roleChangedFiles(role: string, paths: string[]): number {
  const name = role.split(".").pop() ?? role;
  return paths.filter((path) => `/${path}`.includes(`/roles/${name}/`)).length;
}
