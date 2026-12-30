// Only in a browser: gives the page the functions that the app's window gets from its preload
// script. The server adds this file to the page before the others; the window never loads it.
// Checked by: a browser against the built page, and test/web-server.test.ts for the server's side.
{
  document.documentElement.classList.add("web");

  // The key comes after the # of the link that AI Desktop opened. It is kept for this tab only and
  // taken out of the address, so it is not in the history or a shared link.
  const given = /^#key=([\w-]+)$/.exec(location.hash)?.[1];
  if (given) {
    sessionStorage.setItem("key", given);
    history.replaceState(null, "", location.pathname);
  }
  // A new link opened in this tab changes only the part after the #: start again with its key.
  window.addEventListener("hashchange", () => {
    if (location.hash.startsWith("#key=")) location.reload();
  });
  // This page's own number: after a reload or a sleep its chat is still open.
  if (!sessionStorage.getItem("page")) sessionStorage.setItem("page", crypto.randomUUID());

  const bar = document.createElement("div");
  bar.id = "web-bar";
  bar.setAttribute("role", "status");
  bar.hidden = true;
  document.body.prepend(bar);
  /** Says above the page what is wrong; "" takes it away. */
  const say = (text: string, action?: [string, () => void]): void => {
    bar.replaceChildren(text);
    bar.hidden = !text;
    if (!action) return;
    const press = document.createElement("button");
    press.type = "button";
    press.textContent = action[0];
    press.addEventListener("click", action[1]);
    bar.append(" ", press);
  };

  let locked = false;
  /** The login is over: nothing works until the page is opened again. */
  const lock = (text: string): Promise<never> => {
    locked = true;
    say(text, ["Reload", () => location.reload()]);
    // Never answered, so that not every part of the page reports the same thing.
    return new Promise(() => {});
  };

  const post = async (path: string, args: unknown[]): Promise<Response> => {
    if (locked) return new Promise(() => {});
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Page": sessionStorage.getItem("page")!, "X-Key": sessionStorage.getItem("key") ?? "" },
      body: JSON.stringify(args),
      // Cloudflare answers with its login page when its login has ended.
      redirect: "manual",
    }).catch(() => {
      throw new Error("No connection to the computer that runs AI Desktop. Nothing was sent.");
    });
    if (response.type === "opaqueredirect") return lock("Your login has ended.");
    if (response.status === 401) return lock((await response.json()).error);
    return response;
  };

  const call = async (name: string, ...args: unknown[]): Promise<any> => {
    const response = await post(`call/${name}`, args);
    const answer = await response.json().catch(() => ({ error: "The computer that runs AI Desktop does not answer." }));
    if (!response.ok) throw new Error(answer.error);
    return answer.result;
  };

  const changed: (() => void)[] = [];
  const ran: (() => void)[] = [];
  const grew: ((runs: LiveRun[]) => void)[] = [];

  /** One connection's news, until it ends. */
  const listen = async (): Promise<void> => {
    const response = await post("events", []);
    if (!response.ok || !response.body) throw new Error();
    say("");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      text += value;
      const lines = text.split("\n\n");
      text = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const event = JSON.parse(line.slice(6));
        if (event.type === "changed") changed.forEach((tell) => tell());
        if (event.type === "ran") ran.forEach((tell) => tell());
        if (event.type === "live") grew.forEach((tell) => tell(event.runs));
      }
    }
  };

  let retry: ReturnType<typeof setTimeout> | undefined;
  let connected = false;
  const connect = async (): Promise<void> => {
    if (connected || locked) return;
    clearTimeout(retry);
    connected = true;
    await listen().catch(() => {});
    connected = false;
    if (locked) return;
    say("Connection lost. Trying again…");
    retry = setTimeout(() => void connect(), 3000);
  };
  // A phone stops timers while it sleeps: connect as soon as somebody looks again.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void connect();
  });

  // An iPhone's keyboard lies over the page instead of making it smaller: keep the message box above it.
  const seen = window.visualViewport;
  seen?.addEventListener("resize", () => {
    // Zoomed in with two fingers is not a keyboard.
    if (seen.scale > 1.01) return;
    document.documentElement.style.setProperty("--seen", `${Math.round(seen.height)}px`);
    window.scrollTo(0, 0);
  });

  const there = (): Promise<never> => Promise.reject(new Error("Do this in AI Desktop on the computer."));
  const nothing = (): void => {};

  const desktop: DesktopApi = {
    status: () => call("status"),
    openSite: there,
    chooseFolder: there,
    folder: async () => "",
    usageKey: there,
    start: there,
    input: nothing,
    resize: nothing,
    stop: nothing,
    onData: nothing,
    onExit: nothing,
    web: there,
    setWeb: there,
    openWeb: there,
    computer: there,
    setComputer: there,
  };
  const team: TeamApi = {
    view: () => call("view"),
    createSession: (project) => call("createSession", project),
    openSession: (project, session) => call("openSession", project, session),
    renameSession: (project, session, name) => call("renameSession", project, session, name),
    forkSession: (project, session) => call("forkSession", project, session),
    send: (text, thread, at) => call("send", text, thread, at),
    react: (entry, emoji) => call("react", entry, emoji),
    docs: () => call("docs"),
    readDoc: (path) => call("readDoc", path),
    act: (action, role) => call("act", action, role),
    command: (action) => call("command", action),
    onChanged: (listener) => void changed.push(listener),
    onRunEnded: (listener) => void ran.push(listener),
    onLive: (listener) => void grew.push(listener),
    pathForFile: () => "",
    agyModels: async () => [],
    // The rest is for the window alone; the server refuses it too.
    pickProjectFolder: there,
    createProject: there,
    deleteSession: there,
    commandFiles: there,
    saveCommand: there,
    removeCommand: there,
    setModels: there,
    chooseSkillsFolder: there,
    settings: there,
    addAccount: there,
    removeAccount: there,
    setDefaultModels: there,
    saveRole: there,
    setSubAgents: there,
    syncChanges: there,
    sync: there,
    browseDocs: there,
    removeRole: there,
    catalog: there,
    skillPreview: there,
    installSkill: there,
    uninstallSkill: there,
    editSkill: there,
    replaceInSkill: there,
    applySkill: there,
  };
  Object.assign(window, { desktop, team });
  // After the other scripts have said what they want to hear.
  window.addEventListener("load", () => void connect());
}
