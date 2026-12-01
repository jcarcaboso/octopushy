import { expect, it } from "vitest";
import { groupTasks, roleChangedFiles, taskLines } from "./tasks";

it("groups tasks by the role Ansible names before them, under their plays", () => {
  const lines = taskLines([
    "playbook: configure.yml",
    "  play #1 (all): Set up DNS\tTAGS: []",
    "    tasks:",
    "      Gather what is there\tTAGS: []",
    "      preflight : Check the container\tTAGS: []",
    "      node : Install the packages\tTAGS: []",
    "      node : Start the service\tTAGS: []",
    "      preflight : Check again\tTAGS: []",
    "      ns.dns.zones : Create the zone\tTAGS: []",
    "      A name with a colon: not a role\tTAGS: []",
    "  play #2 (localhost): Record\tTAGS: []",
    "    tasks:",
    "      verify : Resolve the SOA\tTAGS: []",
  ]);
  expect(groupTasks(lines)).toEqual([
    {
      play: "Set up DNS",
      groups: [
        { role: null, tasks: ["Gather what is there", "A name with a colon: not a role"] },
        { role: "preflight", tasks: ["Check the container", "Check again"] },
        { role: "node", tasks: ["Install the packages", "Start the service"] },
        { role: "ns.dns.zones", tasks: ["Create the zone"] },
      ],
    },
    { play: "Record", groups: [{ role: "verify", tasks: ["Resolve the SOA"] }] },
  ]);
  expect(groupTasks(taskLines(["  Install tools"]))).toEqual([{ play: null, groups: [{ role: null, tasks: ["Install tools"] }] }]);
});

it("counts the changed files in a role's folder, wherever the folder is", () => {
  const paths = ["modules/ansible/dns/roles/node/tasks/main.yml", "roles/node/defaults/main.yml", "roles/nodes/x.yml", "modules/ansible/dns/site.yml"];
  expect(roleChangedFiles("node", paths)).toBe(2);
  expect(roleChangedFiles("ns.dns.node", paths)).toBe(2);
  expect(roleChangedFiles("zones", paths)).toBe(0);
});

it("reads plays and tasks out of what ansible-playbook --list-tasks printed", () => {
  expect(taskLines([
    "playbook: update-tools.yml",
    "  play #1 (all): Update the tools\tTAGS: []",
    "    tasks:",
    "      Check for active work\tTAGS: []",
    "      machine-tools : Install t3\tTAGS: [tools, t3]",
    "  play #2 (localhost): \tTAGS: []",
    "    tasks:",
    "      Record the versions\tTAGS: []",
  ])).toEqual([
    { play: true, text: "Update the tools" },
    { play: false, text: "Check for active work" },
    { play: false, text: "machine-tools : Install t3" },
    { play: true, text: "Play on localhost" },
    { play: false, text: "Record the versions" },
  ]);
});

it("keeps a line it does not know as a task", () => {
  expect(taskLines(["  Install tools", "", "something else"])).toEqual([
    { play: false, text: "Install tools" },
    { play: false, text: "something else" },
  ]);
});
