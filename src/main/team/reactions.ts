// Emoji reactions on chat messages: the names the app keeps, and a reply that only says "not mine".

export const EMOJI = ["eyes", "thumbsup", "white_check_mark", "heart", "tada", "thinking"];

const PASS = /^[`*_\s]*(?:(?:this is )?not (?:relate[d]?|relevant)|not my task)[`*_\s.!]*$/i;

/**
 * Whether a role that did not have to answer only said the message is not its task. After an
 * `eyes` reaction any short line counts. Test: test/team-channels.test.ts
 */
export function passes(reply: string, reaction?: string): boolean {
  return PASS.test(reply.trim()) || (reaction === "eyes" && reply.trim().length < 120 && !/(^|\n)@[a-z-]+:|^Result:/im.test(reply));
}
