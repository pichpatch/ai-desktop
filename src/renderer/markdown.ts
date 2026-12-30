// Shows a message as markdown, with mermaid, YAML, JSON and HTML blocks. A plain script before
// team.js. Messages are written by models, so every character goes into the page as text: there is
// no innerHTML here. HTML is previewed only in a frame that runs no script, and a mermaid diagram
// is shown as an image.

// Deeper quotes and lists stay as they are written.
const MD_DEPTH = 8;
const MERMAID_MAX = 20_000;

/** A token pattern per language; the name of the group that matched is its class. */
const HIGHLIGHT: Record<string, RegExp> = {
  json: /(?<key>"(?:[^"\\\n]|\\.)*"(?=\s*:))|(?<string>"(?:[^"\\\n]|\\.)*")|(?<number>-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(?<word>\b(?:true|false|null)\b)/g,
  yaml: /(?<comment>(?<=^|\s)#.*$)|(?<key>(?<=^[ \t]*(?:- )?)[^\s#:'"-][^:#\n]*(?=:(?:\s|$)))|(?<string>"(?:[^"\\\n]|\\.)*"|'[^'\n]*')|(?<number>(?<=[:-] )-?\d+(?:\.\d+)?(?=\s*$))|(?<word>(?<=[:-] )(?:true|false|null)(?=\s*$))/gm,
  html: /(?<comment><!--[\s\S]*?-->)|(?<key><\/?[A-Za-z][\w:-]*|\/?>)|(?<string>"[^"<>\n]*"|'[^'<>\n]*')/g,
};

/** A part of a message: bold, italic, struck, code or a link. Nothing here can backtrack far. */
const INLINE = /`([^`\n]+)`|\*\*([^\n]+?)\*\*|__([^\n]+?)__(?!\w)|~~([^\n]+?)~~|\*(?!\s)([^*\n]+?)\*|(?<!\w)_(?!\s)([^_\n]+?)_(?!\w)|\[([^\]\n]*)\]\(([^()\s]*)\)|(https?:\/\/(?:[^\s<>()"'`]|\([^\s<>()"'`]*\))*(?:[^\s<>()"'`.,;:!?*\]]|\([^\s<>()"'`]*\)))/g;

const WEB = /^https?:\/\/[^\s<>"'`]+$/;

/** A web address you can click; the main process opens it in your browser. */
function webLink(address: string, words: Node | string): HTMLAnchorElement {
  const link = document.createElement("a");
  link.className = "link";
  link.href = address;
  link.title = address;
  // In a browser the chat stays open; the app's window hands every link to your browser anyway.
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.append(words);
  return link;
}

/** Plain text with its web addresses as links, for lines that are not markdown. */
function linked(text: string): DocumentFragment {
  const parts = document.createDocumentFragment();
  let at = 0;
  for (const found of text.matchAll(/https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]]/g)) {
    parts.append(text.slice(at, found.index), webLink(found[0], found[0]));
    at = found.index + found[0].length;
  }
  parts.append(text.slice(at));
  return parts;
}

/** The emoji a reaction or a `:name:` in a message stands for. */
const EMOJI_GLYPHS = new Map([
  ["eyes", "👀"],
  ["thumbsup", "👍"],
  ["white_check_mark", "✅"],
  ["heart", "❤️"],
  ["tada", "🎉"],
  ["thinking", "🤔"],
]);

/** `:eyes:` in words becomes its emoji; other names stay as written. */
const emojied = (text: string): string => text.replace(/:([a-z_]+):/g, (all, name) => EMOJI_GLYPHS.get(name) ?? all);

function inline(into: HTMLElement, text: string, depth = 0): void {
  let at = 0;
  for (const found of depth < MD_DEPTH ? text.matchAll(INLINE) : []) {
    const [whole, code, strong, strong2, struck, em, em2, label, url, bare] = found;
    into.append(emojied(text.slice(at, found.index)));
    at = found.index + whole.length;
    if (code !== undefined) into.append(WEB.test(code) ? webLink(code, element("code", "", code)) : element("code", "", code));
    else if (bare !== undefined) into.append(webLink(bare, bare));
    else if (url !== undefined) {
      // The address is shown beside other words, so you see where a click goes. A link to a
      // file of the project is not a web address and opens nothing.
      const link = WEB.test(url) ? webLink(url, label || url) : element("span", "", label || url);
      link.title = url;
      into.append(link);
      if (label && label !== url) into.append(element("span", "url", ` (${url})`));
    } else {
      const part = element(strong ?? strong2 ? "strong" : struck !== undefined ? "del" : "em", "");
      inline(part, strong ?? strong2 ?? struck ?? em ?? em2, depth + 1);
      into.append(part);
    }
  }
  into.append(emojied(text.slice(at)));
}

function highlighted(code: string, language: string): HTMLElement {
  const block = element("code", "");
  const pattern = HIGHLIGHT[language];
  let at = 0;
  for (const found of pattern && code.length < 100_000 ? code.matchAll(pattern) : []) {
    const kind = Object.entries(found.groups!).find(([, value]) => value !== undefined)![0];
    block.append(code.slice(at, found.index), element("span", `hl-${kind}`, found[0]));
    at = found.index + found[0].length;
  }
  block.append(code.slice(at));
  return block;
}

/** JSON set out on lines; any other text as it is. */
function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** A code block with its language and a copy button. */
function codeBlock(code: string, language: string): HTMLElement {
  const box = element("div", "block");
  const head = element("div", "block-head");
  const copy = button("Copy", () => void navigator.clipboard.writeText(code).then(() => (copy.textContent = "Copied")));
  head.append(element("span", "", language || "text"), copy);
  const pre = element("pre", "");
  pre.append(highlighted(code, language));
  box.append(head, pre);
  return box;
}

/** An HTML block: its source, and a preview you ask for, in a frame that runs no script. */
function htmlBlock(code: string): HTMLElement {
  const box = codeBlock(code, "html");
  let frame: HTMLIFrameElement | undefined;
  const toggle = button("Preview", () => {
    if (frame) {
      frame.remove();
      frame = undefined;
    } else {
      frame = document.createElement("iframe");
      // Nothing is allowed: no script, form, pop-up or navigation of the app. Set before the content.
      frame.setAttribute("sandbox", "");
      frame.title = "HTML preview";
      frame.srcdoc = code;
      box.append(frame);
    }
    box.querySelector("pre")!.hidden = !!frame;
    toggle.textContent = frame ? "Source" : "Preview";
  });
  box.querySelector(".block-head")!.append(toggle);
  return box;
}

let mermaidLoad: Promise<any> | undefined;
let mermaidQueue: Promise<unknown> = Promise.resolve();
let diagrams = 0;
/** Drawn diagrams by their source, so a redraw of the chat costs nothing. */
const drawn = new Map<string, Promise<string>>();

/** Loads mermaid the first time a diagram is shown. */
function loadMermaid(): Promise<any> {
  return (mermaidLoad ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "vendor/mermaid.min.js";
    script.onload = () => {
      const mermaid = (window as any).mermaid;
      // Labels are SVG text: an image cannot show HTML ones.
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "dark", htmlLabels: false, flowchart: { htmlLabels: false } });
      resolve(mermaid);
    };
    script.onerror = () => reject(new Error("mermaid could not be loaded"));
    document.head.append(script);
  }));
}

/** The SVG of a diagram. Mermaid draws one at a time. */
function drawDiagram(source: string): Promise<string> {
  let svg = drawn.get(source);
  if (!svg) {
    svg = mermaidQueue.then(async () => (await (await loadMermaid()).render(`mermaid-${++diagrams}`, source)).svg as string);
    mermaidQueue = svg.catch(() => {});
    drawn.set(source, svg);
  }
  return svg;
}

/** A diagram as an image; its source stays when it cannot be drawn. */
function mermaidBlock(source: string): HTMLElement {
  const box = codeBlock(source, "mermaid");
  if (source.length > MERMAID_MAX) return box;
  const pre = box.querySelector("pre")!;
  drawDiagram(source).then(
    (svg) => {
      const image = document.createElement("img");
      image.alt = "Mermaid diagram";
      const width = Number(/viewBox="[\d.-]+ [\d.-]+ ([\d.]+)/.exec(svg)?.[1]);
      if (width) image.style.width = `${width}px`;
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      pre.hidden = true;
      box.append(image);
      const toggle = button("Source", () => {
        pre.hidden = !pre.hidden;
        image.hidden = !pre.hidden;
        toggle.textContent = pre.hidden ? "Source" : "Diagram";
      });
      box.querySelector(".block-head")!.append(toggle);
    },
    (error) => box.append(element("div", "warning", `This diagram could not be drawn: ${String(error?.message ?? error).split("\n")[0]}`)),
  );
  return box;
}

/** A fenced block. While the reply is still being written, nothing is drawn. */
function fenced(code: string, language: string, live: boolean): HTMLElement {
  const name = language.toLowerCase();
  if (name === "mermaid" && !live) return mermaidBlock(code);
  if ((name === "html" || name === "svg") && !live) return htmlBlock(code);
  if (name === "json") return codeBlock(prettyJson(code), "json");
  return codeBlock(code, name === "yml" ? "yaml" : name);
}

const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const BLOCK_START = /^(?:\s*(?:```|~~~)|#{1,6}\s|>|\s*(?:[-*+]|\d{1,9}[.)])\s)/;
const RULE = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const TABLE_LINE = /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*(?::?-+:?)?\s*$/;

const cells = (line: string): string[] => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));

function blocks(into: HTMLElement, lines: string[], live: boolean, depth: number): void {
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^(\s*)(`{3,}|~{3,})\s*([\w+-]*)/.exec(line);
    if (fence) {
      const [, indent, marks, language] = fence;
      const end = new RegExp(`^\\s*${marks[0]}{${marks.length},}\\s*$`);
      const code: string[] = [];
      for (i++; i < lines.length && !end.test(lines[i]); i++) code.push(lines[i].startsWith(indent) ? lines[i].slice(indent.length) : lines[i]);
      i++;
      into.append(fenced(code.join("\n"), language, live));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const node = element(`h${heading[1].length}` as "h1", "");
      inline(node, heading[2]);
      into.append(node);
      i++;
    } else if (RULE.test(line)) {
      into.append(element("hr", ""));
      i++;
    } else if (line.startsWith(">") && depth < MD_DEPTH) {
      const quoted: string[] = [];
      for (; i < lines.length && lines[i].startsWith(">"); i++) quoted.push(lines[i].replace(/^> ?/, ""));
      const quote = element("blockquote", "");
      blocks(quote, quoted, live, depth + 1);
      into.append(quote);
    } else if (line.includes("|") && TABLE_LINE.test(lines[i + 1] ?? "")) {
      const table = element("table", "");
      const row = (text: string, tag: "th" | "td") => {
        const tr = element("tr", "");
        for (const cell of cells(text)) {
          const node = element(tag, "");
          inline(node, cell);
          tr.append(node);
        }
        table.append(tr);
      };
      row(line, "th");
      for (i += 2; i < lines.length && lines[i].includes("|"); i++) row(lines[i], "td");
      const scroll = element("div", "table");
      scroll.append(table);
      into.append(scroll);
    } else if (LIST_ITEM.test(line) && depth < MD_DEPTH) {
      const [, indent, mark] = LIST_ITEM.exec(line)!;
      const ordered = /\d/.test(mark);
      const list = element(ordered ? "ol" : "ul", "");
      if (ordered) list.setAttribute("start", String(parseInt(mark, 10)));
      while (i < lines.length) {
        const item = LIST_ITEM.exec(lines[i]);
        if (!item || item[1].length !== indent.length || /\d/.test(item[2]) !== ordered) break;
        const inside = [item[3]];
        // Deeper lines belong to this item, and so does a blank line before one of them.
        for (i++; i < lines.length; i++) {
          const deeper = (text: string) => text.length - text.trimStart().length > indent.length;
          if (!lines[i].trim() ? !deeper(lines[i + 1] ?? "") : !deeper(lines[i])) break;
          inside.push(lines[i].slice(Math.min(indent.length + 2, lines[i].length - lines[i].trimStart().length)));
        }
        const node = element("li", "");
        blocks(node, inside, live, depth + 1);
        list.append(node);
        // A blank line between items keeps the list going.
        if (!lines[i]?.trim() && LIST_ITEM.test(lines[i + 1] ?? "")) i++;
      }
      into.append(list);
    } else {
      const paragraph = [line];
      for (i++; i < lines.length && lines[i].trim() && !BLOCK_START.test(lines[i]) && !TABLE_LINE.test(lines[i + 1] ?? ""); i++) paragraph.push(lines[i]);
      const node = element("p", "");
      inline(node, paragraph.join("\n"));
      into.append(node);
    }
  }
}

/** A message ready for the page. `live` is for a reply still being written. */
function renderMarkdown(text: string, live = false): HTMLElement {
  const root = element("div", "md");
  const whole = text.trim();
  // A reply that is only JSON or only a page needs no fence.
  if (/^[[{]/.test(whole) && prettyJson(whole) !== whole) root.append(codeBlock(prettyJson(whole), "json"));
  else if (/^(?:<!doctype html|<html)[\s>]/i.test(whole)) root.append(fenced(whole, "html", live));
  else blocks(root, text.replace(/\r\n?/g, "\n").split("\n"), live, 0);
  return root;
}
