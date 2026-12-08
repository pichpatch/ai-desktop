// The Commands screen: the command list on the left, the file on the right. A plain script
// after renderer.js, whose helpers it uses. Everything from the main process is shown as text.

// Every function here is checked by `pnpm smoke:team`.

const commandText = byId<HTMLTextAreaElement>("command-text");
const commandError = byId("command-error");
let commandFiles: CommandFile[] = [];
/** The command in the editor; "" for a new or copied one not saved yet. */
let openedCommand = "";
/** The text as last loaded or saved, to know whether leaving would lose something. */
let savedText = "";

/** Whether the editor may be left; asks when that would lose changes. */
function mayLeaveCommand(): boolean {
  return commandText.value === savedText || confirm("Leave without saving your changes?");
}

/** Puts a command's file, or a new draft, in the editor. */
function showCommand(name: string, text: string, saved: string = text): void {
  openedCommand = name;
  commandText.value = text;
  savedText = saved;
  commandError.textContent = commandFiles.find((c) => c.name === name)?.refused ?? "";
  drawCommandFiles();
}

/** The list, and which buttons apply to the command in the editor. */
function drawCommandFiles(): void {
  byId("command-files").replaceChildren(
    ...commandFiles.map((command) => {
      const row = element("li", "");
      const note = command.refused ? "cannot be used" : command.builtin ? (command.custom ? "changed" : "default") : "yours";
      const open = button(`/${command.name}`, () => {
        if (mayLeaveCommand()) showCommand(command.name, command.text);
      });
      open.setAttribute("aria-current", String(command.name === openedCommand));
      row.append(open, element("span", command.refused ? "warning" : "label", note));
      return row;
    }),
  );
  const current = commandFiles.find((c) => c.name === openedCommand);
  byId<HTMLButtonElement>("command-reset").hidden = !current?.builtin || !current.custom;
  byId<HTMLButtonElement>("command-delete").hidden = !current || current.builtin;
}

/** Reads the files again, keeping what is in the editor. Side effect: reads command files. */
async function loadCommandFiles(): Promise<void> {
  commandFiles = await team.commandFiles();
  if (!openedCommand && !commandText.value && commandFiles[0]) showCommand(commandFiles[0].name, commandFiles[0].text);
  else drawCommandFiles();
}

/** Saves the editor's file; a refusal shows its line and reason under the editor. Side effect: writes it. */
async function saveCommandText(): Promise<void> {
  const problem = await team.saveCommand(commandText.value, !openedCommand);
  commandError.textContent = problem;
  if (problem) return;
  savedText = commandText.value;
  openedCommand = /^name:\s*["']?([a-z0-9-]+)/m.exec(savedText)?.[1] ?? openedCommand;
  await loadCommandFiles();
}

/** Reset to default or delete, after asking. Side effect: deletes your file. */
async function removeOpenedCommand(question: string): Promise<void> {
  if (!openedCommand || !confirm(question)) return;
  const problem = await team.removeCommand(openedCommand);
  commandError.textContent = problem;
  if (problem) return;
  const name = openedCommand;
  commandFiles = await team.commandFiles();
  const next = commandFiles.find((c) => c.name === name) ?? commandFiles[0];
  showCommand(next.name, next.text);
}

byId("command-new").addEventListener("click", () => {
  const text = "name: my-command\nabout: What it does\nsteps:\n  - {role: dev, do: describe the task}\n";
  if (mayLeaveCommand()) showCommand("", text, "");
});
byId("command-copy").addEventListener("click", () => {
  const copy = commandText.value.replace(/^name:\s*(.+)$/m, (_line, name) => `name: ${String(name).trim()}-copy`);
  if (mayLeaveCommand()) showCommand("", copy, "");
});
byId("command-save").addEventListener("click", () => void saveCommandText());
byId("command-reset").addEventListener("click", () => void removeOpenedCommand("Replace your changes with the default?"));
byId("command-delete").addEventListener("click", () => void removeOpenedCommand("Delete this command? This cannot be undone."));
