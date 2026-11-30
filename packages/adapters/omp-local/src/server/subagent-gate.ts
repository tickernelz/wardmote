export const OMP_FABRIC_AGENT_DEPTH_ENV = "OMP_FABRIC_DEPTH";
export const OMP_FABRIC_AGENT_DEPTH_PIN = String(Number.MAX_SAFE_INTEGER);

const DELEGATION_ROUTE =
  "create a child issue with wardmoteCreateChildIssue (or a new issue with wardmoteCreateIssue, or the equivalent Wardmote API call), assign it to the agent that should do the work and carry on with your own part; Wardmote wakes you when it finishes";

export const OMP_SUBAGENT_BLOCK_REASON = `Wardmote runs do not start OMP subagents: not the task tool, not Fabric agents (agents.run, agents.spawn, agents.create, workflow.agent, parallel, pipeline, council, rlm) and not mesh writes. To parallelize or delegate, ${DELEGATION_ROUTE}. Do not retry this call or look for another way to start a subagent.`;

export const OMP_SUBAGENT_PROMPT_LINE = `OMP subagents are off in Wardmote runs: do not use the task tool, Fabric agents (agents.*, workflow.agent, parallel, pipeline, council, rlm) or mesh writes. To parallelize or delegate, ${DELEGATION_ROUTE}.`;

const OMP_SUBAGENT_TOOLS = ["task", "vibe_spawn", "vibe_send"];

const FABRIC_AGENT_METHODS = [
  "run",
  "spawn",
  "create",
  "handoff",
  "subscribe",
  "unsubscribe",
  "switchModel",
  "stop",
  "ask",
  "tell",
  "steer",
  "followUp",
  "setSteeringMode",
  "setFollowUpMode",
  "compact",
  "setModel",
  "setThinking",
  "setTools",
  "setEvents",
  "setDeliveryPolicy",
  "remove",
  "setInstructions",
  "import",
];

const FABRIC_MEMBER_CALLS: Record<string, string[]> = {
  agents: FABRIC_AGENT_METHODS,
  workflow: ["agent", "parallel", "pipeline"],
  council: ["run"],
  rlm: ["query"],
  mesh: ["publish", "put", "delete"],
};

const FABRIC_BARE_CALLS = ["agent", "parallel", "pipeline"];

export const SUBAGENT_GATE = String.raw`const SUBAGENT_REASON = ${JSON.stringify(OMP_SUBAGENT_BLOCK_REASON)};
const SUBAGENT_TOOLS = new Set(${JSON.stringify(OMP_SUBAGENT_TOOLS)});
const FABRIC_MEMBER_CALLS = ${JSON.stringify(FABRIC_MEMBER_CALLS)};
const FABRIC_BARE_CALLS = ${JSON.stringify(FABRIC_BARE_CALLS)};
const FABRIC_MEMBER_CALL = new RegExp("(?<![\\w$])(?:" + Object.entries(FABRIC_MEMBER_CALLS).map(([receiver, methods]) => receiver + "\\s*(?:\\?\\.|\\.)\\s*(?:" + methods.join("|") + ")(?![\\w$])").join("|") + ")");
const TICK = String.fromCharCode(96);
const REGEX_PRECEDERS = "(,=:[!&|?{;+-*%<>~^";

function skipQuoted(source, start, quote) {
  let i = start + 1;
  while (i < source.length && source[i] !== quote && source[i] !== "\n") {
    if (source[i] === "\\") i += 1;
    i += 1;
  }
  return i + 1;
}

function skipRegex(source, start) {
  let i = start + 1;
  let inClass = false;
  while (i < source.length && source[i] !== "\n") {
    const ch = source[i];
    if (ch === "\\") i += 1;
    else if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) return i + 1;
    i += 1;
  }
  return i;
}

function scanTemplate(source, start) {
  let text = "";
  let i = start;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === TICK) return { text, end: i + 1 };
    if (ch === "$" && source[i + 1] === "{") {
      const inner = scanCode(source, i + 2, true);
      text += " " + inner.text + " ";
      i = inner.end;
      continue;
    }
    i += 1;
  }
  return { text, end: i };
}

function scanCode(source, start, untilBrace) {
  let text = "";
  let depth = 0;
  let last = "";
  let i = start;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      i = end === -1 ? source.length : end;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      text += " ";
      continue;
    }
    if (ch === "'" || ch === '"') {
      i = skipQuoted(source, i, ch);
      text += " ";
      last = "x";
      continue;
    }
    if (ch === TICK) {
      const inner = scanTemplate(source, i + 1);
      text += " " + inner.text + " ";
      i = inner.end;
      last = "x";
      continue;
    }
    if (ch === "/" && (last === "" || REGEX_PRECEDERS.includes(last))) {
      i = skipRegex(source, i);
      text += " ";
      last = "x";
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      if (untilBrace && depth === 0) return { text, end: i + 1 };
      depth -= 1;
    }
    text += ch;
    if (!/\s/.test(ch)) last = ch;
    i += 1;
  }
  return { text, end: i };
}

function declaresIdentifier(code, name) {
  const declared = "\\b(?:function|const|let|var|class)\\s+" + name + "\\b|[(,{\\[]\\s*" + name + "\\s*[,)}\\]=]|\\b" + name + "\\s*=>";
  return new RegExp(declared).test(code);
}

function callsGlobal(code, name) {
  return new RegExp("(?<![\\w$.])" + name + "\\s*\\(").test(code) && !declaresIdentifier(code, name);
}

export function fabricAgentCall(source) {
  const code = scanCode(source, 0, false).text;
  return FABRIC_MEMBER_CALL.test(code) || FABRIC_BARE_CALLS.some((name) => callsGlobal(code, name));
}

function fabricProgram(input) {
  if (typeof input === "string") return input;
  if (!input || typeof input !== "object") return "";
  if (typeof input.code === "string") return input.code;
  return Array.isArray(input.code) ? input.code.filter((line) => typeof line === "string").join("\n") : "";
}

export function subagentBlock(event) {
  const blocked = SUBAGENT_TOOLS.has(event.toolName) || (event.toolName === "fabric_exec" && fabricAgentCall(fabricProgram(event.input)));
  return blocked ? { block: true, reason: SUBAGENT_REASON } : undefined;
}

`;
